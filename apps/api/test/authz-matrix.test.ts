/**
 * Matriks otorisasi: menelusuri SEMUA route yang terdaftar di aplikasi Hono (app.routes, bukan daftar tulisan
 * tangan) x setiap role (owner, super_admin, admin, kasir, teknisi, noc, sales) + akun tanpa role + anonim,
 * lalu mencocokkan hasilnya dengan SATU tabel deklaratif (authz-table.ts).
 *
 *  - Route yang belum ada di tabel membuat tes gagal (route baru wajib diklasifikasikan).
 *  - Entri tabel tanpa route (basi) membuat tes gagal.
 *  - Route terbuka tanpa login hanyalah daftar putih eksplisit di tabel (kind public/auth/webhook/portal-open).
 *  - Permintaan yang mengubah data dari origin/situs lain ditolak untuk SEMUA route sesi staf (CSRF).
 *
 * Probe memakai badan kosong `{}` sehingga route yang lolos otorisasi berhenti di validasi (400) atau 404 (ID
 * tidak ada); hanya status 401/403 yang dinilai sebagai "ditolak". Antrean BullMQ memakai prefix khusus tes ini.
 */
import { DEFAULT_PORTAL_SETTINGS } from "@omvi/core";
import { eq, settings } from "@omvi/db";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const QUEUE_PREFIX = vi.hoisted(() => {
  const prefix = "omvi-w5sec-authz";
  process.env.WORKER_QUEUE_PREFIX = prefix;
  return prefix;
});

import { app } from "../src/app";
import { db, pool } from "../src/db";
import { ROLELESS_ALLOWED } from "../src/middleware/auth";
import { env } from "../src/env";
import type { StaffRole } from "../src/types";
import { AUTHZ, type AuthzRule } from "./authz-table";
import { loginAs, ORIGIN, peer, type Client } from "./auth-helpers";

const UUID = "00000000-0000-4000-8000-000000000001";
const PARAMS: Record<string, string> = { id: UUID, payoutId: UUID, key: "company", provider: "simulator" };
const STAFF_ROLES = ["owner", "super_admin", "admin", "kasir", "teknisi", "noc", "sales"] as const satisfies readonly StaffRole[];
const ALWAYS: readonly StaffRole[] = ["owner", "super_admin"];

interface RouteInfo {
  key: string;
  method: string;
  path: string;
  url: string;
}

