/**
 * Uji voucher hotspot (profil, batch, penjualan, cetak, CSV, laporan). Antrean = transport memori (tanpa Valkey)
 * dan tidak ada koneksi ke router: worker tidak dijalankan di sini (lihat apps/worker/test/hotspot-actions.test.ts).
 * Data fiktif: email *@test.local, router 192.0.2.50, kode voucher acak.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "@omvi/db";
import {
  auditLogs,
  cashAccounts,
  cashTransactions,
  commissions,
  hotspotActionRuns,
  hotspotProfiles,
  hotspotSales,
  networkDevices,
  settings,
  staff,
  voucherBatches,
  vouchers,
} from "@omvi/db/schema";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { rotateEncryptionKey } from "../src/lib/key-rotation";
import { createSecretBox } from "../src/lib/secrets";
import { voucherCodeHash } from "../src/lib/voucher-hash";
import { memoryHotspotTransport, type MemoryHotspotTransport } from "../src/services/hotspot-queue";
import { loginAs, type Client } from "./auth-helpers";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

let owner: Client, admin: Client, noc: Client, kasir: Client, teknisi: Client, sales: Client;
let queue: MemoryHotspotTransport;
let routerId: string;
let cashAccountId: string;
let resellerId: string;
const created = { batches: [] as string[], profiles: [] as string[] };

async function setHotspot(over: Record<string, unknown> = {}) {
  const value = { routerId: null, server: "", loginUrl: "", dnsName: "", cardNote: "", allowSaleUnsynced: false, resellerCommissionPercent: 0, usageIntervalMinutes: 10, ...over };
  await db.insert(settings).values({ key: "hotspot", value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

const key = () => `uji-${randomUUID()}`;
const post = (c: Client, path: string, body: unknown, headers: Record<string, string> = {}) => c(path, { method: "POST", body, headers });

async function newProfile(over: Record<string, unknown> = {}) {
  const res = await post(admin, "/api/hotspot/profiles", {
    routerId,
    name: `Voucher Uji ${randomBytes(3).toString("hex")}`,
    mikrotikProfile: "voucher-3j",
    uptimeLimit: "3h",
    price: 5000,
    validityDays: 7,
    ...over,
  });
  expect(res.status, await res.clone().text()).toBe(201);
  const p = await j(res);
  created.profiles.push(p.id);
  return p;
}

async function newBatch(profileId: string, count = 5, over: Record<string, unknown> = {}) {
  const res = await post(admin, "/api/hotspot/batches", { profileId, count, ...over });
  expect(res.status, await res.clone().text()).toBe(201);
  const b = await j(res);
  created.batches.push(b.batch.id);
  return b as { batch: { id: string; code: string }; run: { id: string; status: string } };
}

/** Meniru worker: voucher terbukti ada di router. */
async function markSynced(batchId: string) {
  await db.update(vouchers).set({ status: "synced", syncedAt: new Date() }).where(and(eq(vouchers.batchId, batchId), eq(vouchers.status, "generated")));
}

async function idsOf(batchId: string): Promise<string[]> {
  return (await db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.batchId, batchId)).orderBy(asc(vouchers.seq))).map((r) => r.id);
}

beforeAll(async () => {
  [owner, admin, noc, kasir, teknisi, sales] = await Promise.all([
    loginAs("hs-owner@test.local", ["owner"]),
    loginAs("hs-admin@test.local", ["admin"]),
    loginAs("hs-noc@test.local", ["noc"]),
    loginAs("hs-kasir@test.local", ["kasir"]),
    loginAs("hs-teknisi@test.local", ["teknisi"]),
    loginAs("hs-sales@test.local", ["sales"]),
  ]);
  queue = memoryHotspotTransport();
  const [router] = await db.insert(networkDevices).values({ name: `RB-HS-UJI-${randomBytes(3).toString("hex")}`, host: "192.0.2.50", apiTls: false, role: "pppoe_server" }).returning();
  routerId = router!.id;
  const [acc] = await db.select().from(cashAccounts).where(eq(cashAccounts.active, true)).limit(1);
  cashAccountId = acc!.id;
  const [rs] = await db.insert(staff).values({ name: "Reseller Contoh" }).returning();
  resellerId = rs!.id;
});

beforeEach(async () => {
  queue.jobs.length = 0;
  queue.failWith = null;
  await setHotspot();
});

