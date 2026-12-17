/**
 * Uji keputusan pemilik #40a: satu password PPPoE bersama untuk semua pelanggan (menggantikan #3).
 * Data fiktif: email *@test.local, area "TSTP", titik sekitar Monas, password "contoh-bersama-123".
 */
import { buildOdpCode, buildRkCode, looksGeneratedPppoePassword, ODP_PORT_COUNT, RK_PORT_COUNT } from "@omvi/core";
import { eq } from "@omvi/db";
import { areas, auditLogs, odpPorts, odps, olts, packages, ponPorts, pppoeRotations, rkPorts, rks, settings, subscriptions } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { createSecretBox } from "../src/lib/secrets";
import { loginAs, type Client } from "./auth-helpers";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const SHARED = "contoh-bersama-123";
const SHARED_2 = "contoh-bersama-456";
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

let owner: Client;
let superAdmin: Client;
let admin: Client;
let kasir: Client;
let noc: Client;
let teknisi: Client;
let sales: Client;
let portIds: string[] = [];
let pkg: string;
let nextPort = 0;
let pendingId = "";

async function create(client: Client, name: string, sub: Record<string, unknown> = {}) {
  const res = await client("/api/customers", {
    method: "POST",
    body: { name, subscription: { packageId: pkg, odpPortId: portIds[nextPort++], ...sub } },
  });
  const data = await j(res);
  return { status: res.status, data, subId: data.subscription?.id as string | undefined };
}

const storedPassword = async (subId: string) => {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, subId));
  return row!.pppoePasswordEnc ? box.decrypt(row!.pppoePasswordEnc) : null;
};
const setMode = (client: Client, mode: "shared" | "unique") => client("/api/settings/pppoe", { method: "PUT", body: { mode } });

beforeAll(async () => {
  [owner, superAdmin, admin, kasir, noc, teknisi, sales] = await Promise.all([
    loginAs("pppoe-owner@test.local", ["owner"]),
    loginAs("pppoe-super@test.local", ["super_admin"]),
    loginAs("pppoe-admin@test.local", ["admin"]),
    loginAs("pppoe-kasir@test.local", ["kasir"]),
    loginAs("pppoe-noc@test.local", ["noc"]),
    loginAs("pppoe-teknisi@test.local", ["teknisi"]),
    loginAs("pppoe-sales@test.local", ["sales"]),
  ]);
  const [olt] = await db.insert(olts).values({ name: "OLT Contoh Bersama" }).returning();
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 6, port: 4, code: "1.6.4" }).returning();
  const [area] = await db.insert(areas).values({ name: "Zona Uji Bersama", shortCode: "TSTP", ponPortId: pon!.id }).returning();
  const [rk] = await db.insert(rks).values({ areaId: area!.id, rkNo: 1, code: buildRkCode("TSTP", "1.6.4", 1) }).returning();
  const rkPortRows = await db.insert(rkPorts).values(Array.from({ length: RK_PORT_COUNT }, (_, i) => ({ rkId: rk!.id, portNo: i + 1 }))).returning();
  const [odp] = await db
    .insert(odps)
    .values({ rkPortId: rkPortRows.find((p) => p.portNo === 2)!.id, code: buildOdpCode(rk!.code, 2), status: "active", location: { lat: -6.1752, lng: 106.8273 } })
    .returning();
  const ports = await db.insert(odpPorts).values(Array.from({ length: ODP_PORT_COUNT }, (_, i) => ({ odpId: odp!.id, portNo: i + 1 }))).returning();
  portIds = [...ports].sort((a, b) => a.portNo - b.portNo).map((p) => p.id);
  const [p] = await db.select().from(packages).where(eq(packages.name, "15 Mbps"));
  pkg = p!.id;
});

afterAll(async () => {
  await db.update(odps).set({ location: null }).where(eq(odps.code, buildOdpCode(buildRkCode("TSTP", "1.6.4", 1), 2)));
  await pool.end();
});

describe("pengaturan: bawaan mode bersama, nilai tidak pernah bocor", () => {
  it("bawaan = shared dan belum ada password bersama", async () => {
    const all = await j(owner("/api/settings"));
    expect(all.pppoe).toEqual({ mode: "shared" });
    expect(Object.keys(all)).not.toContain("pppoe_shared");
    const status = await j(owner("/api/pppoe-shared"));
    expect(status).toMatchObject({ mode: "shared", hasSharedPassword: false, mismatchCount: 0 });
  });

  it("status & isi password hanya owner/super_admin", async () => {
    for (const client of [admin, kasir, noc, teknisi, sales]) {
      expect((await client("/api/pppoe-shared")).status).toBe(403);
      expect((await client("/api/pppoe-shared/password", { method: "PUT", body: { password: SHARED } })).status).toBe(403);
    }
    // mode (pengaturan umum) juga khusus owner/super_admin
    for (const client of [admin, kasir, noc]) expect((await setMode(client, "unique")).status).toBe(403);
  });
});

