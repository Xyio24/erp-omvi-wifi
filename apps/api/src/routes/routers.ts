/**
 * Router MikroTik (tabel network_devices): daftar, tambah, ubah, hapus, dan "Tes koneksi".
 *
 * Hak akses: lihat & kelola = admin, NOC (owner & super_admin selalu boleh), sama dengan OLT.
 * Password API router disimpan terenkripsi (AES-256-GCM) dan TIDAK pernah dikirim balik (hasPassword).
 * Mode live per router (liveMode, bawaan mati) hanya boleh diubah owner/super_admin dan diaudit; mode
 * live juga mewajibkan TLS. Perintah tulis baru benar-benar dikirim bila pengaturan global
 * mikrotik.dryRun dimatikan DAN liveMode router menyala (dry-run global = kill switch).
 * Tes koneksi hanya membaca /system/resource & /system/identity dari router yang sudah terdaftar.
 */
import { isIP } from "node:net";
import { deviceHostIssue } from "@omvi/core";
import { eq, networkDevices, settings } from "@omvi/db";
import { describeError, normalizeFingerprint, RouterOsError, withRouterOs } from "@omvi/mikrotik";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { audit } from "../lib/audit";
import { listRouters, routerConnection, routerPublic } from "../lib/mikrotik";
import { createSecretBox } from "../lib/secrets";
import { optionalText, uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv, CurrentUser } from "../types";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
export const canManageRouters = requireRole("admin", "noc");

const HOSTNAME_RE = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/** Host = nama host atau alamat IP saja (tanpa skema, port, path, atau spasi). */
const hostInput = z
  .string()
  .trim()
  .min(1, "Host wajib diisi")
  .max(253)
  .refine((h) => isIP(h) !== 0 || HOSTNAME_RE.test(h), "Host harus nama host atau alamat IP (tanpa http://, port, atau path)")
  // Anti-SSRF: tanpa link-local/metadata cloud/multicast (packages/core/src/device-host.ts)
  .superRefine((h, ctx) => {
    const issue = deviceHostIssue(h);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  });

const fingerprintInput = z
  .string()
  .trim()
  .nullish()
  .transform((s, ctx) => {
    if (s === undefined) return undefined;
    if (s === null || s === "") return null;
    try {
      return normalizeFingerprint(s);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: (e as Error).message });
      return z.NEVER;
    }
  });

/** undefined = tidak diubah, null/"" = dihapus, string = diganti. */
const secretInput = z.string().max(128).nullish();
function secretPatch(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return value === null || value === "" ? null : box.encrypt(value);
}

const routerFields = {
  name: z.string().trim().min(1, "Nama wajib diisi").max(60),
  host: hostInput,
  apiPort: z.number().int().min(1).max(65_535),
  apiTls: z.boolean(),
  tlsFingerprint: fingerprintInput,
  username: optionalText,
  password: secretInput,
  role: z.enum(["pppoe_server", "core", "other"]),
  active: z.boolean(),
  liveMode: z.boolean(),
  notes: optionalText,
};

const RouterCreate = z.object({
  ...routerFields,
  apiPort: routerFields.apiPort.optional(),
  apiTls: routerFields.apiTls.default(true),
  role: routerFields.role.default("pppoe_server"),
  active: routerFields.active.default(true),
  liveMode: routerFields.liveMode.default(false),
});
const RouterPatch = z.object(routerFields).partial();

type RouterRow = typeof networkDevices.$inferSelect;

/** Sidik jari hanya bermakna untuk koneksi TLS; mode live mewajibkan TLS (kredensial & perintah tidak boleh polos). */
function checkTls(apiTls: boolean, fingerprint: string | null | undefined, liveMode = false) {
  if (!apiTls && fingerprint) throw new HTTPException(400, { message: "Sidik jari sertifikat hanya untuk koneksi TLS (api-ssl)" });
  if (liveMode && !apiTls) throw new HTTPException(400, { message: "Mode live mewajibkan koneksi TLS (api-ssl); aktifkan TLS dulu" });
}

/** Hanya owner/super_admin yang boleh MENYALAKAN mode live router (mematikan boleh admin/NOC). */
function checkLiveModePermission(user: CurrentUser, turningOn: boolean) {
  if (turningOn && !user.roles.some((r) => r === "owner" || r === "super_admin")) {
    throw new HTTPException(403, { message: "Hanya owner/super admin yang boleh mengaktifkan mode live router" });
  }
}

/** Kolom yang menentukan KE MANA kredensial API router dikirim. */
const CONNECTION_FIELDS = ["host", "apiPort", "apiTls", "username"] as const;

/**
 * Admin/NOC tidak boleh mengalihkan kredensial tersimpan ke tujuan lain: bila host, port, TLS atau
 * username berubah, password harus ikut dikirim ulang (atau dikosongkan). Owner/super_admin boleh
 * tanpa itu, karena mereka memang berhak melihat password router.
 */
