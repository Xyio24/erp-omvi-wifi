/**
 * Uji laporan keuangan dengan fixture tetap di periode Maret 2031 (tidak dipakai tes lain), supaya
 * total laba rugi & arus kas bisa dihitung pasti. Tanggal pembayaran diuji di batas hari Asia/Jakarta.
 * Data fiktif: email lap-*@test.local, akun "Kas Lap"/"Bank Lap", pelanggan KEU-L*.
 */
import { cashTransactions, payments } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { categoryIdByKey, categoryIdByName, j, loginAs, makeCustomer, makeStaff, type Client } from "./finance-helpers";

let owner: Client;
let admin: Client;
let kasir: Client;
let kasId: string;
let bankId: string;
const FROM = "2031-03-01";
const TO = "2031-03-31";
const period = `from=${FROM}&to=${TO}`;

async function entry(direction: "in" | "out", amount: number, txDate: string, categoryId: string, description: string, accountId = kasId) {
  const res = await admin("/api/finance/transactions", { method: "POST", body: { accountId, direction, amount, txDate, categoryId, description } });
  expect(res.status, await res.clone().text()).toBe(201);
  return j(res);
}

beforeAll(async () => {
  owner = await loginAs("lap", ["owner"]);
  admin = await loginAs("lap", ["admin"]);
  kasir = await loginAs("lap", ["kasir"]);
  kasId = (await j(admin("/api/finance/accounts", { method: "POST", body: { name: "Kas Lap", type: "cash", openingBalance: 500_000 } }))).id;
  bankId = (await j(admin("/api/finance/accounts", { method: "POST", body: { name: "Bank Lap", type: "bank", openingBalance: 1_000_000 } }))).id;

  const customerId = await makeCustomer("KEU-L001");
  const paymentCat = await categoryIdByKey("customer_payment");
  const opCat = await categoryIdByKey("operational");

  // Februari (sebelum periode): mempengaruhi saldo awal saja
  await entry("out", 100_000, "2031-02-27", opCat, "Operasional Februari");

  // Pembayaran pelanggan (dari modul kasir): 300.000 + 150.000 ke Kas
  for (const [code, amount] of [["KW-LAP-1", 300_000], ["KW-LAP-2", 150_000]] as const) {
    const [p] = await db.insert(payments).values({ code, customerId, amount, method: "transfer", cashAccountId: kasId, source: "cashier" }).returning();
    await db.insert(cashTransactions).values({
      accountId: kasId,
      direction: "in",
      amount,
      txDate: "2031-03-05",
      categoryId: paymentCat,
      description: `Pembayaran ${code}`,
      refType: "payment",
      refId: p!.id,
      customerId,
    });
  }
  await entry("in", 100_000, "2031-03-06", await categoryIdByName("Biaya Pasang Baru"), "Biaya pasang KEU-L001");
  const op = await entry("out", 30_000, "2031-03-07", opCat, "Salah catat bensin");
  await admin(`/api/finance/transactions/${op.id}/reverse`, { method: "POST", body: { reason: "Salah catat", txDate: "2031-03-08" } });
  await entry("out", 80_000, "2031-03-09", opCat, "Bensin & pulsa");
  await entry("out", 120_000, "2031-03-10", await categoryIdByKey("purchase"), "Beli patch cord");
  await entry("in", 1_000_000, "2031-03-11", await categoryIdByName("Modal Pemilik"), "Tambahan modal", bankId);
  await admin("/api/finance/transfers", { method: "POST", body: { fromAccountId: bankId, toAccountId: kasId, amount: 200_000, txDate: "2031-03-12" } });

  // Kasbon 50.000, lalu fee PSB 60.000 dibayar dengan potongan kasbon 20.000 (kas keluar 40.000)
  const tech = await makeStaff("Teknisi Contoh Laporan");
  await admin("/api/finance/advances", { method: "POST", body: { staffId: tech, amount: 50_000, advanceDate: "2031-03-13", description: "Kasbon", accountId: kasId } });
  const fee = await j(admin("/api/finance/commissions", { method: "POST", body: { type: "psb_fee", staffId: tech, amount: 60_000 } }));
  const pay = await admin("/api/finance/commissions/pay", {
    method: "POST",
    body: { commissionIds: [fee.id], accountId: kasId, txDate: "2031-03-14", deductAmount: 20_000 },
  });
  expect(pay.status, await pay.clone().text()).toBe(201);
});

