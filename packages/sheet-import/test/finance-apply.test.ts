/**
 * Uji integrasi migrasi pembayaran, buku kas & stok ke PostgreSQL asli. Semuanya berjalan di transaksi
 * yang di-rollback (topologi -> pelanggan -> pembayaran -> buku kas -> stok), jadi database tidak berubah.
 * Dilewati bila database tidak bisa dihubungi.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, count, createDb, createSecretBox, eq, inArray, like, seedDatabase, sql, type Db, type DbOrTx } from "@omvi/db";
import {
  auditLogs,
  cashAccounts,
  cashTransactions,
  customers,
  items,
  onuDevices,
  ontModels,
  payments,
  purchaseRequestLines,
  purchaseRequests,
  stockMovements,
} from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { applyCash, applyCashTx } from "../src/cash/apply";
import { extractCash } from "../src/cash/extract";
import { applyCustomersTx } from "../src/customers/apply";
import { extractCustomers } from "../src/customers/extract";
import { MIGRATION_ACTOR } from "../src/db-helpers";
import { Issues } from "../src/issues";
import { applyPayments, applyPaymentsTx } from "../src/payments/apply";
import { extractPayments } from "../src/payments/extract";
import { applyStock, applyStockTx, RAB_CODE } from "../src/stock/apply";
import { extractStock } from "../src/stock/extract";
import { applyTopologyTx } from "../src/topology/apply";
import { extractTopology } from "../src/topology/extract";
import { customerWorkbooks, TODAY, type CustomerFixtureOptions } from "../src/testing/customer-fixtures";
import { cashWorkbook, FINANCE_TODAY, ONT_PASS, ONT_USER, paymentWorkbook, stockWorkbook, type CashFixtureOptions, type PaymentFixtureOptions, type StockFixtureOptions } from "../src/testing/finance-fixtures";
import { TEST_REFERENCE } from "../src/testing/fixtures";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const conn = process.env.DATABASE_URL ? createDb({ max: 2, applicationName: "omvi-migrate-test" }) : null;
const reachable = conn
  ? await conn.pool.query("select 1").then(
      () => true,
      () => false,
    )
  : false;
afterAll(() => conn?.pool.end());

class Rollback extends Error {}

async function inRollback(fn: (tx: DbOrTx) => Promise<void>) {
  try {
    await conn!.db.transaction(async (tx) => {
      // Data referensi (paket, model ONT, akun & kategori kas) diisi di transaksi yang sama
      await seedDatabase(tx as unknown as Db);
      await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e; // kegagalan assertion di dalam tampil apa adanya
    return;
  }
  throw new Error("transaksi uji tidak di-rollback");
}

const box = createSecretBox(randomBytes(32).toString("base64"));
const encryptSecret = (plain: string) => box.encrypt(plain);

interface Scenario {
  customers?: CustomerFixtureOptions;
  payments?: PaymentFixtureOptions;
  cash?: CashFixtureOptions;
  stock?: StockFixtureOptions;
}

/** Topologi + pelanggan di database (dari workbook sintetis), lalu rencana pembayaran, kas & stok. */
async function prepare(tx: DbOrTx, s: Scenario = {}) {
  const fx = customerWorkbooks({ active: { "123131": { B: "Dewi Lestari Contoh" } }, ...s.customers });
  const topoIssues = new Issues();
  const topology = extractTopology(fx.das, fx.dbAll, topoIssues, { reference: TEST_REFERENCE });
  expect(topoIssues.hasErrors).toBe(false);
  await applyTopologyTx(tx, topology, { oltName: "OLT Uji Migrasi Keuangan", dryRun: false });
  const stockBook = stockWorkbook(s.stock);
  const customerIssues = new Issues();
  const customerPlan = extractCustomers({ ...fx, stock: stockBook }, customerIssues, { today: TODAY, reference: TEST_REFERENCE });
  expect(customerIssues.hasErrors).toBe(false);
  const applied = await applyCustomersTx(tx, customerPlan, customerIssues, { dryRun: false });
  expect(applied.blocked).toBe(false);

  const paymentIssues = new Issues();
  const paymentPlan = extractPayments(paymentWorkbook(s.payments), paymentIssues, { today: FINANCE_TODAY });
  const cashIssues = new Issues();
  const cashPlan = extractCash(cashWorkbook(s.cash), cashIssues, { today: FINANCE_TODAY });
  const stockIssues = new Issues();
  const stockPlan = extractStock(stockBook, stockIssues);
  return { paymentIssues, paymentPlan, cashIssues, cashPlan, stockIssues, stockPlan };
}

