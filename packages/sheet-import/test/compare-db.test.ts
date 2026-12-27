/**
 * Uji integrasi perintah "compare" terhadap PostgreSQL asli: topologi -> pelanggan -> pembayaran -> kas -> stok
 * diterapkan dari workbook sintetis di transaksi yang di-rollback, lalu export yang sama dibandingkan dengan ERP
 * (harus tanpa selisih) dan selisih sengaja dibuat di sisi ERP. Juga memastikan pembacaan benar-benar read-only.
 * Dilewati bila database tidak bisa dihubungi. Semua data fiktif.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb, eq, like, seedDatabase, sql, type Db, type DbOrTx } from "@omvi/db";
import { auditLogs, cashAccounts, cashTransactions, customers, onuDevices, payments, subscriptions } from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { applyCashTx } from "../src/cash/apply";
import { extractCash } from "../src/cash/extract";
import { readOnly } from "../src/compare/erp";
import { compareAll, countDiffs, type ComparisonResult } from "../src/compare/run";
import { markdownReport } from "../src/compare/report";
import { applyCustomersTx } from "../src/customers/apply";
import { extractCustomers } from "../src/customers/extract";
import { Issues } from "../src/issues";
import { applyPaymentsTx } from "../src/payments/apply";
import { extractPayments } from "../src/payments/extract";
import { applyStockTx } from "../src/stock/apply";
import { extractStock } from "../src/stock/extract";
import { applyTopologyTx } from "../src/topology/apply";
import { extractTopology } from "../src/topology/extract";
import { workbookFrom, type Workbook } from "../src/workbook";
import { customerWorkbooks, TODAY } from "../src/testing/customer-fixtures";
import { cashWorkbook, FINANCE_TODAY, paymentWorkbook, stockWorkbook } from "../src/testing/finance-fixtures";
import { TEST_REFERENCE } from "../src/testing/fixtures";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const conn = process.env.DATABASE_URL ? createDb({ max: 2, applicationName: "omvi-migrate-compare-test" }) : null;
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
      await seedDatabase(tx as unknown as Db);
      await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
    return;
  }
  throw new Error("transaksi uji tidak di-rollback");
}

const RANGE = { from: "2026-06-01", to: FINANCE_TODAY };

/** Workbook "DATABASE ALL": tab pelanggan dari fixture pelanggan + tab LOG Payment dari fixture pembayaran. */
function books(): { all: Workbook[]; das: Workbook; dbAll: Workbook; stock: Workbook; cash: Workbook } {
  const fx = customerWorkbooks({ active: { "123131": { B: "Dewi Lestari Contoh" } } });
  const stock = stockWorkbook();
  const cash = cashWorkbook();
  const dbAll = workbookFrom("database-all-uji.xlsx", { ...Object.fromEntries(fx.dbAll.sheets), ...Object.fromEntries(paymentWorkbook().sheets) });
  return { all: [dbAll, fx.das, stock, cash], das: fx.das, dbAll, stock, cash };
}

/** Terapkan seluruh migrasi dari workbook ke database (di transaksi uji), seperti operasional sebelum parallel run. */
async function migrate(tx: DbOrTx, b: ReturnType<typeof books>) {
  const topoIssues = new Issues();
  const topology = extractTopology(b.das, b.dbAll, topoIssues, { reference: TEST_REFERENCE });
  expect(topoIssues.hasErrors).toBe(false);
  await applyTopologyTx(tx, topology, { oltName: "OLT Uji Perbandingan", dryRun: false });
  const customerIssues = new Issues();
  const customerPlan = extractCustomers({ dbAll: b.dbAll, das: b.das, stock: b.stock }, customerIssues, { today: TODAY, reference: TEST_REFERENCE });
  expect(customerIssues.hasErrors).toBe(false);
  expect((await applyCustomersTx(tx, customerPlan, customerIssues, { dryRun: false })).blocked).toBe(false);
  const payIssues = new Issues();
  expect((await applyPaymentsTx(tx, extractPayments(b.dbAll, payIssues, { today: FINANCE_TODAY }), payIssues, { dryRun: false })).blocked).toBe(false);
  const cashIssues = new Issues();
  expect((await applyCashTx(tx, extractCash(b.cash, cashIssues, { today: FINANCE_TODAY }), cashIssues, { dryRun: false })).blocked).toBe(false);
  const stockIssues = new Issues();
  expect((await applyStockTx(tx, extractStock(b.stock, stockIssues), stockIssues, { dryRun: false })).blocked).toBe(false);
}

const opts = (b: ReturnType<typeof books>) => ({ today: FINANCE_TODAY, range: RANGE, books: b.all, reference: TEST_REFERENCE });

function ok<T>(s: { status: string } & Partial<{ data: T }>): T {
  expect(s.status).toBe("ok");
  return (s as { data: T }).data;
}