afterAll(() => pool.end());

describe("laba rugi", () => {
  it("pendapatan & beban per kategori; transfer, kasbon, modal dan koreksi tidak menggelembungkan angka", async () => {
    const pl = await j(owner(`/api/finance/reports/profit-loss?${period}`));
    expect(pl.period).toEqual({ from: FROM, to: TO });
    expect(pl.customerPayments).toBe(450_000);
    expect(pl.income.map((l: { name: string; amount: number }) => [l.name, l.amount])).toEqual([
      ["Pembayaran Pelanggan", 450_000],
      ["Biaya Pasang Baru", 100_000],
    ]);
    expect(pl.expenses.map((l: { name: string; amount: number }) => [l.name, l.amount])).toEqual([
      ["Pembelian Barang", 120_000],
      ["Operasional", 80_000],
      ["Fee PSB Teknisi", 60_000],
    ]);
    const fee = pl.expenses.find((l: { name: string }) => l.name === "Fee PSB Teknisi");
    expect(fee.deduction).toBe(20_000);
    expect(pl.totalIncome).toBe(550_000);
    expect(pl.totalExpense).toBe(260_000);
    expect(pl.netProfit).toBe(290_000);
  });

  it("kasir tidak boleh melihat laba rugi; tanggal tidak valid ditolak", async () => {
    expect((await kasir(`/api/finance/reports/profit-loss?${period}`)).status).toBe(403);
    expect((await admin("/api/finance/reports/profit-loss?from=2031-03-31&to=2031-03-01")).status).toBe(400);
    expect((await admin("/api/finance/reports/profit-loss?from=31-03-2031")).status).toBe(400);
  });
});

describe("arus kas", () => {
  it("per akun: saldo awal, masuk, keluar, saldo akhir; koreksi mengurangi sisi aslinya", async () => {
    const cf = await j(admin(`/api/finance/reports/cash-flow?${period}&accountId=${kasId}`));
    // Kas: awal 500.000 − 100.000 (Feb); masuk 450.000 + 100.000 + 200.000 (transfer);
    // keluar 30.000 − 30.000 (koreksi) + 80.000 + 120.000 + 50.000 (kasbon) + 40.000 (fee)
    expect(cf.byAccount).toEqual([
      expect.objectContaining({ name: "Kas Lap", opening: 400_000, in: 750_000, out: 290_000, closing: 860_000 }),
    ]);
    const byCat = Object.fromEntries(cf.byCategory.map((c: { categoryName: string; in: number; out: number }) => [c.categoryName, [c.in, c.out]]));
    expect(byCat["Operasional"]).toEqual([0, 80_000]);
    expect(byCat["Transfer Antar Akun"]).toEqual([200_000, 0]);
    expect(byCat["Kasbon"]).toEqual([0, 50_000]);
    expect(byCat["Fee PSB Teknisi"]).toEqual([0, 40_000]);
    expect(cf.totals).toEqual({ opening: 400_000, in: 750_000, out: 290_000, closing: 860_000 });
  });

  it("semua akun: transfer saling meniadakan di kategori transfer", async () => {
    const cf = await j(admin(`/api/finance/reports/cash-flow?${period}`));
    const transfer = cf.byCategory.find((c: { systemKey: string }) => c.systemKey === "transfer");
    expect(transfer).toMatchObject({ in: 200_000, out: 200_000, net: 0 });
    const bank = cf.byAccount.find((a: { accountId: string }) => a.accountId === bankId);
    expect(bank).toMatchObject({ opening: 1_000_000, in: 1_000_000, out: 200_000, closing: 1_800_000 });
    // Total gabungan tidak menghitung transfer (200.000 masuk di satu akun, 200.000 keluar di akun lain)
    const gross = (k: "in" | "out") => cf.byAccount.reduce((s: number, a: { in: number; out: number }) => s + a[k], 0);
    expect(cf.totals.in).toBe(gross("in") - 200_000);
    expect(cf.totals.out).toBe(gross("out") - 200_000);
    expect(cf.totals.closing).toBe(cf.totals.opening + cf.totals.in - cf.totals.out);
  });
});

