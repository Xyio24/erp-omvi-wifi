/**
 * Regresi hasil review keamanan (gelombang 5, docs/keamanan.md): CSRF, sesi & cookie, pembatas login,
 * kebijakan password, eskalasi hak lewat reset password, anti-SSRF alamat perangkat, pembatas webhook,
 * log error tanpa parameter query, dan header cache. Data fiktif saja.
 */
import { auditLogs, eq, session, staff, user as userTable } from "@omvi/db";
import { betterAuth } from "better-auth";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { sessionCookieSettings } from "../src/auth";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { errorHandler } from "../src/lib/errors";
import { MemoryRateLimitStore, setRateLimitStore } from "../src/lib/rate-limit";
import { csrfViolation } from "../src/middleware/csrf";
import { LOGIN_LIMITS } from "../src/middleware/login-throttle";
import { WEBHOOK_RATE_LIMITS } from "../src/routes/webhooks";
import { login, loginAs, makeUser, ORIGIN, peer, type Client } from "./auth-helpers";

// Respons JSON di tes cukup bertipe any
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

let owner: Client;
let admin: Client;
let adminLogin: { email: string; password: string };

beforeAll(async () => {
  owner = await loginAs("sec-owner@test.local", ["owner"]);
  adminLogin = await makeUser("sec-admin@test.local", ["admin"]);
  admin = await login(adminLogin.email, adminLogin.password);
});

afterEach(() => setRateLimitStore(new MemoryRateLimitStore()));
const startedAt = new Date();

/**
 * Tes lain (api.test.ts, dll.) mengandalkan data awal yang bersih di database uji bersama: hapus yang dibuat di sini
 * (nama-nama fiktif di bawah) dan jejak auditnya. Berkas tes berjalan berurutan (fileParallelism: false).
 */
afterAll(async () => {
  const q = (text: string, params: unknown[] = []) => pool.query(text, params);
  await q("DELETE FROM odps WHERE rk_port_id IN (SELECT p.id FROM rk_ports p JOIN rks r ON r.id = p.rk_id JOIN areas a ON a.id = r.area_id WHERE a.short_code = 'PTCH')");
  await q("DELETE FROM rks WHERE area_id IN (SELECT id FROM areas WHERE short_code = 'PTCH')");
  await q("DELETE FROM areas WHERE short_code = 'PTCH'");
  await q("DELETE FROM pon_ports WHERE olt_id IN (SELECT id FROM olts WHERE name LIKE 'OLT RK Patch' OR name LIKE 'OLT Patch' OR name LIKE 'OLT Sec %')");
  await q("DELETE FROM olts WHERE name = 'OLT RK Patch' OR name = 'OLT Patch' OR name LIKE 'OLT Sec %'");
  await q("DELETE FROM packages WHERE name = 'Paket Patch'");
  await q("DELETE FROM items WHERE name = 'Barang Patch'");
  await q("DELETE FROM network_devices WHERE name = 'Router Contoh Sec'");
  await q("DELETE FROM staff WHERE name = 'Pegawai Patch'");
  await q("DELETE FROM audit_logs WHERE at >= $1", [startedAt]);
  await pool.end();
});

const signIn = (email: string, password: string, headers: Record<string, string> = {}) =>
  app.request(
    "/api/auth/sign-in/email",
    { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...headers }, body: JSON.stringify({ email, password }) },
    peer("127.0.0.1"),
  );

