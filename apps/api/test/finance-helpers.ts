/**
 * Helper uji modul Keuangan: login per role, klien JSON, upload multipart, fixture langsung ke DB.
 * Data fiktif: email keu-*@test.local, "Pelanggan Contoh", kode pelanggan KEU-*.
 */
import { eq } from "@omvi/db";
import { cashCategories, customers, staff, staffRoles, workOrders } from "@omvi/db/schema";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { app } from "../src/app";
import { db } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;

export type Client = ((path: string, init?: { method?: string; body?: unknown }) => Promise<Response>) & {
  cookie: string;
  staffId: string;
};

// Respons JSON di tes cukup bertipe any
export const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

/** Buat akun + pegawai ber-role lalu login; prefix membedakan file uji (database uji dipakai bersama). */
export async function loginAs(prefix: string, roles: StaffRole[]): Promise<Client> {
  const email = `${prefix}-${roles.join("-") || "none"}@test.local`;
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji ${prefix} ${roles.join("+")}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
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
  const client = (async (path, init = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })) as Client;
  client.cookie = cookie;
  client.staffId = row!.id;
  return client;
}

/** Upload multipart (lampiran) dengan sesi klien. */
export async function upload(client: Client, fields: Record<string, string | File>): Promise<Response> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return app.request("/api/attachments", { method: "POST", headers: { cookie: client.cookie, origin: ORIGIN }, body: fd });
}

export async function categoryIdByKey(key: string): Promise<string> {
  const [row] = await db.select({ id: cashCategories.id }).from(cashCategories).where(eq(cashCategories.systemKey, key));
  if (!row) throw new Error(`kategori sistem ${key} tidak ada`);
  return row.id;
}

export async function categoryIdByName(name: string): Promise<string> {
  const [row] = await db.select({ id: cashCategories.id }).from(cashCategories).where(eq(cashCategories.name, name));
  if (!row) throw new Error(`kategori ${name} tidak ada`);
  return row.id;
}

/** Pegawai tanpa akun login (mis. teknisi lapangan). */
export async function makeStaff(name: string): Promise<string> {
  const [row] = await db.insert(staff).values({ name }).returning();
  return row!.id;
}

export async function makeCustomer(code: string, extra: { cashbackProgram?: string | null } = {}): Promise<string> {
  const [row] = await db.insert(customers).values({ code, name: `Pelanggan Contoh ${code}`, ...extra }).returning();
  return row!.id;
}

export async function makeWorkOrder(customerId: string | null): Promise<string> {
  const [row] = await db
    .insert(workOrders)
    .values({ code: `WO-KEU-${randomUUID().slice(0, 8)}`, type: "psb", title: "PSB uji keuangan", customerId })
    .returning();
  return row!.id;
}

/** Saldo akun dari daftar akun (view cash_account_balances). */
export async function balanceOf(client: Client, accountId: string): Promise<number> {
  const list = await j(client("/api/finance/accounts"));
  const acc = list.find((a: { id: string }) => a.id === accountId);
  if (!acc) throw new Error("akun tidak ada");
  return acc.balance;
}