describe("rekening koran", () => {
  it("saldo awal + baris berurutan dengan saldo berjalan = saldo akhir (kasir boleh)", async () => {
    const st = await j(kasir(`/api/finance/reports/statement?accountId=${kasId}&${period}`));
    expect(st.account.name).toBe("Kas Lap");
    expect(st.openingBalance).toBe(400_000);
    expect(st.closingBalance).toBe(860_000);
    const last = st.rows.at(-1);
    expect(last.runningBalance).toBe(860_000);
    // Saldo berjalan konsisten baris demi baris
    let bal = st.openingBalance;
    for (const r of st.rows) {
      bal += r.direction === "in" ? r.amount : -r.amount;
      expect(r.runningBalance).toBe(bal);
    }
    expect(st.truncated).toBe(false);
    expect((await kasir(`/api/finance/reports/statement?${period}`)).status).toBe(400);
  });
});

describe("setoran kasir", () => {
  it("tunai diterima kasir vs masuk kas (langsung / setoran), tanggal dihitung di Asia/Jakarta", async () => {
    const cashier = kasir.staffId;
    const customerId = await makeCustomer("KEU-L002");
    const mk = async (code: string, amount: number, paidAt: string, extra: Partial<typeof payments.$inferInsert> = {}) => {
      const [p] = await db
        .insert(payments)
        .values({ code, customerId, amount, method: "cash", source: "cashier", cashierStaffId: cashier, paidAt: new Date(paidAt), ...extra })
        .returning();
      return p!;
    };
    // 01 Mar 01:00 WIB (masih 28 Feb UTC) -> masuk periode; langsung tercatat ke kas
    const posted = await mk("KW-LAP-K1", 100_000, "2031-02-28T18:00:00Z", { cashAccountId: kasId });
    await db.insert(cashTransactions).values({
      accountId: kasId,
      direction: "in",
      amount: 100_000,
      txDate: "2031-03-01",
      categoryId: await categoryIdByKey("customer_payment"),
      description: "Pembayaran KW-LAP-K1",
      refType: "payment",
      refId: posted.id,
    });
    // Dipegang kasir (tanpa akun kas), lalu disetor sebagian
    await mk("KW-LAP-K2", 70_000, "2031-03-15T03:00:00Z");
    // Dibatalkan: tidak dihitung
    await mk("KW-LAP-K3", 999_000, "2031-03-16T03:00:00Z", { voidedAt: new Date("2031-03-16T05:00:00Z"), voidReason: "Salah" });
    // 01 Apr 03:00 WIB (31 Mar UTC) -> di luar periode
    await mk("KW-LAP-K4", 55_000, "2031-03-31T20:00:00Z");
    const dep = await kasir("/api/finance/cashier-deposits", {
      method: "POST",
      body: { cashierStaffId: cashier, accountId: kasId, amount: 50_000, txDate: "2031-03-20" },
    });
    expect(dep.status).toBe(201);

    const report = await j(kasir(`/api/finance/reports/cashier-deposits?${period}`));
    const row = report.rows.find((r: { staffId: string }) => r.staffId === cashier);
    expect(row).toMatchObject({ payments: 2, collected: 170_000, posted: 100_000, deposited: 50_000, outstanding: 20_000 });
  });
});