function checkConnectionChange(user: CurrentUser, before: RouterRow, changes: Partial<RouterRow>, passwordSupplied: boolean) {
  if (user.roles.some((r) => r === "owner" || r === "super_admin")) return;
  const moved = CONNECTION_FIELDS.some((f) => changes[f] !== undefined && changes[f] !== before[f]);
  if (moved && !passwordSupplied) {
    throw new HTTPException(400, {
      message: "Mengubah host, port, TLS, atau username router wajib disertai password API router (diisi ulang atau dikosongkan)",
    });
  }
}

async function loadRouter(id: string): Promise<RouterRow> {
  const [row] = await db.select().from(networkDevices).where(eq(networkDevices.id, id));
  if (!row) throw new HTTPException(404, { message: "Router tidak ditemukan" });
  return row;
}

export const routerRoutes = new Hono<AuthedEnv>()
  .get("/", canManageRouters, async (c) => {
    const rows = await listRouters();
    return c.json(rows.map(routerPublic));
  })

  .post("/", canManageRouters, v("json", RouterCreate), async (c) => {
    const { password, apiPort, ...input } = c.req.valid("json");
    checkTls(input.apiTls, input.tlsFingerprint, input.liveMode);
    checkLiveModePermission(c.get("user"), input.liveMode);
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(networkDevices)
        .values({
          ...input,
          kind: "mikrotik",
          apiPort: apiPort ?? (input.apiTls ? 8729 : 8728),
          passwordEnc: secretPatch(password) ?? null,
        })
        .returning();
      await audit(c, tx, { action: "router.create", entityType: "router", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(routerPublic(row), 201);
  })

  .patch("/:id", canManageRouters, v("param", uuidParam), v("json", RouterPatch), async (c) => {
    const { id } = c.req.valid("param");
    const { password, ...input } = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(networkDevices).where(eq(networkDevices.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Router tidak ditemukan" });
      const changes = Object.fromEntries(Object.entries(input).filter(([, x]) => x !== undefined)) as Partial<RouterRow>;
      const passwordEnc = secretPatch(password);
      if (passwordEnc !== undefined) changes.passwordEnc = passwordEnc;
      checkConnectionChange(c.get("user"), before, changes, passwordEnc !== undefined);
      const liveAfter = changes.liveMode ?? before.liveMode;
      checkTls(changes.apiTls ?? before.apiTls, changes.tlsFingerprint !== undefined ? changes.tlsFingerprint : before.tlsFingerprint, liveAfter);
      checkLiveModePermission(c.get("user"), changes.liveMode === true && !before.liveMode);
      if (!Object.keys(changes).length) return before;
      const [updated] = await tx.update(networkDevices).set(changes).where(eq(networkDevices.id, id)).returning();
      await audit(c, tx, { action: "router.update", entityType: "router", entityId: id, before, after: updated });
      if (changes.liveMode !== undefined && changes.liveMode !== before.liveMode) {
        // Catatan audit tersendiri: mengaktifkan live berarti perintah tulis boleh dikirim ke router ini
        await audit(c, tx, {
          action: changes.liveMode ? "router.live_enabled" : "router.live_disabled",
          entityType: "router",
          entityId: id,
          before: { liveMode: before.liveMode },
          after: { liveMode: changes.liveMode },
        });
      }
      return updated!;
    });
    return c.json(routerPublic(row));
  })

  .delete("/:id", canManageRouters, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(networkDevices).where(eq(networkDevices.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Router tidak ditemukan" });
      const [setting] = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, "mikrotik"));
      const defaultRouterId = (setting?.value as { defaultRouterId?: unknown } | undefined)?.defaultRouterId;
      if (defaultRouterId === id) {
        throw new HTTPException(409, { message: "Router ini dipilih sebagai router bawaan di Pengaturan MikroTik; ganti dulu router bawaannya" });
      }
      await tx.delete(networkDevices).where(eq(networkDevices.id, id));
      await audit(c, tx, { action: "router.delete", entityType: "router", entityId: id, before });
    });
    return c.body(null, 204);
  })

  /** Tes koneksi: login lalu baca /system/resource & identity (hanya baca, tanpa mengubah router). */
  .post("/:id/test", canManageRouters, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const row = await loadRouter(id);
    const conn = routerConnection(row, { connectTimeoutMs: 8_000, commandTimeoutMs: 8_000 });
    const started = Date.now();
    try {
      const { resource, identity } = await withRouterOs(conn, async (api) => {
        const [resource, identity] = await Promise.all([api.system.resource(), api.system.identity()]);
        return { resource, identity };
      });
      return c.json({
        ok: true as const,
        latencyMs: Date.now() - started,
        identity,
        version: resource.version,
        uptime: resource.uptime,
        uptimeSeconds: resource.uptimeSeconds,
        cpuLoad: resource.cpuLoad,
        boardName: resource.boardName,
        freeMemory: resource.freeMemory,
        totalMemory: resource.totalMemory,
      });
    } catch (e) {
      return c.json({
        ok: false as const,
        latencyMs: Date.now() - started,
        code: e instanceof RouterOsError ? e.code : "unknown",
        error: describeError(e),
      });
    }
  });
