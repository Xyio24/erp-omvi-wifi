/** Pembantu login untuk tes API: buat akun uji berdasarkan role lalu login lewat app.request. */
import { staff, staffRoles } from "@omvi/db";
import { expect } from "vitest";
import { app } from "../src/app";
import { db } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import type { StaffRole } from "../src/types";

export const ORIGIN = webOrigins[0]!;
/** Bindings Node palsu: alamat sambungan langsung ke API (peer), seperti yang diisi @hono/node-server. */
export const peer = (remoteAddress: string) => ({ incoming: { socket: { remoteAddress, remotePort: 50000, remoteFamily: remoteAddress.includes(":") ? "IPv6" : "IPv4" } } });

export interface Client {
  (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string>; peer?: string }): Promise<Response>;
}

export async function makeUser(email: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji ${roles.join("+")}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password };
}

export async function login(email: string, password: string): Promise<Client> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return async (path, init = {}) =>
    app.request(
      path,
      {
        method: init.method ?? "GET",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json", ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      },
      init.peer ? peer(init.peer) : undefined,
    );
}

export async function loginAs(email: string, roles: StaffRole[]): Promise<Client> {
  const u = await makeUser(email, roles);
  return login(u.email, u.password);
}