afterAll(async () => {
  const batchIds = created.batches;
  if (batchIds.length) {
    await db.update(vouchers).set({ saleId: null }).where(inArray(vouchers.batchId, batchIds));
    await db.delete(hotspotSales);
    await db.delete(cashTransactions).where(eq(cashTransactions.refType, "hotspot_sale"));
    await db.delete(commissions).where(eq(commissions.staffId, resellerId));
    await db.delete(vouchers).where(inArray(vouchers.batchId, batchIds));
    await db.delete(hotspotActionRuns).where(eq(hotspotActionRuns.routerId, routerId));
    await db.delete(voucherBatches).where(inArray(voucherBatches.id, batchIds));
  }
  if (created.profiles.length) await db.delete(hotspotProfiles).where(inArray(hotspotProfiles.id, created.profiles));
  await db.delete(networkDevices).where(eq(networkDevices.id, routerId));
  await db.delete(staff).where(eq(staff.id, resellerId));
  await pool.end();
});

describe("hak akses", () => {
  it("teknisi dan sales ditolak di semua endpoint; kasir tidak boleh mengelola", async () => {
    for (const c of [teknisi, sales]) {
      for (const path of ["/api/hotspot/meta", "/api/hotspot/profiles", "/api/hotspot/batches", "/api/hotspot/vouchers", "/api/hotspot/sales", "/api/hotspot/sales/report", "/api/hotspot/runs", "/api/hotspot/options"]) {
        expect((await c(path)).status, path).toBe(403);
      }
      expect((await post(c, "/api/hotspot/sales", { voucherIds: [randomUUID()], cashAccountId }, { "idempotency-key": key() })).status).toBe(403);
      expect((await c(`/api/hotspot/print?batchId=${randomUUID()}`)).status).toBe(403);
    }
    const p = await newProfile();
    expect((await post(kasir, "/api/hotspot/profiles", { routerId, name: "X", mikrotikProfile: "p", price: 1 })).status).toBe(403);
    expect((await post(kasir, "/api/hotspot/batches", { profileId: p.id, count: 1 })).status).toBe(403);
    expect((await post(kasir, `/api/hotspot/batches/${randomUUID()}/cancel`, {})).status).toBe(403);
    expect((await post(kasir, "/api/hotspot/vouchers/retire", { voucherIds: [randomUUID()] })).status).toBe(403);
    expect((await post(kasir, "/api/hotspot/usage/refresh", { routerId })).status).toBe(403);
    expect((await post(kasir, `/api/hotspot/sales/${randomUUID()}/void`, { reason: "uji" })).status).toBe(403);
    expect((await kasir("/api/hotspot/profiles")).status).toBe(200);
    expect((await j(kasir("/api/hotspot/meta"))).permissions).toEqual({ view: true, manage: false, sell: true, print: true });
    expect((await j(noc("/api/hotspot/meta"))).permissions.manage).toBe(true);
    expect((await j(owner("/api/hotspot/meta"))).permissions).toEqual({ view: true, manage: true, sell: true, print: true });
  });

  it("tanpa login ditolak", async () => {
    const { app } = await import("../src/app");
    expect((await app.request("/api/hotspot/meta")).status).toBe(401);
  });
});

