/**
 * Uji keputusan owner 17 Des 2026 tentang pembacaan pengaturan (#130/#153): GET /api/settings hanya untuk
 * owner, super admin, admin dan NOC; kasir, sales dan teknisi 403. Yang masih dibutuhkan halaman kasir/teknisi
 * tersedia lewat endpoint lain yang lebih sempit. Data fiktif: email *@test.local.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool } from "../src/db";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

let owner: Client, superAdmin: Client, admin: Client, noc: Client, kasir: Client, sales: Client, teknisi: Client;

beforeAll(async () => {
  [owner, superAdmin, admin, noc, kasir, sales, teknisi] = await Promise.all([
    loginAs("akses6-owner@test.local", ["owner"]),
    loginAs("akses6-super@test.local", ["super_admin"]),
    loginAs("akses6-admin@test.local", ["admin"]),
    loginAs("akses6-noc@test.local", ["noc"]),
    loginAs("akses6-kasir@test.local", ["kasir"]),
    loginAs("akses6-sales@test.local", ["sales"]),
    loginAs("akses6-teknisi@test.local", ["teknisi"]),
  ]);
});

afterAll(async () => {
  await pool.end();
});

describe("baca pengaturan (keputusan owner #130/#153)", () => {
  it("owner, super admin, admin dan NOC boleh membaca; rahasia tetap tersaring", async () => {
    for (const [name, client] of Object.entries({ owner, superAdmin, admin, noc })) {
      const res = await client("/api/settings");
      expect(res.status, name).toBe(200);
      const all = await j(res);
      expect(all.company).toBeDefined();
      expect(all.billing).toBeDefined();
    }
    // rahasia GenieACS (kredensial NBI terenkripsi) tidak pernah dikirim ke browser
    const body = JSON.stringify(await j(noc("/api/settings")));
    expect(body).not.toContain("passwordEnc");
    expect(body).not.toContain("usernameEnc");
  });

  it("kasir, sales dan teknisi ditolak 403 (juga untuk daftar strategi ID pelanggan)", async () => {
    for (const [name, client] of Object.entries({ kasir, sales, teknisi })) {
      for (const path of ["/api/settings", "/api/settings/customer-id-strategies"]) {
        const res = await client(path);
        expect(res.status, `${name} ${path}`).toBe(403);
        expect((await j(res)).error).toContain("akses");
      }
    }
    expect((await noc("/api/settings/customer-id-strategies")).status).toBe(200);
    expect((await admin("/api/settings/customer-id-strategies")).status).toBe(200);
  });

  it("tanpa login 401; tulis pengaturan tetap khusus owner/super admin (admin hanya payment_instructions)", async () => {
    const { app } = await import("../src/app");
    expect((await app.request("/api/settings")).status).toBe(401);
    const all = await j(owner("/api/settings"));
    expect((await noc("/api/settings/billing", { method: "PUT", body: all.billing })).status).toBe(403);
    expect((await kasir("/api/settings/billing", { method: "PUT", body: all.billing })).status).toBe(403);
    expect((await admin("/api/settings/billing", { method: "PUT", body: all.billing })).status).toBe(403);
  });

  it("halaman kasir tetap jalan tanpa /api/settings: daftar pegawai ringkas, opsi tiket, info pembayaran online", async () => {
    // Pemilih penugasan memakai GET /api/staff: non-admin hanya menerima id, nama, role pegawai aktif
    const staffList = await j(kasir("/api/staff"));
    expect(Array.isArray(staffList)).toBe(true);
    for (const s of staffList) expect(Object.keys(s).sort()).toEqual(["id", "name", "roles"]);
    expect((await teknisi("/api/staff")).status).toBe(200);
    expect((await kasir("/api/tickets/options")).status).toBe(200);
    expect((await kasir("/api/payment-gateway/public-settings")).status).toBe(200);
    expect((await kasir("/api/me")).status).toBe(200);
  });
});