describe("mode bersama, password belum diisi: tidak pernah membuat password acak", () => {
  it("layanan menunggu pasang boleh dibuat tanpa password; layanan langsung aktif ditolak", async () => {
    const pending = await create(admin, "Pelanggan Bersama Satu");
    expect(pending.status).toBe(201);
    expect(pending.data.subscription.hasPppoePassword).toBe(false);
    expect(await storedPassword(pending.subId!)).toBeNull();
    pendingId = pending.subId!;

    const active = await create(admin, "Pelanggan Bersama Aktif", { status: "active" });
    expect(active.status).toBe(409);
    expect(active.data.error).toContain("Pengaturan > Password PPPoE");
    nextPort--; // port tidak terpakai karena gagal
  });

  it("aktivasi layanan tanpa password bersama ditolak dengan petunjuk ke Pengaturan", async () => {
    const res = await admin(`/api/subscriptions/${pendingId}`, { method: "PATCH", body: { status: "active" } });
    expect(res.status).toBe(409);
    expect((await j(res)).error).toContain("Pengaturan > Password PPPoE");
    expect((await db.select().from(subscriptions).where(eq(subscriptions.id, pendingId)))[0]!.status).toBe("pending_install");
  });

  it("kesiapan go-live: item wajib belum siap", async () => {
    const report = await j(admin("/api/go-live"));
    const item = report.checks.find((c: { key: string }) => c.key === "pppoe_shared_password");
    expect(item).toMatchObject({ status: "pending", required: true });
  });
});

describe("mengisi password bersama", () => {
  it("validasi: terlalu pendek, spasi, karakter terlarang CLI ZTE", async () => {
    for (const password of ["abc", "ada spasi 123", "kutip'123", "x".repeat(65), ""]) {
      expect((await owner("/api/pppoe-shared/password", { method: "PUT", body: { password } })).status, password).toBe(400);
    }
    expect((await owner("/api/pppoe-shared/password", { method: "PUT", body: {} })).status).toBe(400);
  });

  it("owner mengisi: respons & pengaturan tidak memuat nilainya; audit tanpa nilai; tersimpan terenkripsi", async () => {
    const res = await owner("/api/pppoe-shared/password", { method: "PUT", body: { password: SHARED } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SHARED);
    expect(JSON.parse(text)).toMatchObject({ mode: "shared", hasSharedPassword: true });

    expect(await (await owner("/api/settings")).text()).not.toContain(SHARED);
    expect(await (await admin("/api/settings")).text()).not.toContain(SHARED);
    expect(Object.keys(await j(owner("/api/settings")))).not.toContain("pppoe_shared");

    const [row] = await db.select().from(settings).where(eq(settings.key, "pppoe_shared"));
    expect(JSON.stringify(row!.value)).not.toContain(SHARED);
    expect(box.decrypt((row!.value as { passwordEnc: string }).passwordEnc)).toBe(SHARED);

    const audits = await db.select().from(auditLogs).where(eq(auditLogs.entityId, "pppoe"));
    expect(audits.some((a) => a.action === "pppoe.shared_password_set")).toBe(true);
    expect(JSON.stringify(audits)).not.toContain(SHARED);
  });

  it("super_admin boleh mengganti; audit 'changed'", async () => {
    expect((await superAdmin("/api/pppoe-shared/password", { method: "PUT", body: { password: SHARED_2 } })).status).toBe(200);
    expect((await superAdmin("/api/pppoe-shared/password", { method: "PUT", body: { password: SHARED } })).status).toBe(200);
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.entityId, "pppoe"));
    expect(audits.filter((a) => a.action === "pppoe.shared_password_changed").length).toBe(2);
    expect(JSON.stringify(audits)).not.toContain(SHARED_2);
  });
});