describe("profil", () => {
  it("membuat, mengubah, dan memvalidasi profil", async () => {
    const p = await newProfile({ quotaBytes: 500 * 1024 * 1024, rateLimit: "2M/2M" });
    expect(p).toMatchObject({ uptimeLimit: "3h", price: 5000, validityDays: 7, sharedUsers: 1, active: true, serverName: null });

    const patch = await admin(`/api/hotspot/profiles/${p.id}`, { method: "PATCH", body: { price: 7500, active: false, uptimeLimit: null } });
    expect(patch.status).toBe(200);
    expect(await j(patch)).toMatchObject({ price: 7500, active: false, uptimeLimit: null });

    const list = await j(noc("/api/hotspot/profiles"));
    expect(list.find((x: any) => x.id === p.id)).toMatchObject({ uptimeLabel: "Tanpa batas", routerName: expect.any(String) });
    expect((await admin(`/api/hotspot/profiles/${randomUUID()}`, { method: "PATCH", body: { price: 1 } })).status).toBe(404);

    // nama profil sama di router yang sama
    expect((await post(admin, "/api/hotspot/profiles", { routerId, name: p.name, mikrotikProfile: "x", price: 1 })).status).toBe(409);
    for (const bad of [
      { uptimeLimit: "tiga jam" },
      { price: -1 },
      { price: 1.5 },
      { mikrotikProfile: "profil; /system reset" },
      { rateLimit: "2M/2M;rm" },
      { validityDays: 0 },
      { sharedUsers: 0 },
      { routerId: "bukan-uuid" },
    ]) {
      const res = await post(admin, "/api/hotspot/profiles", { routerId, name: `Bad ${randomBytes(2).toString("hex")}`, mikrotikProfile: "p", price: 1, ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await post(admin, "/api/hotspot/profiles", { routerId: randomUUID(), name: "Router Hilang", mikrotikProfile: "p", price: 1 })).status).toBe(404);
  });

  it("router profil tidak bisa diganti setelah ada voucher", async () => {
    const p = await newProfile();
    await newBatch(p.id, 2);
    const [other] = await db.insert(networkDevices).values({ name: `RB-HS-LAIN-${randomBytes(3).toString("hex")}`, host: "192.0.2.51", role: "other" }).returning();
    const res = await admin(`/api/hotspot/profiles/${p.id}`, { method: "PATCH", body: { routerId: other!.id } });
    expect(res.status).toBe(409);
    await db.delete(networkDevices).where(eq(networkDevices.id, other!.id));
  });
});

describe("batch", () => {
  it("membuat voucher unik, terenkripsi, dan mengantrekan pengiriman ke router (tanpa menyentuh router)", async () => {
    const p = await newProfile({ price: 5000 });
    const { batch, run } = await newBatch(p.id, 30, { prefix: "tu", codeLength: 8 });
    expect(batch.code).toMatch(/^HV-\d{4}-\d{3}$/);
    expect(run.status).toBe("queued");
    expect(queue.jobs).toHaveLength(1);
    expect(queue.jobs[0]!.data).toEqual({ runId: run.id });
    expect(queue.jobs[0]!.options.attempts).toBeGreaterThan(1);

    const rows = await db.select().from(vouchers).where(eq(vouchers.batchId, batch.id));
    expect(rows).toHaveLength(30);
    expect(new Set(rows.map((r) => r.codeHash)).size).toBe(30);
    const codes = rows.map((r) => box.decrypt(r.codeEnc));
    expect(new Set(codes).size).toBe(30);
    for (const row of rows) {
      const code = box.decrypt(row.codeEnc);
      expect(code).toMatch(/^TU[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
      expect(row.codeHash).toBe(voucherCodeHash(env.OMVI_ENCRYPTION_KEY, code));
    }
    expect(rows.every((r) => r.status === "generated" && r.price === 5000 && r.syncedAt === null)).toBe(true);
    expect(rows.map((r) => r.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));

    const [runRow] = await db.select().from(hotspotActionRuns).where(eq(hotspotActionRuns.id, run.id));
    expect(runRow).toMatchObject({ action: "sync", routerId, batchId: batch.id, status: "queued" });
    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, batch.id), eq(auditLogs.action, "hotspot.batch.create")));
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain(codes[0]!);
  });

  it("kode batch berurutan dan validasi masukan", async () => {
    const p = await newProfile();
    const a = await newBatch(p.id, 1);
    const b = await newBatch(p.id, 1);
    expect(Number(b.batch.code.slice(-3))).toBe(Number(a.batch.code.slice(-3)) + 1);
    for (const bad of [{ count: 0 }, { count: 501 }, { count: 1.5 }, { prefix: "TERLALUPANJANG" }, { prefix: "a-b" }, { codeLength: 3 }, { codeLength: 13 }, { profileId: "x" }]) {
      const res = await post(admin, "/api/hotspot/batches", { profileId: p.id, count: 1, ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await post(admin, "/api/hotspot/batches", { profileId: randomUUID(), count: 1 })).status).toBe(404);
  });

  it("profil nonaktif tidak bisa dipakai membuat batch", async () => {
    const p = await newProfile({ active: false });
    expect((await post(admin, "/api/hotspot/batches", { profileId: p.id, count: 1 })).status).toBe(400);
  });

  it("kegagalan antrean dicatat di baris run (router tidak diubah)", async () => {
    const p = await newProfile();
    queue.failWith = "Valkey mati (uji)";
    const res = await post(admin, "/api/hotspot/batches", { profileId: p.id, count: 2 });
    expect(res.status).toBe(201);
    const body = await j(res);
    created.batches.push(body.batch.id);
    const [run] = await db.select().from(hotspotActionRuns).where(eq(hotspotActionRuns.id, body.run.id));
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.error).toContain("Valkey mati (uji)");
  });

  it("daftar voucher menyamarkan kode, mendukung filter, dan tidak pernah membocorkan kode terenkripsi", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 12);
    const list = await j(kasir(`/api/hotspot/vouchers?batchId=${batch.id}&limit=5`));
    expect(list.total).toBe(12);
    expect(list.items).toHaveLength(5);
    const text = JSON.stringify(list);
    expect(text).not.toContain("codeEnc");
    expect(text).not.toContain("codeHash");
    expect(list.items[0].codeMasked).toMatch(/^[A-Z0-9]{2}•+$/);
    expect(list.items[0].status).toBe("generated");

    const [third] = await db.select().from(vouchers).where(and(eq(vouchers.batchId, batch.id), eq(vouchers.seq, 3)));
    const code = box.decrypt(third!.codeEnc);
    const found = await j(kasir(`/api/hotspot/vouchers?code=${code.toLowerCase()}`));
    expect(found.items).toHaveLength(1);
    expect(found.items[0].seq).toBe(3);
    expect((await j(kasir(`/api/hotspot/vouchers?batchId=${batch.id}&status=sold`))).total).toBe(0);
    expect((await kasir("/api/hotspot/vouchers?status=ngawur")).status).toBe(400);
    expect((await kasir("/api/hotspot/vouchers?limit=9999")).status).toBe(400);

    const detail = await j(kasir(`/api/hotspot/batches/${batch.id}`));
    expect(detail.statusCounts).toEqual({ generated: 12 });
    expect(detail.runs).toHaveLength(1);
    expect((await kasir(`/api/hotspot/batches/${randomUUID()}`)).status).toBe(404);
    const batches = await j(kasir("/api/hotspot/batches"));
    expect(batches.find((b: any) => b.id === batch.id).statusCounts).toEqual({ generated: 12 });
  });
});

