/** Pegawai & akun login. Teknisi boleh tanpa akun (tetap bisa ditugaskan ke WO). */
import { PASSWORD_MAX_LENGTH } from "@omvi/core";
import { asc, eq, staff, staffRole, staffRoles, user as userTable } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { assertLoginPasswordAllowed, createLoginAccount, setLoginPassword } from "../lib/accounts";
import { audit } from "../lib/audit";
import { optionalText, patchSchema, uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import type { AuthedEnv, StaffRole } from "../types";

const roles = z.array(z.enum(staffRole.enumValues)).max(staffRole.enumValues.length);

const StaffInput = z.object({
  name: z.string().trim().min(1).max(80),
  phone: optionalText,
  roles: roles.default([]),
  active: z.boolean().default(true),
  notes: optionalText,
  login: z.object({ email: z.email(), password: z.string().max(PASSWORD_MAX_LENGTH, "Password terlalu panjang") }).optional(),
});

async function listStaff() {
  const rows = await db
    .select({
      id: staff.id,
      name: staff.name,
      phone: staff.phone,
      active: staff.active,
      notes: staff.notes,
      userId: staff.userId,
      email: userTable.email,
      role: staffRoles.role,
    })
    .from(staff)
    .leftJoin(userTable, eq(userTable.id, staff.userId))
    .leftJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .orderBy(asc(staff.name));
  const byId = new Map<string, Omit<(typeof rows)[number], "role"> & { roles: StaffRole[] }>();
  for (const { role, ...r } of rows) {
    const cur = byId.get(r.id) ?? { ...r, roles: [] };
    if (role) cur.roles.push(role);
    byId.set(r.id, cur);
  }
  return [...byId.values()];
}

const PRIVILEGED: readonly StaffRole[] = ["owner", "super_admin"];

/** Hanya owner yang boleh memberi ATAU mencabut role owner/super_admin. */
function assertCanGrant(actorRoles: StaffRole[], wanted: StaffRole[], current: StaffRole[] = []) {
  const changed = PRIVILEGED.filter((r) => wanted.includes(r) !== current.includes(r));
  if (changed.length && !actorRoles.includes("owner")) {
    throw new HTTPException(403, { message: "Hanya owner yang boleh memberi/mencabut role owner atau super admin" });
  }
}

/**
 * Mereset password atau menonaktifkan akun berperan owner/super_admin hanya boleh dilakukan yang setara atau di atasnya:
 * admin tidak boleh mereset password owner lalu masuk sebagai owner (eskalasi hak akses) atau mengunci owner. Owner hanya
 * oleh owner; super_admin oleh owner atau super_admin. Mengubah data biasa (telepon, catatan) tetap boleh oleh admin.
 */
export function assertCanModifyAccess(actorRoles: StaffRole[], targetRoles: StaffRole[]) {
  if (actorRoles.includes("owner")) return;
  const blocked = targetRoles.includes("owner") || (targetRoles.includes("super_admin") && !actorRoles.includes("super_admin"));
  if (blocked) throw new HTTPException(403, { message: "Password/status akun owner atau super admin hanya bisa diubah oleh owner atau super admin" });
}

export const meRoutes = new Hono<AuthedEnv>().get("/", (c) => c.json(c.get("user")));

export const staffRoutes = new Hono<AuthedEnv>()
  .get("/", async (c) => {
    const list = await listStaff();
    // Selain admin, cukup nama & role (untuk dropdown teknisi/kasir)
    if (hasRole(c.get("user"), ["admin"])) return c.json(list);
    return c.json(list.filter((s) => s.active).map(({ id, name, roles }) => ({ id, name, roles })));
  })
  .post("/", requireRole("admin"), v("json", StaffInput), async (c) => {
    const { login, roles: wanted, ...input } = c.req.valid("json");
    assertCanGrant(c.get("user").roles, wanted);
    const account = login ? await createLoginAccount({ name: input.name, ...login }) : null;
    const created = await db.transaction(async (tx) => {
      const [row] = await tx.insert(staff).values({ ...input, userId: account?.id ?? null }).returning();
      if (wanted.length) await tx.insert(staffRoles).values(wanted.map((role) => ({ staffId: row!.id, role })));
      await audit(c, tx, { action: "staff.create", entityType: "staff", entityId: row!.id, after: { ...row, roles: wanted } });
      return row!;
    });
    return c.json(created, 201);
  })
  .patch(
    "/:id",
    requireRole("admin"),
    v("param", uuidParam),
    v("json", patchSchema(StaffInput.omit({ login: true })).extend({ password: z.string().max(PASSWORD_MAX_LENGTH, "Password terlalu panjang").optional() })),
    async (c) => {
      const { id } = c.req.valid("param");
      const { roles: wanted, password, ...input } = c.req.valid("json");
      const actor = c.get("user");
      const [before] = await db.select().from(staff).where(eq(staff.id, id));
      if (!before) throw new HTTPException(404, { message: "Pegawai tidak ditemukan" });
      const current = (await db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.staffId, id))).map((r) => r.role);
      if (password !== undefined || input.active === false) assertCanModifyAccess(actor.roles, current);
      if (wanted) assertCanGrant(actor.roles, wanted, current);
      if (before.id === actor.staffId && (input.active === false || (wanted && !wanted.length))) {
        throw new HTTPException(400, { message: "Tidak bisa menonaktifkan/menghapus role akun sendiri" });
      }
      // Validasi password SEBELUM transaksi: password lemah / pegawai tanpa akun tidak boleh meninggalkan perubahan role/status yang sudah commit.
      if (password) {
        if (!before.userId) throw new HTTPException(400, { message: "Pegawai ini belum punya akun login" });
        await assertLoginPasswordAllowed(before.userId, password);
      }
      await db.transaction(async (tx) => {
        if (Object.keys(input).length) await tx.update(staff).set(input).where(eq(staff.id, id));
        if (wanted) {
          await tx.delete(staffRoles).where(eq(staffRoles.staffId, id));
          if (wanted.length) await tx.insert(staffRoles).values(wanted.map((role) => ({ staffId: id, role })));
        }
        await audit(c, tx, {
          action: "staff.update",
          entityType: "staff",
          entityId: id,
          before,
          after: { ...input, roles: wanted, passwordChanged: Boolean(password) },
        });
      });
      if (password) await setLoginPassword(before.userId!, password);
      return c.json((await listStaff()).find((s) => s.id === id));
    },
  );