describe("mode bersama: layanan baru memakai password bersama", () => {
  it("pelanggan baru (menunggu pasang) menyimpan password bersama; tidak acak", async () => {
    const c = await create(admin, "Pelanggan Bersama Dua");
    expect(c.status).toBe(201);
    expect(c.data.subscription.hasPppoePassword).toBe(true);
    expect(JSON.stringify(c.data)).not.toContain(SHARED);
    const stored = await storedPassword(c.subId!);
    expect(stored).toBe(SHARED);
    expect(looksGeneratedPppoePassword(stored!)).toBe(false);
  });

  it("layanan langsung aktif juga memakai password bersama", async () => {
    const c = await create(admin, "Pelanggan Bersama Aktif Dua", { status: "active" });
    expect(c.status).toBe(201);
    expect(await storedPassword(c.subId!)).toBe(SHARED);
  });

  it("mengetik password di form ditolak (password layanan tidak diisi manual)", async () => {
    const c = await create(admin, "Pelanggan Bersama Manual", { pppoePassword: "ketik-sendiri-1" });
    expect(c.status).toBe(400);
    expect(c.data.error).toContain("password bersama");
    nextPort--;
  });

  it("layanan menunggu pasang yang dibuat sebelum password diisi menjadi aktif dengan password bersama", async () => {
    // pendingId dibuat sebelum password bersama diisi (password tersimpan kosong)
    expect(await storedPassword(pendingId)).toBeNull();
    const res = await admin(`/api/subscriptions/${pendingId}`, { method: "PATCH", body: { status: "active" } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await storedPassword(pendingId)).toBe(SHARED);
    // layanan lama dengan password acak (dibuat saat mode unik) juga diselaraskan saat aktivasi
    const old = await create(admin, "Pelanggan Bersama Lama");
    await db.update(subscriptions).set({ pppoePasswordEnc: box.encrypt("AcakLama2345") }).where(eq(subscriptions.id, old.subId!));
    expect((await admin(`/api/subscriptions/${old.subId}`, { method: "PATCH", body: { status: "active" } })).status).toBe(200);
    expect(await storedPassword(old.subId!)).toBe(SHARED);
  });

  it("layanan yang ONU-nya sudah diprovisioning tidak ditimpa saat aktivasi walau password bersama sudah diganti", async () => {
    const c = await create(admin, "Pelanggan Bersama Terprovisioning");
    expect(await storedPassword(c.subId!)).toBe(SHARED);
    await db.update(subscriptions).set({ onuIndex: 7 }).where(eq(subscriptions.id, c.subId!));
    expect((await owner("/api/pppoe-shared/password", { method: "PUT", body: { password: SHARED_2 } })).status).toBe(200);
    try {
      expect((await admin(`/api/subscriptions/${c.subId}`, { method: "PATCH", body: { status: "active" } })).status).toBe(200);
      // ONU sudah memakai password lama: secret router tidak boleh diam-diam berbeda dari ONU
      expect(await storedPassword(c.subId!)).toBe(SHARED);
    } finally {
      await owner("/api/pppoe-shared/password", { method: "PUT", body: { password: SHARED } });
    }
  });
});

describe("mode bersama: buat ulang & rotasi dinonaktifkan (409)", () => {
  let subId: string;
  beforeAll(async () => {
    const c = await create(admin, "Pelanggan Bersama Tiga");
    subId = c.subId!;
  });

  it("buat ulang password: 409 untuk admin/owner, password tidak berubah", async () => {
    for (const client of [admin, owner, superAdmin]) {
      const res = await client(`/api/subscriptions/${subId}/pppoe-password/regenerate`, { method: "POST" });
      expect(res.status).toBe(409);
      expect((await j(res)).error).toContain("password bersama");
    }
    expect(await storedPassword(subId)).toBe(SHARED);
    // Role lain tetap ditolak 403 (bukan 409)
    for (const client of [kasir, noc, teknisi, sales]) {
      expect((await client(`/api/subscriptions/${subId}/pppoe-password/regenerate`, { method: "POST" })).status).toBe(403);
    }
  });

  it("rotasi password (OLT + router) dan ulangi rotasi: 409", async () => {
    // rotasi yang ONU-nya belum tersentuh tidak diulang di mode bersama
    const [pendingRotation] = await db.insert(pppoeRotations).values({ subscriptionId: subId, status: "pending", requestedByLabel: "Penguji" }).returning();
    const pendingRotationId = pendingRotation!.id;
    for (const client of [admin, noc, owner]) {
      const res = await client(`/api/olt/subscriptions/${subId}/rotate-pppoe`, { method: "POST" });
      expect(res.status).toBe(409);
      expect((await j(res)).error).toContain("rotasi");
      const retry = await client(`/api/olt/rotations/${pendingRotationId}/retry`, { method: "POST" });
      expect(retry.status).toBe(409);
    }
    for (const client of [kasir, teknisi, sales]) {
      expect((await client(`/api/olt/subscriptions/${subId}/rotate-pppoe`, { method: "POST" })).status).toBe(403);
    }
  });

  it("buka password: noc/owner/super_admin saja (diaudit); admin tidak; nilainya password bersama", async () => {
    const url = `/api/subscriptions/${subId}/pppoe-password/reveal`;
    for (const client of [noc, owner, superAdmin]) {
      const res = await client(url, { method: "POST" });
      expect(res.status).toBe(200);
      expect((await j(res)).password).toBe(SHARED);
    }
    for (const client of [admin, kasir, teknisi, sales]) expect((await client(url, { method: "POST" })).status).toBe(403);
    const reveals = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, subId))).filter((a) => a.action === "reveal_pppoe_password");
    expect(reveals.length).toBe(3);
    expect(JSON.stringify(reveals)).not.toContain(SHARED);
  });

  it("set manual tetap pengecualian owner/super_admin yang diaudit; admin ditolak", async () => {
    const url = `/api/subscriptions/${subId}/pppoe-password`;
    expect((await admin(url, { method: "PUT", body: { password: "manual-uji-789" } })).status).toBe(403);
    expect((await owner(url, { method: "PUT", body: { password: "manual-uji-789" } })).status).toBe(200);
    expect(await storedPassword(subId)).toBe("manual-uji-789");
    const audits = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, subId))).filter((a) => a.action === "subscription.pppoe_password");
    expect(audits.length).toBe(1);
    expect(JSON.stringify(audits)).not.toContain("manual-uji-789");
  });

  it("go-live: layanan berpassword berbeda tampil sebagai peringatan berisi jumlah, tanpa nilai", async () => {
    await db.update(subscriptions).set({ status: "active" }).where(eq(subscriptions.id, subId));
    const res = await admin("/api/go-live");
    const text = await res.text();
    expect(text).not.toContain(SHARED);
    expect(text).not.toContain("manual-uji-789");
    const item = JSON.parse(text).checks.find((c: { key: string }) => c.key === "pppoe_shared_password");
    expect(item.status).toBe("warning");
    expect(item.detail).toMatch(/\d+ layanan aktif/);
    const status = await j(owner("/api/pppoe-shared"));
    expect(status.mismatchCount).toBeGreaterThanOrEqual(1);
    // kembalikan supaya tes lain tidak terpengaruh
    await owner(`/api/subscriptions/${subId}/pppoe-password`, { method: "PUT", body: { password: SHARED } });
  });
});