describe("penjualan", () => {
  it("voucher yang belum terbukti ada di router tidak bisa dijual (kecuali diizinkan di pengaturan)", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 3);
    const ids = await idsOf(batch.id);
    const res = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 1), cashAccountId }, { "idempotency-key": key() });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("belum ada di router");

    await setHotspot({ allowSaleUnsynced: true });
    const ok = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 1), cashAccountId }, { "idempotency-key": key() });
    expect(ok.status).toBe(201);
  });

  it("menjual: baris kas masuk (kategori Voucher hotspot), voucher terjual, audit; kirim ulang idempoten", async () => {
    const p = await newProfile({ price: 5000 });
    const { batch } = await newBatch(p.id, 6);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);
    const k = key();

    const res = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 3), cashAccountId, notes: "Warung Contoh" }, { "idempotency-key": k });
    expect(res.status, await res.clone().text()).toBe(201);
    const sale = await j(res);
    expect(sale).toMatchObject({ replayed: false, total: 15000, voucherCount: 3, commissionAmount: 0 });

    const rows = await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "hotspot_sale"), eq(cashTransactions.refId, sale.sale.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ accountId: cashAccountId, direction: "in", amount: 15000 });
    const sold = await db.select().from(vouchers).where(eq(vouchers.saleId, sale.sale.id));
    expect(sold).toHaveLength(3);
    expect(sold.every((v) => v.status === "sold" && v.soldAt && v.soldBy)).toBe(true);
    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, sale.sale.id), eq(auditLogs.action, "hotspot.sale")));
    expect(audit).toBeTruthy();

    // kirim ulang dengan kunci yang sama (klik ganda / jaringan putus): tidak ada baris kas kedua
    const again = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 3), cashAccountId, notes: "Warung Contoh" }, { "idempotency-key": k });
    expect(again.status).toBe(200);
    expect(await j(again)).toMatchObject({ replayed: true, total: 15000 });
    expect(await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "hotspot_sale"), eq(cashTransactions.refId, sale.sale.id)))).toHaveLength(1);

    // kunci yang sama untuk voucher lain ditolak
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(3, 4), cashAccountId }, { "idempotency-key": k })).status).toBe(409);
    // voucher yang sudah terjual tidak bisa dijual lagi dengan kunci baru
    const resell = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 1), cashAccountId }, { "idempotency-key": key() });
    expect(resell.status).toBe(409);
    expect(await resell.text()).toContain("sudah terjual");
  });

  it("permintaan kembar bersamaan menghasilkan satu penjualan", async () => {
    const p = await newProfile({ price: 2000 });
    const { batch } = await newBatch(p.id, 2);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);
    const k = key();
    const results = await Promise.all([1, 2, 3].map(() => post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId }, { "idempotency-key": k })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const rows = await db.select().from(hotspotSales).where(eq(hotspotSales.idempotencyKey, k));
    expect(rows).toHaveLength(1);
    expect(await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "hotspot_sale"), eq(cashTransactions.refId, rows[0]!.id)))).toHaveLength(1);
  });

  it("menjual lewat kode (huruf kecil/ber-strip) dan lewat rentang nomor", async () => {
    const p = await newProfile({ price: 3000 });
    const { batch } = await newBatch(p.id, 8);
    await markSynced(batch.id);
    const rows = await db.select().from(vouchers).where(eq(vouchers.batchId, batch.id)).orderBy(asc(vouchers.seq));
    const code = box.decrypt(rows[0]!.codeEnc);
    const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
    const byCode = await post(kasir, "/api/hotspot/sales", { codes: [typed], cashAccountId }, { "idempotency-key": key() });
    expect(byCode.status, await byCode.clone().text()).toBe(201);
    expect((await j(byCode)).total).toBe(3000);

    const range = await post(kasir, "/api/hotspot/sales", { batchId: batch.id, from: 2, to: 5, cashAccountId }, { "idempotency-key": key() });
    expect(range.status, await range.clone().text()).toBe(201);
    expect(await j(range)).toMatchObject({ voucherCount: 4, total: 12000 });
    const sold = await db.select({ seq: vouchers.seq }).from(vouchers).where(and(eq(vouchers.batchId, batch.id), eq(vouchers.status, "sold"))).orderBy(asc(vouchers.seq));
    expect(sold.map((s) => s.seq)).toEqual([1, 2, 3, 4, 5]);

    expect((await post(kasir, "/api/hotspot/sales", { codes: ["ZZZZZZZZ"], cashAccountId }, { "idempotency-key": key() })).status).toBe(404);
    expect((await post(kasir, "/api/hotspot/sales", { batchId: batch.id, from: 6, to: 99, cashAccountId }, { "idempotency-key": key() })).status).toBe(404);
    expect((await post(kasir, "/api/hotspot/sales", { batchId: batch.id, from: 6, to: 5, cashAccountId }, { "idempotency-key": key() })).status).toBe(400);
  });

  it("validasi: kunci idempoten wajib, pilih satu cara, akun kas harus aktif", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 2);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId })).status).toBe(400);
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId }, { "idempotency-key": "pendek" })).status).toBe(400);
    expect((await post(kasir, "/api/hotspot/sales", { cashAccountId }, { "idempotency-key": key() })).status).toBe(400);
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids, codes: ["ABCDEFGH"], cashAccountId }, { "idempotency-key": key() })).status).toBe(400);
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: [], cashAccountId }, { "idempotency-key": key() })).status).toBe(400);
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId: randomUUID() }, { "idempotency-key": key() })).status).toBe(404);
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: [randomUUID()], cashAccountId }, { "idempotency-key": key() })).status).toBe(404);
    await db.update(cashAccounts).set({ active: false }).where(eq(cashAccounts.id, cashAccountId));
    try {
      expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId }, { "idempotency-key": key() })).status).toBe(400);
    } finally {
      await db.update(cashAccounts).set({ active: true }).where(eq(cashAccounts.id, cashAccountId));
    }
    expect(await db.select().from(vouchers).where(and(eq(vouchers.batchId, batch.id), eq(vouchers.status, "sold")))).toHaveLength(0);
  });

  it("komisi reseller mengikuti pengaturan (bawaan 0) dan dibatalkan bersama penjualan", async () => {
    const p = await newProfile({ price: 10000 });
    const { batch } = await newBatch(p.id, 4);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);

    const none = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 1), cashAccountId, resellerStaffId: resellerId }, { "idempotency-key": key() });
    expect((await j(none)).commissionAmount).toBe(0);
    expect(await db.select().from(commissions).where(eq(commissions.staffId, resellerId))).toHaveLength(0);

    await setHotspot({ resellerCommissionPercent: 10 });
    const res = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(1, 3), cashAccountId, resellerStaffId: resellerId }, { "idempotency-key": key() });
    const sale = await j(res);
    expect(sale).toMatchObject({ total: 20000, commissionAmount: 2000 });
    const [c] = await db.select().from(commissions).where(eq(commissions.staffId, resellerId));
    expect(c).toMatchObject({ amount: 2000, type: "other", status: "accrued" });

    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(3), cashAccountId, resellerStaffId: randomUUID() }, { "idempotency-key": key() })).status).toBe(400);

    const voided = await post(admin, `/api/hotspot/sales/${sale.sale.id}/void`, { reason: "Salah input" });
    expect(voided.status, await voided.clone().text()).toBe(200);
    const [after] = await db.select().from(commissions).where(eq(commissions.id, c!.id));
    expect(after!.status).toBe("cancelled");
  });

  it("pembatalan penjualan: kas dikoreksi, voucher kembali siap jual; tidak bisa dua kali atau bila sudah dipakai", async () => {
    const p = await newProfile({ price: 5000 });
    const { batch } = await newBatch(p.id, 3);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);
    const sale = await j(post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId }, { "idempotency-key": key() }));

    expect((await post(kasir, `/api/hotspot/sales/${sale.sale.id}/void`, { reason: "uji" })).status).toBe(403);
    expect((await post(admin, `/api/hotspot/sales/${sale.sale.id}/void`, { reason: "x" })).status).toBe(400);

    // sudah dipakai pelanggan: tidak bisa dibatalkan
    await db.update(vouchers).set({ status: "active" }).where(eq(vouchers.id, ids[0]!));
    expect((await post(admin, `/api/hotspot/sales/${sale.sale.id}/void`, { reason: "Salah input" })).status).toBe(409);
    await db.update(vouchers).set({ status: "sold" }).where(eq(vouchers.id, ids[0]!));

    const ok = await post(admin, `/api/hotspot/sales/${sale.sale.id}/void`, { reason: "Salah input" });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const rows = await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "hotspot_sale"), eq(cashTransactions.refId, sale.sale.id)));
    expect(rows.map((r) => r.direction).sort()).toEqual(["in", "out"]);
    const back = await db.select().from(vouchers).where(eq(vouchers.batchId, batch.id));
    expect(back.every((v) => v.status === "synced" && v.saleId === null && v.soldAt === null)).toBe(true);
    expect((await post(admin, `/api/hotspot/sales/${sale.sale.id}/void`, { reason: "Salah input" })).status).toBe(409);

    // bisa dijual lagi dengan kunci baru
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId }, { "idempotency-key": key() })).status).toBe(201);
  });

  it("detail penjualan dan laporan", async () => {
    const p = await newProfile({ price: 4000, name: `Profil Laporan ${randomBytes(2).toString("hex")}` });
    const { batch } = await newBatch(p.id, 3);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);
    const sale = await j(post(kasir, "/api/hotspot/sales", { voucherIds: ids, cashAccountId }, { "idempotency-key": key() }));
    const detail = await j(kasir(`/api/hotspot/sales/${sale.sale.id}`));
    expect(detail.items).toHaveLength(3);
    expect(JSON.stringify(detail)).not.toContain("codeEnc");
    expect((await kasir(`/api/hotspot/sales/${randomUUID()}`)).status).toBe(404);

    const report = await j(kasir("/api/hotspot/sales/report"));
    expect(report.totals.revenue).toBeGreaterThanOrEqual(12000);
    expect(report.byProfile.find((x: any) => x.profile === p.name)).toMatchObject({ vouchers: 3, revenue: 12000 });
    expect(report.bySeller.length).toBeGreaterThan(0);
    expect(report.byDay.length).toBeGreaterThan(0);
    const list = await j(kasir("/api/hotspot/sales"));
    expect(list.some((s: any) => s.id === sale.sale.id)).toBe(true);
    expect((await kasir("/api/hotspot/sales/report?from=2026-12-31&to=2026-01-01")).status).toBe(400);
    expect((await kasir("/api/hotspot/sales/report?from=kemarin")).status).toBe(400);
    expect((await j(kasir("/api/hotspot/sales/report?from=2020-01-01&to=2020-01-31"))).totals).toEqual({ sales: 0, vouchers: 0, revenue: 0, commission: 0 });
  });
});

