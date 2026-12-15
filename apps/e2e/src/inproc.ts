/**
 * Klien API dalam-proses (app.request) untuk reset/fixture dan helper server-side: tidak butuh server berjalan.
 * HANYA dipakai di proses tsx (reset-cli, helper-cli) setelah env server terpasang, bukan di spec Playwright.
 */
import type { RunState } from "./env";
import { WEB_ORIGIN } from "./env";

export interface InprocClient {
  <T = any>(path: string, init?: { method?: string; body?: unknown; expect?: number | number[] }): Promise<T>;
  raw(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Response>;
}

export const USERS = [
  { key: "owner", email: "owner@test.local", name: "Owner Contoh", roles: ["owner"] },
  { key: "superAdmin", email: "superadmin@test.local", name: "Super Admin Contoh", roles: ["super_admin"] },
  { key: "admin", email: "admin@test.local", name: "Admin Contoh", roles: ["admin"] },
  { key: "kasir", email: "kasir@test.local", name: "Kasir Contoh", roles: ["kasir"] },
  { key: "noc", email: "noc@test.local", name: "NOC Contoh", roles: ["noc"] },
  { key: "teknisi", email: "teknisi@test.local", name: "Teknisi Contoh Satu", roles: ["teknisi"] },
  { key: "teknisi2", email: "teknisi2@test.local", name: "Teknisi Contoh Dua", roles: ["teknisi"] },
  { key: "sales", email: "sales@test.local", name: "Sales Contoh", roles: ["sales"] },
] as const;
export type UserKey = (typeof USERS)[number]["key"];

/** Login lewat better-auth di app (tanpa jaringan) lalu kembalikan klien JSON bercookie. */
export async function inprocLogin(email: string, password: string): Promise<InprocClient> {
  const { app } = await import("../../api/src/app");
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: WEB_ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) throw new Error(`Login ${email} gagal (${res.status}): ${await res.text()}`);
  const cookie = res
    .headers.getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const raw = async (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: WEB_ORIGIN, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const call = (async (path: string, init: { method?: string; body?: unknown; expect?: number | number[] } = {}) => {
    const res = await raw(path, init);
    const text = await res.text();
    const want = init.expect ?? [200, 201, 202];
    const ok = Array.isArray(want) ? want.includes(res.status) : res.status === want;
    if (!ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status}: ${text.slice(0, 400)}`);
    return (text ? JSON.parse(text) : null) as unknown;
  }) as InprocClient;
  call.raw = raw;
  return call;
}

/** Buat akun login + data pegawai + role untuk semua pengguna uji (password sama, acak per run). */
export async function createUsers(state: RunState): Promise<Record<UserKey, { staffId: string; userId: string; email: string; name: string }>> {
  const { staff, staffRoles } = await import("@omvi/db");
  const { db } = await import("../../api/src/db");
  const { createLoginAccount } = await import("../../api/src/lib/accounts");
  const out: Record<string, { staffId: string; userId: string; email: string; name: string }> = {};
  for (const u of USERS) {
    const user = await createLoginAccount({ name: u.name, email: u.email, password: state.password });
    const [row] = await db.insert(staff).values({ name: u.name, userId: user.id }).returning();
    await db.insert(staffRoles).values(u.roles.map((role) => ({ staffId: row!.id, role })));
    out[u.key] = { staffId: row!.id, userId: user.id, email: u.email, name: u.name };
  }
  return out as Record<UserKey, { staffId: string; userId: string; email: string; name: string }>;
}