async function customerId(tx: DbOrTx, code: string) {
  const [row] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.code, code));
  return row!.id;
}

describe.skipIf(!reachable)("migrasi pembayaran ke database", () => {
  it("tanpa pelanggan di database: error, tidak ada yang disimpan walau --apply", async () => {
    await inRollback(async (tx) => {
      const issues = new Issues();
      const plan = extractPayments(paymentWorkbook(), issues, { today: FINANCE_TODAY });
      const result = await applyPayments(tx, plan, issues, { dryRun: false });
      expect(result.blocked).toBe(true);
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", message: expect.stringMatching(/Jalankan migrasi topologi & pelanggan/) }));
      const [left] = await tx.select({ n: count() }).from(payments).where(like(payments.code, "MIG-%"));
      expect(left!.n).toBe(0);
    });
  });

  it("dry-run di-rollback; apply menulis source migration; idempoten; --update memperbarui", async () => {
    await inRollback(async (tx) => {
      const p = await prepare(tx);
      const dry = await applyPayments(tx, p.paymentPlan, p.paymentIssues, { dryRun: true });
      expect(dry).toMatchObject({ dryRun: true, blocked: false });
      expect(dry.payments.created).toHaveLength(3);
      const [none] = await tx.select({ n: count() }).from(payments).where(like(payments.code, "MIG-%"));
      expect(none!.n).toBe(0);

      const first = await applyPaymentsTx(tx, p.paymentPlan, p.paymentIssues, { dryRun: false });
      expect(first).toMatchObject({ blocked: false, writtenTotal: 520000, accountsCreated: ["Rekening BRI"] });
      expect(first.payments.created).toEqual(["MIG-123111-20260610", "MIG-123112-20260515", "MIG-123131-20260601"]);
      expect(first.missingCustomers).toEqual(["MIG-999991-20260301"]); // pelanggan tidak ada di database
      expect(p.paymentIssues.list).toContainEqual(expect.objectContaining({ severity: "warning", ref: "999991", message: expect.stringMatching(/tidak ada di database/) }));

      const rows = await tx.select().from(payments).where(like(payments.code, "MIG-%"));
      expect(rows).toHaveLength(3);
      expect(rows.every((r) => r.source === "migration")).toBe(true);
      const bri = rows.find((r) => r.code === "MIG-123112-20260515")!;
      const [briAccount] = await tx.select().from(cashAccounts).where(eq(cashAccounts.id, bri.cashAccountId!));
      expect(briAccount).toMatchObject({ name: "Rekening BRI", type: "bank" });
      expect(bri).toMatchObject({ method: "transfer", amount: 250000, periodStart: "2026-05-15", periodEnd: "2026-06-14", proofDate: "2026-05-15", cashierLabel: "Kasir Contoh", periods: 1 });
      expect(bri.paidAt.toISOString()).toBe("2026-05-15T03:30:00.000Z"); // 10:30 WIB
      expect(bri.subscriptionId).not.toBeNull(); // layanan: username PPPoE = ID pelanggan
      expect(bri.customerId).toBe(await customerId(tx, "123112"));
      const cash = rows.find((r) => r.code === "MIG-123111-20260610")!;
      expect(cash).toMatchObject({ method: "cash", amount: 150000 });
      const [cashAcc] = await tx.select().from(cashAccounts).where(eq(cashAccounts.id, cash.cashAccountId!));
      expect(cashAcc!.name).toBe("Kas Tunai");

      // Audit di transaksi yang sama, dengan actorLabel migrasi
      const [audited] = await tx
        .select({ n: count() })
        .from(auditLogs)
        .where(and(eq(auditLogs.actorLabel, MIGRATION_ACTOR), eq(auditLogs.action, "payment.create")));
      expect(audited!.n).toBe(3);

      // Jalankan ulang: tidak ada duplikat
      const second = await applyPaymentsTx(tx, p.paymentPlan, p.paymentIssues, { dryRun: false });
      expect(second.payments).toEqual({ created: [], updated: [], skipped: ["MIG-123111-20260610", "MIG-123112-20260515", "MIG-123131-20260601"] });
      expect(second.accountsCreated).toEqual([]);
      const [again] = await tx.select({ n: count() }).from(payments).where(like(payments.code, "MIG-%"));
      expect(again!.n).toBe(3);

      // --update menimpa nilai dari sheet
      await tx.update(payments).set({ amount: 1 }).where(eq(payments.code, "MIG-123111-20260610"));
      const warningsBefore = p.paymentIssues.list.length;
      const kept = await applyPaymentsTx(tx, p.paymentPlan, p.paymentIssues, { dryRun: false });
      expect(kept.payments.updated).toEqual([]);
      // Kode sama tetapi nominal beda: dilewati dengan peringatan, bukan diam-diam
      const added = p.paymentIssues.list.slice(warningsBefore).filter((i) => /isinya berbeda/.test(i.message));
      expect(added).toHaveLength(1);
      expect(added[0]).toMatchObject({ severity: "warning", ref: "123111", message: expect.stringMatching(/isinya berbeda.*nominal 1 \(database\) vs 150000 \(sheet\).*--update/) });
      const updated = await applyPaymentsTx(tx, p.paymentPlan, p.paymentIssues, { dryRun: false, update: true });
      expect(updated.payments.updated).toHaveLength(3);
      const [fixed] = await tx.select({ amount: payments.amount }).from(payments).where(eq(payments.code, "MIG-123111-20260610"));
      expect(fixed!.amount).toBe(150000);
    });
  });
});