describe("tarik voucher & batalkan batch", () => {
  it("menarik voucher menandainya (tidak bisa dijual) dan mengantrekan aksi router", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 3);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);
    queue.jobs.length = 0;

    const res = await post(admin, "/api/hotspot/vouchers/retire", { voucherIds: ids.slice(0, 2) });
    expect(res.status).toBe(202);
    expect(await j(res)).toMatchObject({ requested: 2, skipped: 0 });
    expect(queue.jobs).toHaveLength(1);
    const [run] = await db.select().from(hotspotActionRuns).where(eq(hotspotActionRuns.id, queue.jobs[0]!.data.runId));
    expect(run).toMatchObject({ action: "retire", status: "queued", params: { voucherIds: ids.slice(0, 2) } });

    const blocked = await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 1), cashAccountId }, { "idempotency-key": key() });
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toContain("sedang ditarik");
    // yang tidak ditarik tetap bisa dijual
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(2), cashAccountId }, { "idempotency-key": key() })).status).toBe(201);

    // dua kali: dilewati
    expect(await j(post(admin, "/api/hotspot/vouchers/retire", { voucherIds: ids.slice(0, 2) }))).toMatchObject({ requested: 0, skipped: 2 });
    expect((await post(admin, "/api/hotspot/vouchers/retire", { voucherIds: [randomUUID()] })).status).toBe(404);
    expect((await post(admin, "/api/hotspot/vouchers/retire", { voucherIds: [] })).status).toBe(400);
  });

  it("membatalkan batch: hanya yang belum terjual ditarik; yang terjual tetap berlaku", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 4);
    await markSynced(batch.id);
    const ids = await idsOf(batch.id);
    await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(0, 1), cashAccountId }, { "idempotency-key": key() });
    queue.jobs.length = 0;

    const res = await post(admin, `/api/hotspot/batches/${batch.id}/cancel`, {});
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ retiring: 3, batch: { status: "cancelled" } });
    expect(queue.jobs).toHaveLength(1);
    const rows = await db.select().from(vouchers).where(eq(vouchers.batchId, batch.id)).orderBy(asc(vouchers.seq));
    expect(rows.map((r) => !!r.retireRequestedAt)).toEqual([false, true, true, true]);
    expect(rows[0]!.status).toBe("sold");
    expect((await post(admin, `/api/hotspot/batches/${batch.id}/cancel`, {})).status).toBe(409);
    expect((await post(kasir, "/api/hotspot/sales", { voucherIds: ids.slice(1, 2), cashAccountId }, { "idempotency-key": key() })).status).toBe(409);
  });

  it("kirim ulang batch membuat run sync baru", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 2);
    queue.jobs.length = 0;
    const res = await post(noc, `/api/hotspot/batches/${batch.id}/sync`, {});
    expect(res.status).toBe(202);
    expect((await j(res)).runs.map((r: any) => r.action)).toEqual(["sync"]);
    expect(queue.jobs).toHaveLength(1);
    expect((await post(kasir, `/api/hotspot/batches/${batch.id}/sync`, {})).status).toBe(403);
    expect((await post(noc, `/api/hotspot/batches/${randomUUID()}/sync`, {})).status).toBe(404);
  });

  it("minta baca pemakaian router", async () => {
    queue.jobs.length = 0;
    const res = await post(noc, "/api/hotspot/usage/refresh", { routerId });
    expect(res.status).toBe(202);
    const run = await j(res);
    expect(run).toMatchObject({ action: "usage", status: "queued" });
    expect(queue.jobs[0]!.data).toEqual({ runId: run.id });
    expect((await post(noc, "/api/hotspot/usage/refresh", { routerId: randomUUID() })).status).toBe(404);
    const runs = await j(noc("/api/hotspot/runs"));
    expect(runs.some((r: any) => r.id === run.id)).toBe(true);
  });
});