/** Semua route berhandler (middleware "ALL" dilewati), dideduplikasi per "METODE path". */
function registeredRoutes(): RouteInfo[] {
  const keys = [...new Set(app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`))].sort();
  return keys.map((key) => {
    const [method, path] = key.split(" ") as [string, string];
    const url = path.replace(/:([A-Za-z]+)(\{[^}]*\})?/g, (_m, name: string) => PARAMS[name] ?? "x").replace(/\*/g, "x");
    return { key, method, path, url };
  });
}

const isMutating = (method: string) => method !== "GET" && method !== "HEAD";
const bodyFor = (method: string) => (isMutating(method) ? JSON.stringify({}) : undefined);

async function anonymous(r: RouteInfo, headers: Record<string, string> = {}) {
  // Alamat sambungan palsu: halaman publik/portal menolak (503) klien yang IP-nya tak terbaca
  return app.request(r.url, { method: r.method, headers: { "content-type": "application/json", origin: ORIGIN, ...headers }, body: bodyFor(r.method) }, peer("127.0.0.1"));
}

const clients = {} as Record<StaffRole | "none", Client>;
let previousPortalSetting: { value: unknown } | undefined;

beforeAll(async () => {
  for (const role of STAFF_ROLES) clients[role] = await loginAs(`authz-${role}@test.local`, [role]);
  clients.none = await loginAs("authz-tanparole@test.local", []);
  // Portal harus menyala supaya 401 (tanpa sesi) terbedakan dari 404 (portal nonaktif)
  [previousPortalSetting] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, "portal"));
  const value = { ...DEFAULT_PORTAL_SETTINGS, enabled: true };
  await db.insert(settings).values({ key: "portal", value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}, 120_000);

afterAll(async () => {
  if (previousPortalSetting) await db.update(settings).set({ value: previousPortalSetting.value }).where(eq(settings.key, "portal"));
  else await db.delete(settings).where(eq(settings.key, "portal"));
  // Bersihkan kunci antrean yang dibuat route (mis. POST /api/billing/run) di Valkey
  const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    const stale = await redis.keys(`${QUEUE_PREFIX}:*`);
    if (stale.length) await redis.del(...stale);
  } catch {
    // Valkey tidak tersedia: tidak ada yang perlu dibersihkan
  } finally {
    redis.disconnect();
  }
  await pool.end();
});

describe("matriks otorisasi: kelengkapan tabel", () => {
  it("setiap route terdaftar ada di tabel (route baru wajib diklasifikasikan)", () => {
    const missing = registeredRoutes().filter((r) => !(r.key in AUTHZ));
    expect(missing.map((r) => r.key), "Tambahkan route ini ke apps/api/test/authz-table.ts").toEqual([]);
  });

  it("tidak ada entri tabel yang basi (tanpa route)", () => {
    const real = new Set(registeredRoutes().map((r) => r.key));
    expect(Object.keys(AUTHZ).filter((k) => !real.has(k))).toEqual([]);
  });

  it("semua route di bawah /api; route tanpa login hanyalah daftar putih eksplisit", () => {
    const routes = registeredRoutes();
    expect(routes.length).toBeGreaterThan(300);
    for (const r of routes) expect(r.path.startsWith("/api/"), r.key).toBe(true);
    const open = routes.filter((r) => AUTHZ[r.key]?.kind !== "staff" && AUTHZ[r.key]?.kind !== "portal").map((r) => r.key);
    expect(open.sort()).toEqual(
      [
        "GET /api/auth/*",
        "POST /api/auth/*",
        "GET /api/health",
        "GET /api/public/brand",
        "GET /api/public/company/logo",
        "GET /api/public/isolir",
        "POST /api/public/cek-tagihan",
        "POST /api/webhooks/payments/:provider",
        "POST /api/webhooks/waha",
        "GET /api/portal/config",
        "POST /api/portal/otp/request",
        "POST /api/portal/otp/verify",
        "POST /api/portal/link/consume",
      ].sort(),
    );
  });

  it("route berhak khusus (owner/super admin saja) sengaja sedikit dan terdaftar", () => {
    const ownerOnly = Object.entries(AUTHZ)
      .filter(([, r]) => r.kind === "staff" && r.roles.length === 0)
      .map(([k]) => k)
      .sort();
    expect(ownerOnly).toEqual(
      [
        "GET /api/pppoe-shared",
        "DELETE /api/company/logo",
        "POST /api/subscriptions/:id/due-date",
        "PUT /api/acs/credentials",
        "PUT /api/company/logo",
        "PUT /api/olt/olts/:id/live",
        "PUT /api/payment-gateway/credentials",
        "PUT /api/pppoe-shared/password",
        "PUT /api/settings/:key",
        "PUT /api/subscriptions/:id/pppoe-password",
        // Menu Impor Data: seluruh route di bawah /api/sheet-import hanya owner/super admin
        "DELETE /api/sheet-import/files/:id",
        "DELETE /api/sheet-import/session",
        "GET /api/sheet-import/runs/:id/report",
        "GET /api/sheet-import/state",
        "POST /api/sheet-import/apply",
        "POST /api/sheet-import/files",
        "POST /api/sheet-import/session/extend",
        "POST /api/sheet-import/simulate",
        "PUT /api/sheet-import/lock",
      ].sort(),
    );
  });
});

describe("matriks otorisasi: role x route", () => {
  const routes = registeredRoutes();
  const staffRoutes = routes.filter((r) => AUTHZ[r.key]?.kind === "staff");

  it("route sesi staf: anonim 401, akun tanpa role 403 (kecuali ROLELESS_ALLOWED: /api/me dan peta), role sesuai tabel", async () => {
    const wrong: string[] = [];
    for (const r of staffRoutes) {
      const rule = AUTHZ[r.key] as Extract<AuthzRule, { kind: "staff" }>;
      const anon = (await anonymous(r)).status;
      if (anon !== 401) wrong.push(`${r.key}: anonim ${anon}, seharusnya 401`);

      const none = (await clients.none(r.url, { method: r.method, body: isMutating(r.method) ? {} : undefined })).status;
      const noneAllowed = ROLELESS_ALLOWED.includes(r.key);
      if (noneAllowed ? none !== 200 : none !== 403) wrong.push(`${r.key}: akun tanpa role ${none}`);

      for (const role of STAFF_ROLES) {
        const allowed = ALWAYS.includes(role) || rule.roles.includes(role);
        const status = (await clients[role](r.url, { method: r.method, body: isMutating(r.method) ? {} : undefined })).status;
        if (allowed && (status === 401 || status === 403)) wrong.push(`${r.key}: ${role} seharusnya boleh, dapat ${status}`);
        if (!allowed && status !== 403) wrong.push(`${r.key}: ${role} seharusnya ditolak (403), dapat ${status}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 600_000);

  it("CSRF: permintaan yang mengubah data dari situs/origin lain ditolak 403 di semua route sesi staf", async () => {
    const wrong: string[] = [];
    for (const r of staffRoutes.filter((x) => isMutating(x.method))) {
      const forged: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { origin: "https://situs-jahat.example" }, { origin: "null" }];
      for (const headers of forged) {
        const res = await clients.owner(r.url, { method: r.method, body: {}, headers });
        if (res.status !== 403) wrong.push(`${r.key} ${JSON.stringify(headers)}: ${res.status}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 300_000);

  it("route publik/webhook/portal sesuai klasifikasi", async () => {
    const wrong: string[] = [];
    for (const r of routes) {
      const rule = AUTHZ[r.key]!;
      if (rule.kind === "staff") continue;
      const anon = (await anonymous(r)).status;
      // Cookie sesi staf tidak boleh membuka route portal (sesi portal terpisah)
      const asStaff = (await clients.owner(r.url, { method: r.method, body: isMutating(r.method) ? {} : undefined, peer: "127.0.0.1" })).status;
      switch (rule.kind) {
        case "public":
        case "auth":
          if (anon === 401 || anon === 403 || anon >= 500) wrong.push(`${r.key}: anonim ${anon}`);
          break;
        case "webhook":
          if (![400, 401, 503].includes(anon)) wrong.push(`${r.key}: tanpa rahasia seharusnya 400/401/503, dapat ${anon}`);
          break;
        case "portal-open":
          if (anon === 401 || anon === 403 || anon === 404 || anon >= 500) wrong.push(`${r.key}: anonim ${anon}`);
          break;
        case "portal":
          if (anon !== 401) wrong.push(`${r.key}: tanpa sesi portal ${anon}, seharusnya 401`);
          if (asStaff !== 401) wrong.push(`${r.key}: cookie staf di portal ${asStaff}, seharusnya 401`);
          break;
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);
});