describe.skipIf(!reachable)("migrasi buku kas ke database", () => {
  it("menulis akun, kategori & transaksi; baris pembayaran tertaut ke pembayaran; total cocok persis", async () => {
    await inRollback(async (tx) => {
      const p = await prepare(tx);
      const pay = await applyPaymentsTx(tx, p.paymentPlan, p.paymentIssues, { dryRun: false });
      expect(pay.blocked).toBe(false);
      const result = await applyCashTx(tx, p.cashPlan, p.cashIssues, { dryRun: false });
      expect(result.blocked).toBe(false);
      expect(result.transactions.created).toHaveLength(11);
      expect(result.accounts).toEqual([
        expect.objectContaining({ account: "Kas Tunai", rows: 8, sheetIn: 495000, sheetOut: 150000, dbIn: 495000, dbOut: 150000, ok: true }),
        expect.objectContaining({ account: "Rekening BRI", rows: 3, sheetIn: 350000, sheetOut: 25000, dbIn: 350000, dbOut: 25000, ok: true }),
      ]);

      const byAt = new Map(result.rows.map((r) => [r.at, r]));
      // Terhubung lewat ID di keterangan + tanggal & nominal sama
      expect(byAt.get("CASH!B6")).toMatchObject({ customerCode: "123111", customerMatch: "code", paymentCode: "MIG-123111-20260610", paymentOffset: 0, needsReview: false });
      // Nama hanya sebagian -> lemah, dipastikan oleh pembayaran yang cocok (selisih tanggal 2 hari)
      expect(byAt.get("CASH!B7")).toMatchObject({ customerCode: "123131", customerMatch: "payment", paymentCode: "MIG-123131-20260601", paymentOffset: -2, needsReview: false });
      expect(byAt.get("TRANSFER!B6")).toMatchObject({ customerCode: "123112", paymentCode: "MIG-123112-20260515", paymentOffset: 0, needsReview: false });
      // Pelanggan tidak ditemukan -> perlu ditinjau
      expect(byAt.get("CASH!B8")).toMatchObject({ customerCode: null, paymentCode: null, needsReview: true });
      expect(byAt.get("CASH!B8")!.reasons.join(";")).toMatch(/pelanggan tidak ditemukan/);
      // Tanggal 2028 + tanpa pasangan di LOG Payment
      expect(byAt.get("CASH!B9")).toMatchObject({ customerCode: "123112", paymentCode: null, needsReview: true });
      expect(byAt.get("CASH!B9")!.reasons.join(";")).toMatch(/masa depan/);
      expect(byAt.get("CASH!B9")!.reasons.join(";")).toMatch(/tidak ada pasangan di LOG Payment/);
      expect(byAt.get("CASH!B10")).toMatchObject({ customerCode: "123121", needsReview: true });
      expect(result.linkedPayments).toBe(3);
      expect(result.needsReview).toBe(result.rows.filter((r) => r.needsReview).length);
      expect(result.needsReview).toBeGreaterThanOrEqual(3);

      const all = await tx.select().from(cashTransactions);
      const linked = all.filter((t) => t.refType === "payment");
      expect(linked).toHaveLength(3);
      expect(new Set(linked.map((t) => t.refId)).size).toBe(3); // satu pembayaran = satu baris kas, tidak terhitung dua kali
      const row = (amount: number, description: string) => all.find((t) => t.amount === amount && t.description === description)!;
      expect(row(150000, "Payment 123111")).toMatchObject({ direction: "in", txDate: "2026-06-10", needsReview: false });
      expect(row(30000, "Fee PSB Teknisi Contoh")).toMatchObject({ direction: "out", needsReview: false });
      // Transfer antar akun: pasangan berbagi transferGroupId
      const outLeg = row(100000, "Setor ke rekening BRI");
      const inLeg = row(100000, "Setoran dari kas");
      expect(outLeg.transferGroupId).not.toBeNull();
      expect(outLeg.transferGroupId).toBe(inLeg.transferGroupId);
      expect(outLeg.accountId).not.toBe(inLeg.accountId);
      // Nominal teks diimpor dan ditandai
      expect(row(75000, "Payment 123121").needsReview).toBe(true);

      const [audited] = await tx.select({ n: count() }).from(auditLogs).where(and(eq(auditLogs.actorLabel, MIGRATION_ACTOR), eq(auditLogs.action, "cash_transaction.create")));
      expect(audited!.n).toBe(11);
    });
  });

  it("idempoten: dijalankan ulang tidak menambah transaksi; dry-run di-rollback", async () => {
    await inRollback(async (tx) => {
      const p = await prepare(tx);
      await applyPaymentsTx(tx, p.paymentPlan, p.paymentIssues, { dryRun: false });
      const dry = await applyCash(tx, p.cashPlan, p.cashIssues, { dryRun: true });
      expect(dry).toMatchObject({ dryRun: true, blocked: false });
      const [none] = await tx.select({ n: count() }).from(cashTransactions);
      expect(none!.n).toBe(0);

      const first = await applyCashTx(tx, p.cashPlan, p.cashIssues, { dryRun: false });
      const second = await applyCashTx(tx, p.cashPlan, p.cashIssues, { dryRun: false });
      expect(second.transactions.created).toEqual([]);
      expect(second.transactions.skipped).toHaveLength(11);
      expect(second.linkedPayments).toBe(first.linkedPayments);
      expect(second.needsReview).toBe(first.needsReview);
      const [total] = await tx.select({ n: count() }).from(cashTransactions);
      expect(total!.n).toBe(11);
      // Saldo akun (view) = masuk - keluar
      expect(second.accounts.map((a) => [a.account, a.balance])).toEqual([["Kas Tunai", 345000], ["Rekening BRI", 325000]]);
      // --update menulis ulang baris yang sama, tetap 11 transaksi
      const updated = await applyCashTx(tx, p.cashPlan, p.cashIssues, { dryRun: false, update: true });
      expect(updated.transactions.updated).toHaveLength(11);
      const [still] = await tx.select({ n: count() }).from(cashTransactions);
      expect(still!.n).toBe(11);
    });
  });

  it("dua baris kembar (tanggal, nominal & keterangan sama) sama-sama diimpor, tetap idempoten", async () => {
    await inRollback(async (tx) => {
      const p = await prepare(tx, {
        cash: { cashIn: [[10000, "1/Juni/2026", "Payment 123121"], [10000, "1/Juni/2026", "Payment 123121"]], cashOut: [], transferIn: [], transferOut: [] },
      });
      const first = await applyCashTx(tx, p.cashPlan, p.cashIssues, { dryRun: false });
      expect(first.transactions.created).toHaveLength(2);
      const second = await applyCashTx(tx, p.cashPlan, p.cashIssues, { dryRun: false });
      expect(second.transactions.skipped).toHaveLength(2);
      const [n] = await tx.select({ n: count() }).from(cashTransactions);
      expect(n!.n).toBe(2);
    });
  });

  it("error di sumber (total sheet tidak cocok) -> hasil dibatalkan di tahap ekstraksi, tidak ada yang ditulis", async () => {
    const issues = new Issues();
    extractCash(cashWorkbook({ totals: { CASH: 1 } }), issues, { today: FINANCE_TODAY });
    expect(issues.hasErrors).toBe(true);
  });
});