describe("cetak & CSV", () => {
  it("kartu berisi SSID dari pengaturan (nomor tidak ditulis di kode), harga, durasi, dan tautan login", async () => {
    await db.update(settings).set({ value: { name: "OMVI NET Contoh", bankInfo: "", phone: "", adminWhatsapp: "6281200000001" } }).where(eq(settings.key, "company"));
    await setHotspot({ loginUrl: "http://wifi.contoh.test/login", dnsName: "wifi.contoh.test", cardNote: "Terima kasih" });
    const p = await newProfile({ price: 5000, uptimeLimit: "3h", quotaBytes: 1024 * 1024 * 1024, name: "Voucher 3 Jam" });
    const { batch } = await newBatch(p.id, 4);
    const res = await kasir(`/api/hotspot/print?batchId=${batch.id}`);
    expect(res.status).toBe(200);
    const sheet = await j(res);
    expect(sheet).toMatchObject({ company: "OMVI NET Contoh", ssid: "OMVI-6281200000001", dnsName: "wifi.contoh.test", note: "Terima kasih", hasQr: true, ssidWarnings: [] });
    expect(sheet.cards).toHaveLength(4);
    const card = sheet.cards[0];
    expect(card).toMatchObject({ seq: 1, price: 5000, duration: "3 jam", quota: "1 GB", batchCode: batch.code, profileName: "Voucher 3 Jam" });
    expect(card.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(card.codeGrouped).toBe(`${card.code.slice(0, 4)}-${card.code.slice(4)}`);
    expect(card.loginLink).toBe(`http://wifi.contoh.test/login?username=${card.code}&password=${card.code}`);

    // sebagian: rentang & daftar ID
    expect((await j(kasir(`/api/hotspot/print?batchId=${batch.id}&from=2&to=3`))).cards.map((c: any) => c.seq)).toEqual([2, 3]);
    const ids = await idsOf(batch.id);
    expect((await j(kasir(`/api/hotspot/print?ids=${ids[3]}`))).cards.map((c: any) => c.seq)).toEqual([4]);

    // audit tanpa kode
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "hotspot.voucher.print"));
    expect(audits.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(audits)).not.toContain(card.code);
  });

  it("tanpa URL login tidak ada QR; tanpa nomor admin SSID cadangan + peringatan; masukan tidak valid ditolak", async () => {
    await db.update(settings).set({ value: { name: "OMVI NET Contoh", bankInfo: "", phone: "", adminWhatsapp: "" } }).where(eq(settings.key, "company"));
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 1);
    const sheet = await j(kasir(`/api/hotspot/print?batchId=${batch.id}`));
    expect(sheet.hasQr).toBe(false);
    expect(sheet.cards[0].loginLink).toBeNull();
    expect(sheet.ssid).toBe("OMVI");
    expect(sheet.ssidWarnings.length).toBeGreaterThan(0);

    expect((await kasir("/api/hotspot/print")).status).toBe(400);
    expect((await kasir("/api/hotspot/print?ids=bukan-uuid")).status).toBe(400);
    expect((await kasir(`/api/hotspot/print?batchId=${randomUUID()}`)).status).toBe(404);
  });

  it("voucher yang sudah dinonaktifkan tidak ikut dicetak", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 3);
    await db.update(vouchers).set({ status: "disabled" }).where(and(eq(vouchers.batchId, batch.id), eq(vouchers.seq, 2)));
    const sheet = await j(kasir(`/api/hotspot/print?batchId=${batch.id}`));
    expect(sheet.cards.map((c: any) => c.seq)).toEqual([1, 3]);
  });

  it("CSV: berisi kode, tidak di-cache, dan dibatasi hak akses", async () => {
    const p = await newProfile({ price: 5000 });
    const { batch } = await newBatch(p.id, 3);
    const res = await kasir(`/api/hotspot/export.csv?batchId=${batch.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain(`voucher-${batch.code}.csv`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    const lines = text.replace("﻿", "").trim().split("\r\n");
    expect(lines[0]).toBe("No,Kode,Batch,Profil,Harga,Status");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toMatch(/^1,[A-Z2-9]{8},HV-\d{4}-\d{3},.+,5000,/);
    expect((await teknisi(`/api/hotspot/export.csv?batchId=${batch.id}`)).status).toBe(403);
    expect((await kasir(`/api/hotspot/export.csv?batchId=${randomUUID()}`)).status).toBe(404);
    expect((await kasir("/api/hotspot/export.csv")).status).toBe(400);
  });
});

describe("pengaturan hotspot", () => {
  it("hanya owner/super admin yang mengubah; nilai divalidasi", async () => {
    const good = { routerId: null, server: "hotspot-vlan999", loginUrl: "http://wifi.contoh.test/login", dnsName: "wifi.contoh.test", cardNote: "", allowSaleUnsynced: false, resellerCommissionPercent: 5, usageIntervalMinutes: 15 };
    expect((await admin("/api/settings/hotspot", { method: "PUT", body: good })).status).toBe(403);
    expect((await owner("/api/settings/hotspot", { method: "PUT", body: good })).status).toBe(200);
    expect((await j(owner("/api/settings"))).hotspot.resellerCommissionPercent).toBe(5);
    for (const bad of [{ loginUrl: "javascript:alert(1)" }, { loginUrl: "ftp://x" }, { dnsName: "a b" }, { server: "a;b" }, { resellerCommissionPercent: 90 }, { usageIntervalMinutes: -1 }, { routerId: "x" }]) {
      const res = await owner("/api/settings/hotspot", { method: "PUT", body: { ...good, ...bad } });
      expect(res.status, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
    }
  });

  it("opsi form: akun kas, router, dan reseller aktif tanpa rahasia", async () => {
    const opt = await j(kasir("/api/hotspot/options"));
    expect(opt.cashAccounts.length).toBeGreaterThan(0);
    expect(opt.routers.some((r: any) => r.id === routerId)).toBe(true);
    expect(JSON.stringify(opt)).not.toMatch(/password/i);
  });
});

describe("rotasi kunci enkripsi", () => {
  it("hash kode voucher dihitung ulang dengan kunci baru, lalu dipulihkan", async () => {
    const p = await newProfile();
    const { batch } = await newBatch(p.id, 2);
    const newKey = randomBytes(32).toString("base64");
    const newBox = createSecretBox(newKey);
    const before = await db.select().from(vouchers).where(eq(vouchers.batchId, batch.id));
    const codes = before.map((v) => box.decrypt(v.codeEnc));

    await rotateEncryptionKey(db, { oldKey: env.OMVI_ENCRYPTION_KEY, newKey }, { apply: true });
    try {
      const mid = await db.select().from(vouchers).where(eq(vouchers.batchId, batch.id));
      for (const v of mid) {
        const code = newBox.decrypt(v.codeEnc);
        expect(codes).toContain(code);
        expect(v.codeHash).toBe(voucherCodeHash(newKey, code));
      }
    } finally {
      await rotateEncryptionKey(db, { oldKey: newKey, newKey: env.OMVI_ENCRYPTION_KEY }, { apply: true });
      await db.delete(auditLogs).where(eq(auditLogs.action, "rotate_encryption_key"));
    }
    const after = await db.select().from(vouchers).where(eq(vouchers.batchId, batch.id));
    for (const v of after) expect(v.codeHash).toBe(voucherCodeHash(env.OMVI_ENCRYPTION_KEY, box.decrypt(v.codeEnc)));
  });
});