describe("CSRF pada API sesi staf", () => {
  it("csrfViolation: aman untuk GET, tolak cross-site / origin asing / null, izinkan same-origin dan klien tanpa header", () => {
    const allowed = [ORIGIN];
    expect(csrfViolation("GET", { secFetchSite: "cross-site", origin: "https://x.example" }, allowed)).toBeNull();
    expect(csrfViolation("POST", { secFetchSite: "cross-site" }, allowed)).not.toBeNull();
    expect(csrfViolation("POST", { origin: "https://x.example" }, allowed)).not.toBeNull();
    expect(csrfViolation("DELETE", { origin: "null" }, allowed)).not.toBeNull();
    expect(csrfViolation("POST", { secFetchSite: "same-site" }, allowed)).not.toBeNull();
    expect(csrfViolation("POST", { secFetchSite: "same-origin", origin: ORIGIN }, allowed)).toBeNull();
    expect(csrfViolation("PUT", {}, allowed)).toBeNull();
  });

  it("aksi tanpa isi (isolir, buat ulang password) tidak bisa dipicu dari situs lain, tapi bisa dari origin sendiri", async () => {
    const cross = await owner("/api/subscriptions/00000000-0000-4000-8000-000000000001/pppoe-password/regenerate", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(cross.status).toBe(403);
    const evil = await owner("/api/payments/00000000-0000-4000-8000-000000000001/void", { method: "POST", body: {}, headers: { origin: "https://situs-jahat.example" } });
    expect(evil.status).toBe(403);
    const same = await owner("/api/subscriptions/00000000-0000-4000-8000-000000000001/pppoe-password/regenerate", { method: "POST", headers: { "sec-fetch-site": "same-origin" } });
    expect(same.status).toBe(404);
  });

  it("GET lintas situs tetap dilayani (tanpa CSRF; CORS yang membatasi pembacaan)", async () => {
    const res = await owner("/api/me", { headers: { "sec-fetch-site": "cross-site", origin: "https://situs-jahat.example" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).not.toBe("https://situs-jahat.example");
  });
});

describe("sesi, cookie, dan logout", () => {
  it("cookie sesi HttpOnly + SameSite=Lax", async () => {
    const res = await signIn("sec-owner@test.local", "rahasia-uji-123");
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie().find((c) => c.includes("session_token"))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it("produksi: cookie Secure berawalan __Secure- (apa pun skema BETTER_AUTH_URL), pengembangan tidak", async () => {
    const make = async (nodeEnv: string) =>
      (
        await betterAuth({ secret: "x".repeat(40), baseURL: "http://localhost:3100", advanced: sessionCookieSettings(nodeEnv) }).$context
      ).authCookies.sessionToken;
    const prod = await make("production");
    expect(prod.name).toMatch(/^__Secure-/);
    expect(prod.attributes).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax" });
    const dev = await make("development");
    expect(dev.name).not.toMatch(/^__Secure-/);
    expect(dev.attributes.secure).toBeFalsy();
  });

  it("logout membatalkan sesi di server: cookie lama tidak berlaku lagi", async () => {
    const res = await signIn("sec-owner@test.local", "rahasia-uji-123");
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const headers = { cookie, origin: ORIGIN, "content-type": "application/json" };
    expect((await app.request("/api/me", { headers })).status).toBe(200);
    const out = await app.request("/api/auth/sign-out", { method: "POST", headers, body: "{}" }, peer("127.0.0.1"));
    expect(out.status).toBe(200);
    expect((await app.request("/api/me", { headers })).status).toBe(401);
  });

  it("pegawai dinonaktifkan: sesi yang sudah ada langsung ditolak", async () => {
    const u = await makeUser("sec-nonaktif@test.local", ["kasir"]);
    const kasir = await login(u.email, u.password);
    expect((await kasir("/api/me")).status).toBe(200);
    const [row] = await db.select({ id: staff.id }).from(staff).innerJoin(userTable, eq(userTable.id, staff.userId)).where(eq(userTable.email, u.email));
    expect((await owner(`/api/staff/${row!.id}`, { method: "PATCH", body: { active: false } })).status).toBe(200);
    expect((await kasir("/api/me")).status).toBe(403);
  });

  it("respons API membawa Cache-Control: no-store kecuali yang menetapkannya sendiri", async () => {
    const me = await owner("/api/me");
    expect(me.headers.get("cache-control")).toBe("no-store");
    expect((await app.request("/api/health")).headers.get("cache-control")).toBe("no-store");
  });
});

describe("pembatas percobaan login per akun", () => {
  it("lebih dari batas kegagalan dari satu IP -> 429 + Retry-After, juga untuk password yang benar", async () => {
    const email = "sec-owner@test.local";
    for (let i = 0; i < LOGIN_LIMITS.perPair.limit; i++) expect((await signIn(email, `salah-${i}-xyz`)).status).toBe(401);
    const blocked = await signIn(email, "rahasia-uji-123");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    // akun lain dari IP yang sama tidak ikut terblokir
    expect((await signIn("sec-admin@test.local", "rahasia-uji-123")).status).toBe(200);
  });

  it("login berhasil mengembalikan jatah: login sah berulang tidak pernah terblokir", async () => {
    for (let i = 0; i < LOGIN_LIMITS.perPair.limit * 2; i++) expect((await signIn("sec-owner@test.local", "rahasia-uji-123")).status).toBe(200);
  });

  it("tebakan dari banyak IP untuk satu akun tetap dibatasi per email", async () => {
    const email = "sec-admin@test.local";
    let blocked = 0;
    for (let i = 0; i < LOGIN_LIMITS.perEmail.limit + 5; i++) {
      const res = await app.request(
        "/api/auth/sign-in/email",
        { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email, password: `tebakan-${i}-abc` }) },
        peer(`198.51.100.${(i % 200) + 1}`),
      );
      if (res.status === 429) blocked++;
    }
    // Keputusan owner #134: 20 kegagalan per email per jam; percobaan ke-21 dst. dari IP mana pun ditolak
    expect(LOGIN_LIMITS.perEmail.limit).toBe(20);
    expect(blocked).toBe(5);
  });

  it("badan login terlalu besar ditolak 413", async () => {
    const res = await app.request(
      "/api/auth/sign-in/email",
      { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email: "a@test.local", password: "x".repeat(10_000) }) },
      peer("127.0.0.1"),
    );
    expect(res.status).toBe(413);
  });
});

describe("kebijakan password & reset oleh admin", () => {
  const create = (body: Record<string, unknown>) => admin("/api/staff", { method: "POST", body });

  it("pembuatan akun menolak password pendek, umum, memuat email/nama, atau terlalu panjang", async () => {
    const base = { name: "Pegawai Contoh", roles: ["kasir"] };
    for (const [email, password] of [
      ["sec-p1@test.local", "pendek1"],
      ["sec-p1b@test.local", "kopi-uj"],
      ["sec-p1c@test.local", "password1"],
      ["sec-p2@test.local", "password123"],
      ["budi.contoh@test.local", "budi.contoh-2026"],
      ["sec-p4@test.local", "PegawaiContoh-1"],
      ["sec-p5@test.local", "x".repeat(200)],
    ] as const) {
      const res = await create({ ...base, login: { email, password } });
      expect(res.status, password).toBe(400);
    }
    expect((await create({ ...base, login: { email: "sec-ok@test.local", password: "kuda-biru-minum-kopi" } })).status).toBe(201);
    // Keputusan owner #128: minimal 8 karakter (8 diterima, 7 ditolak)
    const short = await create({ ...base, login: { email: "sec-ok8@test.local", password: "kopi-uji" } });
    expect(short.status).toBe(201);
    const tooShort = await create({ ...base, login: { email: "sec-no7@test.local", password: "kopi-uj" } });
    expect(tooShort.status).toBe(400);
    expect(JSON.stringify(await tooShort.json())).toContain("minimal 8");
  });

  it("akun owner: SEMUA data hanya bisa diubah owner (admin dan super admin 403), password tetap", async () => {
    const list = await j(owner("/api/staff"));
    const ownerRow = list.find((s: { email: string }) => s.email === "sec-owner@test.local");
    const superLogin = await makeUser("sec-super@test.local", ["super_admin"]);
    const superAdmin = await login(superLogin.email, superLogin.password);
    for (const client of [admin, superAdmin]) {
      for (const body of [{ password: "kuda-biru-minum-kopi" }, { active: false }, { phone: "081200000099" }, { name: "Nama Lain" }, { notes: "catatan" }, { roles: ["owner", "admin"] }]) {
        const res = await client(`/api/staff/${ownerRow.id}`, { method: "PATCH", body });
        expect(res.status, JSON.stringify(body)).toBe(403);
        expect(JSON.stringify(await res.json())).toContain("owner");
      }
    }
    // tidak ada yang berubah; owner sendiri tetap boleh mengubah datanya
    expect((await signIn("sec-owner@test.local", "rahasia-uji-123")).status).toBe(200);
    const unchanged = (await j(owner("/api/staff"))).find((s: { id: string }) => s.id === ownerRow.id);
    expect(unchanged.phone).not.toBe("081200000099");
    expect((await owner(`/api/staff/${ownerRow.id}`, { method: "PATCH", body: { notes: "catatan owner" } })).status).toBe(200);
  });

  it("akun super admin: owner dan super admin boleh mengubah, admin tidak boleh mengubah apa pun", async () => {
    await makeUser("sec-super2@test.local", ["super_admin"]);
    const superLogin = await makeUser("sec-super3@test.local", ["super_admin"]);
    const superAdmin = await login(superLogin.email, superLogin.password);
    const list = await j(owner("/api/staff"));
    const target = list.find((s: { email: string }) => s.email === "sec-super2@test.local");
    for (const body of [{ password: "kuda-biru-minum-kopi" }, { active: false }, { phone: "081200000098" }, { name: "Nama Lain" }, { notes: "catatan" }]) {
      const res = await admin(`/api/staff/${target.id}`, { method: "PATCH", body });
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect(JSON.stringify(await res.json())).toContain("super admin");
    }
    expect((await superAdmin(`/api/staff/${target.id}`, { method: "PATCH", body: { phone: "081200000097" } })).status).toBe(200);
    expect((await owner(`/api/staff/${target.id}`, { method: "PATCH", body: { notes: "oleh owner" } })).status).toBe(200);
  });

  it("admin tetap boleh mengubah akun admin, kasir, dan lainnya", async () => {
    const u = await makeUser("sec-biasa@test.local", ["kasir"]);
    const row = (await j(admin("/api/staff"))).find((s: { email: string }) => s.email === u.email);
    expect((await admin(`/api/staff/${row.id}`, { method: "PATCH", body: { phone: "081200000096", notes: "ok" } })).status).toBe(200);
  });

  it("reset password mengakhiri semua sesi akun itu dan password baru harus lolos kebijakan", async () => {
    const u = await makeUser("sec-reset@test.local", ["teknisi"]);
    const teknisi = await login(u.email, u.password);
    expect((await teknisi("/api/me")).status).toBe(200);
    const list = await j(admin("/api/staff"));
    const row = list.find((s: { email: string }) => s.email === u.email);
    expect((await admin(`/api/staff/${row.id}`, { method: "PATCH", body: { password: "pendek" } })).status).toBe(400);
    expect((await teknisi("/api/me")).status).toBe(200);
    expect((await admin(`/api/staff/${row.id}`, { method: "PATCH", body: { password: "kuda-hijau-minum-teh" } })).status).toBe(200);
    expect((await teknisi("/api/me")).status).toBe(401);
    const sessions = await db.select({ id: session.id }).from(session).innerJoin(userTable, eq(userTable.id, session.userId)).where(eq(userTable.email, u.email));
    expect(sessions).toHaveLength(0);
    expect((await signIn(u.email, "kuda-hijau-minum-teh")).status).toBe(200);
  });

  it("password lemah pada PATCH pegawai menggagalkan seluruh perubahan (role/status tidak ikut tersimpan)", async () => {
    const u = await makeUser("sec-atomic@test.local", ["teknisi"]);
    const list = await j(admin("/api/staff"));
    const row = list.find((s: { email: string }) => s.email === u.email);
    const res = await admin(`/api/staff/${row.id}`, { method: "PATCH", body: { roles: ["noc"], active: false, password: "pendek" } });
    expect(res.status).toBe(400);
    const after = (await j(admin("/api/staff"))).find((s: { email: string }) => s.email === u.email);
    expect(after.roles).toEqual(["teknisi"]);
    expect(after.active).toBe(true);
  });
});

describe("PATCH parsial tidak mengisi default (regresi: field ber-default ikut tertimpa)", () => {
  it("pegawai: mengubah satu field tidak mengosongkan role dan tidak mengaktifkan kembali akun nonaktif", async () => {
    const created = await j(admin("/api/staff", { method: "POST", body: { name: "Pegawai Patch", roles: ["kasir", "noc"], active: false, notes: "awal" } }));
    const patched = await j(admin(`/api/staff/${created.id}`, { method: "PATCH", body: { phone: "081200000077" } }));
    expect(patched).toMatchObject({ phone: "081200000077", active: false, notes: "awal" });
    expect([...patched.roles].sort()).toEqual(["kasir", "noc"]);
  });

  it("paket: harga saja tidak mengaktifkan kembali paket nonaktif atau mereset urutan", async () => {
    const created = await j(admin("/api/packages", { method: "POST", body: { name: "Paket Patch", speedMbps: 10, price: 100000, mikrotikProfile: "PATCH-10", active: false, sortOrder: 7 } }));
    const patched = await j(admin(`/api/packages/${created.id}`, { method: "PATCH", body: { price: 120000 } }));
    expect(patched).toMatchObject({ price: 120000, active: false, sortOrder: 7 });
  });

  it("barang inventaris: satu field tidak mereset stok minimum, serialisasi, atau status aktif", async () => {
    const created = await j(
      admin("/api/inventory/items", { method: "POST", body: { name: "Barang Patch", category: "Kabel", unit: "m", minStock: 25, isSerialized: true, active: false } }),
    );
    const patched = await j(admin(`/api/inventory/items/${created.id}`, { method: "PATCH", body: { brand: "Merek Contoh" } }));
    expect(patched).toMatchObject({ brand: "Merek Contoh", minStock: 25, isSerialized: true, active: false });
  });

  it("template pesan: mengubah deskripsi tidak mengaktifkan kembali template yang dinonaktifkan", async () => {
    const originalDescription = (await j(admin("/api/message-templates"))).find((t: { key: string }) => t.key === "REMINDER_H1")?.description ?? null;
    expect((await admin("/api/message-templates/REMINDER_H1", { method: "PUT", body: { active: false } })).status).toBe(200);
    const patched = await j(admin("/api/message-templates/REMINDER_H1", { method: "PUT", body: { description: "Uji patch keamanan" } }));
    expect(patched).toMatchObject({ description: "Uji patch keamanan", active: false });
    expect((await admin("/api/message-templates/REMINDER_H1", { method: "PUT", body: { active: true } })).status).toBe(200);
    // kembalikan deskripsi asli (data awal dipakai tes lain)
    expect((await admin("/api/message-templates/REMINDER_H1", { method: "PUT", body: { description: originalDescription } })).status).toBe(200);
  });

  it("OLT: mengubah catatan tidak mereset vendor, model, SNMP, dan protokol CLI", async () => {
    const created = await j(
      admin("/api/topology/olts", { method: "POST", body: { name: "OLT Patch", vendor: "ZTE", model: "C300", snmpVersion: "3", cliProtocol: "ssh" } }),
    );
    const patched = await j(admin(`/api/topology/olts/${created.id}`, { method: "PATCH", body: { notes: "catatan baru" } }));
    expect(patched).toMatchObject({ notes: "catatan baru", model: "C300", snmpVersion: "3", cliProtocol: "ssh" });
  });

  it("RK & ODP: mengubah catatan tidak mengembalikan status ke aktif", async () => {
    const olt = await j(admin("/api/topology/olts", { method: "POST", body: { name: "OLT RK Patch" } }));
    await admin(`/api/topology/olts/${olt.id}/pon-ports`, { method: "POST", body: { shelf: 1, slot: 1, ports: [1] } });
    const tree = await j(owner("/api/topology/olts"));
    const pon = tree.find((o: { id: string }) => o.id === olt.id).ponPorts[0];
    const area = await j(admin("/api/topology/areas", { method: "POST", body: { name: "Area Patch", shortCode: "PTCH", ponPortId: pon.id } }));
    const rk = await j(admin("/api/topology/rks", { method: "POST", body: { areaId: area.id, rkNo: 1, status: "planned" } }));
    const patchedRk = await j(admin(`/api/topology/rks/${rk.id}`, { method: "PATCH", body: { notes: "uji" } }));
    expect(patchedRk).toMatchObject({ notes: "uji", status: "planned" });
    const odp = await j(admin("/api/topology/odps", { method: "POST", body: { rkId: rk.id, rkPort: 1, status: "inactive" } }));
    const patchedOdp = await j(admin(`/api/topology/odps/${odp.id}`, { method: "PATCH", body: { notes: "uji" } }));
    expect(patchedOdp).toMatchObject({ notes: "uji", status: "inactive" });
  });
});

describe("anti-SSRF alamat perangkat", () => {
  it("router: link-local/metadata/multicast ditolak, alamat LAN diterima", async () => {
    for (const host of ["169.254.169.254", "169.254.1.1", "metadata.google.internal", "0.0.0.0", "224.0.0.5", "fe80::1"]) {
      const res = await admin("/api/network/routers", { method: "POST", body: { name: `Router ${host}`, host } });
      expect(res.status, host).toBe(400);
    }
    const ok = await admin("/api/network/routers", { method: "POST", body: { name: "Router Contoh Sec", host: "192.0.2.10", username: "api-uji", password: "sandi-uji-123" } });
    expect(ok.status).toBe(201);
    const id = (await j(ok)).id as string;
    const moved = await admin(`/api/network/routers/${id}`, { method: "PATCH", body: { host: "169.254.169.254", password: "sandi-uji-123" } });
    expect(moved.status).toBe(400);
  });

  it("OLT: IP manajemen divalidasi (bukan host berformat bebas, bukan link-local)", async () => {
    const make = (mgmtHost: string | null | undefined) => admin("/api/topology/olts", { method: "POST", body: { name: `OLT Sec ${String(mgmtHost)}`, ...(mgmtHost === undefined ? {} : { mgmtHost }) } });
    for (const bad of ["169.254.169.254", "http://192.0.2.5", "192.0.2.5:23", "olt baru", "metadata.google.internal"]) {
      expect((await make(bad)).status, bad).toBe(400);
    }
    expect((await make("192.0.2.20")).status).toBe(201);
    expect((await make(null)).status).toBe(201);
    expect((await make(undefined)).status).toBe(201);
  });

  it("GenieACS: alamat NBI link-local ditolak di Pengaturan", async () => {
    const base = { enabled: false, refreshMinutes: 15, staleInformHours: 24, liveWrites: false, wifiChangeVia: "olt" };
    expect((await owner("/api/settings/genieacs", { method: "PUT", body: { ...base, nbiUrl: "http://169.254.169.254" } })).status).toBe(400);
    expect((await owner("/api/settings/genieacs", { method: "PUT", body: { ...base, nbiUrl: "http://genieacs-nbi:7557" } })).status).toBe(200);
    expect((await owner("/api/settings/genieacs", { method: "PUT", body: { ...base, nbiUrl: "" } })).status).toBe(200);
  });
});

describe("pengaturan: hak per kunci", () => {
  it("admin hanya boleh mengubah payment_instructions; kunci lain khusus owner/super admin", async () => {
    const company = await j(owner("/api/settings"));
    expect((await admin("/api/settings/company", { method: "PUT", body: company.company })).status).toBe(403);
    expect((await admin("/api/settings/mikrotik", { method: "PUT", body: { dryRun: false } })).status).toBe(403);
    expect((await admin("/api/settings/payment_instructions", { method: "PUT", body: company.payment_instructions })).status).toBe(200);
  });
});

describe("webhook: pembatas laju", () => {
  it("payment gateway: melewati batas per menit dijawab 429 (tanda tangan tak perlu dihitung)", async () => {
    let last = 0;
    for (let i = 0; i <= WEBHOOK_RATE_LIMITS.payments.limit; i++) {
      last = (await app.request("/api/webhooks/payments/simulator", { method: "POST", body: "{}" }, peer("203.0.113.9"))).status;
    }
    expect(last).toBe(429);
    // IP pengirim lain tidak terpengaruh
    expect((await app.request("/api/webhooks/payments/simulator", { method: "POST", body: "{}" }, peer("203.0.113.10"))).status).not.toBe(429);
  }, 60_000);
});

describe("log error tanpa parameter query", () => {
  it("500 dari database tidak mencatat nilai parameter, detail pg, atau data pelanggan", async () => {
    const pg = Object.assign(new Error("some pg failure"), { code: "XX000", detail: "Key (phone)=(081200000001) bocor" });
    const boom = Object.assign(new Error("Failed query: insert into customers (name, phone) values ($1, $2)\nparams: Pelanggan Contoh,081200000001"), {
      name: "DrizzleQueryError",
      params: ["Pelanggan Contoh", "081200000001"],
      cause: pg,
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const probe = new Hono().get("/boom", () => {
        throw boom;
      });
      probe.onError(errorHandler);
      const res = await probe.request("/boom");
      expect(res.status).toBe(500);
      // Tanpa middleware requestId, ID permintaan bernilai null (lihat test/request-id.test.ts)
      expect(await res.json()).toEqual({ error: "Terjadi kesalahan pada server", requestId: null });
      const logged = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      expect(logged).toContain("Failed query: insert into customers");
      expect(logged).toContain("XX000");
      expect(logged).not.toContain("081200000001");
      expect(logged).not.toContain("Pelanggan Contoh");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("audit: aksi sensitif tercatat", () => {
  it("reset password pegawai tercatat tanpa nilai password", async () => {
    const rows = await db.select().from(auditLogs).where(eq(auditLogs.action, "staff.update"));
    const text = JSON.stringify(rows);
    expect(text).toContain("passwordChanged");
    expect(text).not.toContain("kuda-hijau-minum-teh");
  });
});

// Gambaran konfigurasi yang dipakai tes ini (mencegah salah baca saat produksi)
describe("lingkungan tes", () => {
  it("NODE_ENV test dan WEB_ORIGIN dikenal", () => {
    expect(env.NODE_ENV).toBe("test");
  });
});

describe("rahasia: konvensi kolom", () => {
  it("kolom berisi rahasia berakhiran _enc (terenkripsi) atau _hash; selain daftar putih yang disengaja", async () => {
    const { rows } = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name ~* '(password|secret|token|api_?key|credential|private_?key)'`,
    );
    // Milik better-auth: session.token (token sesi opak), account.password (hash scrypt), token OAuth (tidak dipakai: tanpa login sosial); kolom *_at hanya cap waktu
    const allowed = new Set(["session.token", "account.password", "account.access_token", "account.refresh_token", "account.id_token"]);
    const bad = rows
      .map((r) => `${r.table_name}.${r.column_name}`)
      .filter((n) => !allowed.has(n) && !/(_enc|_hash|_at)$/.test(n));
    expect(bad, `kolom rahasia tanpa enkripsi/hash: ${bad.join(", ")}`).toEqual([]);
    // Kolom terenkripsi memang ada (rotasi kunci menemukannya otomatis)
    expect(rows.some((r) => r.column_name.endsWith("_enc"))).toBe(true);
  });
});