describe.skipIf(!reachable)("migrasi stok ke database", () => {
  it("model & counter, ONT digabung dengan ONU hasil migrasi pelanggan, kredensial terenkripsi, barang, saldo, barang keluar, RAB", async () => {
    await inRollback(async (tx) => {
      const p = await prepare(tx);
      const [before] = await tx.select({ n: count() }).from(onuDevices);
      const result = await applyStockTx(tx, p.stockPlan, p.stockIssues, { dryRun: false, encryptSecret });
      expect(result.blocked).toBe(false);

      // Counter hanya naik
      expect(result.counters).toEqual([
        expect.objectContaining({ model: "ZTE F670L - 5G", to: 3 }),
        expect.objectContaining({ model: "ZTE F609 - V3", to: 1 }),
      ]);
      expect(result.counters.every((c) => c.from < c.to)).toBe(true);
      const models = await tx.select({ name: ontModels.name, lastNumber: ontModels.lastNumber }).from(ontModels);
      expect(models.find((m) => m.name === "ZTE F670L - 5G")!.lastNumber).toBe(3);

      // ONT: tidak ada SN ganda; SN yang sudah dibuat migrasi pelanggan digabung, bukan diduplikasi
      const devices = await tx.select().from(onuDevices);
      const sns = devices.map((d) => d.gponSn);
      expect(new Set(sns).size).toBe(sns.length);
      expect(result.onts.created.sort()).toEqual(["SN-CAMPURAN", "ZTEG00000009", "ZTEG00000011", "ZTEG00000012", "ZTEGD1DA11A0"]);
      expect(devices.length - before!.n).toBe(5);
      expect(result.merged).toContain("ZTEG00000003"); // dibuat migrasi pelanggan dengan kode sementara
      const byAsset = new Map(devices.map((d) => [d.assetCode, d]));
      expect(byAsset.get("F670L-001")).toMatchObject({ gponSn: "ZTEG00000001", status: "installed" }); // terpasang di pelanggan
      expect(byAsset.get("F670L-002")).toMatchObject({ gponSn: "ZTEG00000009", status: "stock", qcLabel: "QC Baru" });
      expect(byAsset.get("F670L-003")).toMatchObject({ gponSn: "ZTEGD1DA11A0", status: "stock" });
      expect(byAsset.get("F609V3-001")).toMatchObject({ gponSn: "SN-CAMPURAN", status: "faulty" });
      expect(byAsset.get("MIG-ZTEG00000011")).toMatchObject({ status: "stock" });
      expect(byAsset.get("MIG-ZTEG00000012")).toBeDefined(); // kode aset ganda di sheet -> kode sementara
      expect(result.temporaryAssetCodes).toBe(2);

      // Kredensial superadmin: terenkripsi, bisa dibuka dengan kunci, tidak di audit log
      const withCreds = devices.filter((d) => d.superadminPassEnc !== null);
      expect(withCreds.map((d) => d.gponSn).sort()).toEqual(["ZTEG00000001", "ZTEG00000003", "ZTEG00000009", "ZTEGD1DA11A0"]);
      for (const d of withCreds) {
        expect(d.superadminPassEnc).not.toContain(ONT_PASS);
        expect(box.decrypt(d.superadminPassEnc!)).toBe(ONT_PASS);
        expect(box.decrypt(d.superadminUserEnc!)).toBe(ONT_USER);
      }
      expect(result.credentialsStored).toBeGreaterThanOrEqual(2);
      const logs = await tx.select({ after: auditLogs.after, before: auditLogs.before }).from(auditLogs);
      const dump = JSON.stringify(logs);
      expect(dump).not.toContain(ONT_PASS);
      expect(dump).not.toContain(ONT_USER);

      // Barang & saldo awal (stock_movements refType migration)
      expect(result.items.created).toHaveLength(5);
      expect(result.openings.created.sort()).toEqual(["Kabel Dropcore (Contoh)", "Splitter 1:8 (Contoh)"]);
      const kabel = (await tx.select().from(items).where(eq(items.name, "Kabel Dropcore")))[0]!;
      expect(kabel).toMatchObject({ brand: "Contoh", sku: "KBL-001", unit: "Meter", category: "Kabel" });
      const movements = await tx.select().from(stockMovements).where(eq(stockMovements.itemId, kabel.id));
      expect(movements.map((m) => [m.type, m.qty, m.refType])).toEqual(expect.arrayContaining([["in", 100, "migration"], ["out", 20, "migration"]]));
      const out = movements.find((m) => m.type === "out")!;
      expect(out.customerId).toBe(await customerId(tx, "123111"));
      expect(result.issueCustomerCode).toBe("123111");
      const [balance] = await tx.execute<{ qty: number }>(sql`select qty from stock_balances where item_id = ${kabel.id}`).then((r) => r.rows);
      expect(Number(balance!.qty)).toBe(80);
      // Barang keluar yang tidak ada di Stock Barang tidak dicatat, tetapi dilaporkan
      expect(result.issueMovements).toMatchObject({ created: ["Log Barang Keluar!D8"], skipped: ["Log Barang Keluar!D9"] });
      expect(p.stockIssues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "Log Barang Keluar!D9" }));
      expect(result.negativeBalances).toEqual([]);

      // RAB -> purchase request draft + baris
      expect(result.purchaseRequest).toEqual({ code: RAB_CODE, status: "created", lines: 2 });
      const [pr] = await tx.select().from(purchaseRequests).where(eq(purchaseRequests.code, RAB_CODE));
      expect(pr).toMatchObject({ status: "draft" });
      const lines = await tx.select().from(purchaseRequestLines).where(eq(purchaseRequestLines.purchaseRequestId, pr!.id));
      expect(lines.map((l) => [l.itemName, l.qty, l.unitPrice]).sort()).toEqual([["Kabel Dropcore", 2, 500000], ["Splitter 1:8", 10, 25000]]);
      expect(lines.find((l) => l.itemName === "Kabel Dropcore")!.itemId).toBe(kabel.id);
    });
  });

  it("idempoten; tanpa kunci enkripsi kredensial tidak disimpan; dry-run di-rollback", async () => {
    await inRollback(async (tx) => {
      const p = await prepare(tx);
      const dry = await applyStock(tx, p.stockPlan, p.stockIssues, { dryRun: true, encryptSecret });
      expect(dry).toMatchObject({ dryRun: true, blocked: false });
      const [none] = await tx.select({ n: count() }).from(items);
      expect(none!.n).toBe(0);

      const first = await applyStockTx(tx, p.stockPlan, p.stockIssues, { dryRun: false, encryptSecret: null });
      expect(first.credentialsStored).toBe(0);
      expect(first.credentialsSkipped).toBeGreaterThan(0);
      expect((await tx.select({ id: onuDevices.id }).from(onuDevices).where(inArray(onuDevices.gponSn, ["ZTEG00000009", "ZTEGD1DA11A0"]))).length).toBe(2);
      const noCreds = await tx.select({ p: onuDevices.superadminPassEnc }).from(onuDevices).where(eq(onuDevices.gponSn, "ZTEGD1DA11A0"));
      expect(noCreds[0]!.p).toBeNull();

      const second = await applyStockTx(tx, p.stockPlan, p.stockIssues, { dryRun: false, encryptSecret });
      expect(second.onts.created).toEqual([]); // SN sama tidak dibuat lagi
      expect(second.credentialsStored).toBeGreaterThan(0); // kredensial yang kosong dilengkapi
      expect(second.items).toMatchObject({ created: [], updated: [] });
      expect(second.openings.created).toEqual([]);
      expect(second.issueMovements.created).toEqual([]);
      expect(second.purchaseRequest).toMatchObject({ status: "skipped" });
      expect(second.counters).toEqual([]);

      const third = await applyStockTx(tx, p.stockPlan, p.stockIssues, { dryRun: false, encryptSecret });
      expect(third.onts).toMatchObject({ created: [], updated: [] });
      expect(third.credentialsStored).toBe(0);
      const [movs] = await tx.select({ n: count() }).from(stockMovements).where(eq(stockMovements.refType, "migration"));
      expect(movs!.n).toBe(3); // 2 saldo awal + 1 barang keluar
      const [prs] = await tx.select({ n: count() }).from(purchaseRequests).where(eq(purchaseRequests.code, RAB_CODE));
      expect(prs!.n).toBe(1);

      // Isi sel yang sama berubah (jumlah, lalu barang): tidak dicatat ganda, tetapi diberi peringatan
      const line = p.stockPlan.issue!.lines[0]!;
      line.qty = 25;
      const changedQty = await applyStockTx(tx, p.stockPlan, p.stockIssues, { dryRun: false, encryptSecret });
      expect(changedQty.issueMovements.created).toEqual([]);
      expect(p.stockIssues.list).toContainEqual(
        expect.objectContaining({ severity: "warning", at: line.where, message: expect.stringMatching(/isi berbeda.*jumlah 20 di database vs 25 di sheet/) }),
      );
      line.itemName = "Splitter 1:8";
      const warningsBefore = p.stockIssues.list.length;
      const changedItem = await applyStockTx(tx, p.stockPlan, p.stockIssues, { dryRun: false, encryptSecret });
      expect(changedItem.issueMovements.created).toEqual([]);
      expect(p.stockIssues.list.slice(warningsBefore)).toContainEqual(expect.objectContaining({ severity: "warning", at: line.where, message: expect.stringMatching(/barang juga berbeda/) }));
      const [after] = await tx.select({ n: count() }).from(stockMovements).where(eq(stockMovements.refType, "migration"));
      expect(after!.n).toBe(3);
    });
  });

  it("ONT terpasang di layanan aktif tidak diturunkan jadi stok walau MASTER bilang Stock", async () => {
    await inRollback(async (tx) => {
      // 123111 memakai ZTEG00000001; di MASTER dijadikan "Stock"
      const stock = stockWorkbook();
      stock.sheets.get("MASTER DB ONT")![2]![7] = "Stock"; // H3
      const p = await prepare(tx);
      const issues = new Issues();
      const plan = extractStock(stock, issues);
      const result = await applyStockTx(tx, plan, issues, { dryRun: false, encryptSecret });
      expect(result.blocked).toBe(false);
      const [d] = await tx.select({ status: onuDevices.status }).from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000001"));
      expect(d!.status).toBe("installed");
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "MASTER DB ONT!E3", message: expect.stringMatching(/terpasang di layanan pelanggan 123111/) }));
      expect(p.stockPlan.onts.length).toBeGreaterThan(0);
    });
  });
});