describe("mode unik: perilaku lama dipertahankan", () => {
  it("mode diubah owner (diaudit); layanan baru mendapat password acak; buat ulang berfungsi", async () => {
    expect((await setMode(owner, "unique")).status).toBe(200);
    // Berkas tes lain (berjalan paralel) bisa ikut mengubah mode ke "bersama": hitung hanya perubahan ke "unik"
    const audits = (await db.select().from(auditLogs).where(eq(auditLogs.action, "pppoe.mode_changed"))).filter(
      (a) => (a.after as { mode?: string } | null)?.mode === "unique",
    );
    expect(audits.length).toBe(1);
    expect(audits[0]!.after).toMatchObject({ mode: "unique" });

    const c = await create(admin, "Pelanggan Unik Satu");
    expect(c.status).toBe(201);
    const stored = await storedPassword(c.subId!);
    expect(looksGeneratedPppoePassword(stored!)).toBe(true);
    expect(stored).not.toBe(SHARED);

    expect((await admin(`/api/subscriptions/${c.subId}/pppoe-password/regenerate`, { method: "POST" })).status).toBe(200);
    const after = await storedPassword(c.subId!);
    expect(after).not.toBe(stored);
    expect(looksGeneratedPppoePassword(after!)).toBe(true);

    // password diketik di form diizinkan lagi
    const manual = await create(admin, "Pelanggan Unik Dua", { pppoePassword: "ketik-sendiri-1" });
    expect(manual.status).toBe(201);
    expect(await storedPassword(manual.subId!)).toBe("ketik-sendiri-1");
  });

  it("go-live: mode unik tidak mewajibkan password bersama", async () => {
    const report = await j(admin("/api/go-live"));
    const item = report.checks.find((c: { key: string }) => c.key === "pppoe_shared_password");
    expect(item).toMatchObject({ status: "ok", required: false });
  });

  it("kembali ke mode bersama", async () => {
    expect((await setMode(superAdmin, "shared")).status).toBe(200);
    expect((await owner("/api/settings/pppoe", { method: "PUT", body: { mode: "acak" } })).status).toBe(400);
    expect((await j(owner("/api/settings"))).pppoe).toEqual({ mode: "shared" });
  });
});