describe.skipIf(!reachable)("perintah compare terhadap database", () => {
  it("data migrasi yang sama dengan export = tanpa selisih pembayaran, kas, dan stok", async () => {
    await inRollback(async (tx) => {
      const b = books();
      await migrate(tx, b);
      const r = await compareAll(tx, opts(b));
      const pay = ok(r.payments);
      expect(pay.sheet.count).toBeGreaterThan(0);
      expect(pay.diffs.filter((d) => d.customerCode !== "999991")).toEqual([]);
      expect(pay.matched).toBe(pay.sheet.count - pay.diffs.length);
      // 999991 tidak ada di ERP: dilaporkan sebagai "hanya di sheet" bila masuk periode; di sini di luar periode
      expect(ok(r.cash).diffs).toEqual([]);
      const stock = ok(r.stock);
      // ONT yang hanya ada di data pelanggan (tidak di MASTER DB ONT) wajar muncul sebagai "hanya di ERP"; tidak ada selisih status
      expect(stock.onts.diffs.filter((d) => d.kind !== "missing_in_sheet")).toEqual([]);
      expect(stock.items.diffs.filter((d) => d.kind !== "missing_in_erp")).toEqual([]);
      // Pelanggan: status & jatuh tempo dihitung dari rumus yang sama dengan migrasi
      expect(ok(r.customers).diffs).toEqual([]);
      expect(markdownReport(r, { generatedAt: new Date("2026-06-15T01:00:00Z") })).toContain("# Perbandingan parallel run");
    });
  });

  it("selisih di sisi ERP terdeteksi per bagian dengan dugaan penyebab; database tidak berubah oleh compare", async () => {
    await inRollback(async (tx) => {
      const b = books();
      await migrate(tx, b);

      // Pelanggan: ERP memajukan jatuh tempo 123112 sebulan dan mengisolir 123111
      await tx.execute(sql`update subscriptions set next_due_date = next_due_date + 30 where pppoe_username = '123112'`);
      await tx.execute(sql`update subscriptions set status = 'isolated', isolated_since = '2026-06-15' where pppoe_username = '123111'`);
      // Pembayaran: nominal 123111 beda; pembayaran 123131 dibatalkan (void); satu pembayaran baru dari kasir di ERP
      const [c111] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.code, "123111"));
      await tx.update(payments).set({ amount: 140_000 }).where(like(payments.code, "MIG-123111-%"));
      await tx.update(payments).set({ voidedAt: new Date(), voidReason: "uji" }).where(like(payments.code, "MIG-123131-%"));
      const [account] = await tx.select({ id: cashAccounts.id }).from(cashAccounts).where(eq(cashAccounts.name, "Kas Tunai"));
      await tx.insert(payments).values({
        code: "KW-UJI-0001",
        customerId: c111!.id,
        amount: 150_000,
        method: "cash",
        cashAccountId: account!.id,
        paidAt: new Date("2026-06-12T03:00:00Z"),
        source: "cashier",
      });
      // Kas: pengeluaran baru di ERP
      await tx.insert(cashTransactions).values({ accountId: account!.id, direction: "out", amount: 7_000, txDate: "2026-06-13", description: "Uji selisih kas" });
      // Stok: ONU 'stock' di sheet menjadi 'installed' di ERP
      const [onu] = await tx.select({ id: onuDevices.id }).from(onuDevices).where(eq(onuDevices.status, "stock")).limit(1);
      if (onu) await tx.update(onuDevices).set({ status: "installed" }).where(eq(onuDevices.id, onu.id));

      const auditBefore = await tx.$count(auditLogs);
      const r: ComparisonResult = await compareAll(tx, opts(b));
      expect(await tx.$count(auditLogs)).toBe(auditBefore);

      const customersData = ok(r.customers);
      expect(customersData.diffs.some((d) => d.kind === "due_date" && d.code === "123112" && d.cause.includes("ERP lebih jauh 30 hari"))).toBe(true);
      expect(customersData.diffs.some((d) => d.kind === "status" && d.code === "123111")).toBe(true);

      const pay = ok(r.payments);
      // 123111: sheet 150000 (10 Jun) cocok dengan pembayaran kasir ERP 150000 (12 Jun); hasil migrasi 140000 jadi "hanya di ERP"
      const d111 = pay.diffs.filter((d) => d.customerCode === "123111");
      expect(d111.map((d) => d.kind)).toEqual(["erp_only"]);
      expect(d111[0]!.erp?.amount).toBe(140_000);
      // 123131: pembayaran ERP dibatalkan -> hanya di sheet
      expect(pay.diffs.some((d) => d.kind === "sheet_only" && d.customerCode === "123131")).toBe(true);

      const cash = ok(r.cash);
      const kas = cash.diffs.find((d) => d.account === "Kas Tunai");
      expect(kas?.cause).toContain("uang keluar di ERP lebih besar 7000");

      expect(countDiffs(r).total).toBeGreaterThan(3);
    });
  });

  it("export yang tidak ada hanya melewati bagiannya; compare menolak menulis (transaksi read-only)", async () => {
    await inRollback(async (tx) => {
      const b = books();
      await migrate(tx, b);
      const r = await compareAll(tx, { ...opts(b), books: [b.cash] });
      expect(r.customers).toMatchObject({ status: "skipped" });
      expect(r.payments).toMatchObject({ status: "skipped" });
      expect(r.stock).toMatchObject({ status: "skipped" });
      expect(r.cash.status).toBe("ok");
    });
    // Transaksi read-only menolak tulisan apa pun, bahkan DELETE yang tidak mengenai baris
    const rejected = await readOnly(conn!.db, (tx) => tx.delete(subscriptions).where(eq(subscriptions.pppoeUsername, "tidak-ada-uji"))).catch((e: unknown) => e);
    expect(rejected).toBeInstanceOf(Error);
    expect(String((rejected as Error).cause)).toMatch(/read-only transaction/i);
    await expect(readOnly(conn!.db, (tx) => tx.execute(sql`select 1 as ok`))).resolves.toBeTruthy();
  });
});
