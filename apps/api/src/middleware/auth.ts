import { eq, staff, staffRoles } from "@omvi/db";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { auth } from "../auth";
import { db } from "../db";
import type { AppEnv, AuthedEnv, CurrentUser, StaffRole } from "../types";

/** Role yang selalu lolos semua pemeriksaan role. */
const SUPER_ROLES: readonly StaffRole[] = ["owner", "super_admin"];

export async function loadCurrentUser(headers: Headers): Promise<CurrentUser | null> {
  const s = await auth.api.getSession({ headers });
  if (!s) return null;

  const rows = await db
    .select({ staffId: staff.id, active: staff.active, role: staffRoles.role })
    .from(staff)
    .leftJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(eq(staff.userId, s.user.id));

  const first = rows[0];
  if (first && !first.active) throw new HTTPException(403, { message: "Akun pegawai dinonaktifkan" });

  return {
    id: s.user.id,
    name: s.user.name,
    email: s.user.email,
    staffId: first?.staffId ?? null,
    roles: rows.flatMap((r) => (r.role ? [r.role] : [])),
  };
}

export const sessionMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  c.set("user", await loadCurrentUser(c.req.raw.headers));
  await next();
});

/**
 * Route yang tetap menjawab akun tanpa role: /api/me (aplikasi menampilkan pesan "belum diberi role") dan peta
 * (keputusan owner: tanpa role hanya melihat titik, status & ODP; identitas disamarkan di route peta).
 */
export const ROLELESS_ALLOWED: readonly string[] = ["GET /api/me", "GET /api/map/features"];
function rolelessAllowed(method: string, path: string): boolean {
  return ROLELESS_ALLOWED.includes(`${method} ${path}`);
}

export const requireAuth = createMiddleware<AuthedEnv>(async (c, next) => {
  const user = c.get("user");
  if (!user) throw new HTTPException(401, { message: "Silakan login terlebih dahulu" });
  // Akun tanpa role (mis. semua role dicabut) praktis dinonaktifkan: hanya route di ROLELESS_ALLOWED yang menjawab.
  // Tanpa ini, route "cukup login" (daftar paket, pengaturan, ...) tetap terbuka baginya.
  if (user.roles.length === 0 && !rolelessAllowed(c.req.method, c.req.path)) {
    throw new HTTPException(403, { message: "Akun Anda belum diberi role. Hubungi owner atau admin." });
  }
  await next();
});

export function hasRole(user: CurrentUser, roles: readonly StaffRole[]): boolean {
  return user.roles.some((r) => SUPER_ROLES.includes(r) || roles.includes(r));
}

/** Izinkan hanya role tertentu (owner & super_admin selalu diizinkan). */
export function requireRole(...roles: StaffRole[]) {
  return createMiddleware<AuthedEnv>(async (c, next) => {
    const user = c.get("user");
    if (!user) throw new HTTPException(401, { message: "Silakan login terlebih dahulu" });
    if (!hasRole(user, roles)) throw new HTTPException(403, { message: "Anda tidak punya akses untuk aksi ini" });
    await next();
  });
}
