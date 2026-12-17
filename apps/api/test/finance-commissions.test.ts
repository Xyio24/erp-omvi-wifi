/**
 * Uji fee & cashback (accrueCommissions, bayar + potong kasbon, batalkan) dan kasbon pegawai.
 * Data fiktif: email fee-*@test.local, pegawai "Teknisi Contoh ...", pelanggan KEU-F*.
 */
import { and, eq, isNull } from "@omvi/db";
import { advanceRepayments, cashTransactions, commissions, staffAdvances } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { accrueCommissions } from "../src/services/commissions";
import {
  balanceOf,
  categoryIdByKey,
  j,
  loginAs,
  makeCustomer,
  makeStaff,
  makeWorkOrder,
  type Client,
} from "./finance-helpers";

let owner: Client;
let admin: Client;
let kasir: Client;
let kasId: string;
let tech1: string;
let tech2: string;
let tech3: string;
let sales: string;
let customerId: string;
let workOrderId: string;
const DATE = "2026-12-05";

beforeAll(async () => {
  owner = await loginAs("fee", ["owner"]);
  admin = await loginAs("fee", ["admin"]);
  kasir = await loginAs("fee", ["kasir"]);
  kasId = (await j(admin("/api/finance/accounts", { method: "POST", body: { name: "Kas Fee Uji", type: "cash", openingBalance: 2_000_000 } }))).id;
  tech1 = await makeStaff("Teknisi Contoh Satu");
  tech2 = await makeStaff("Teknisi Contoh Dua");
  tech3 = await makeStaff("Teknisi Contoh Tiga");
  sales = await makeStaff("Sales Contoh");
  customerId = await makeCustomer("KEU-F001", { cashbackProgram: "Cashback pasang baru" });
  workOrderId = await makeWorkOrder(customerId);
});

afterAll(async () => {
  // Kembalikan pengaturan fee ke bawaan supaya tes lain tidak terpengaruh
  await owner("/api/settings/commissions", { method: "PUT", body: { psbFeePerInstall: 0, aeFeePerClosing: 0, defaultCashback: 0 } });
  await pool.end();
});

describe("pengaturan fee", () => {
  it("bawaan 0; hanya owner/super admin yang boleh mengubah; validasi", async () => {
    const all = await j(admin("/api/settings"));
    expect(all.commissions).toEqual({ psbFeePerInstall: 0, aeFeePerClosing: 0, defaultCashback: 0 });
    expect((await admin("/api/settings/commissions", { method: "PUT", body: { psbFeePerInstall: 1, aeFeePerClosing: 1, defaultCashback: 1 } })).status).toBe(403);
    expect((await owner("/api/settings/commissions", { method: "PUT", body: { psbFeePerInstall: -1, aeFeePerClosing: 0, defaultCashback: 0 } })).status).toBe(400);
    const ok = await owner("/api/settings/commissions", { method: "PUT", body: { psbFeePerInstall: 100_000, aeFeePerClosing: 50_000, defaultCashback: 25_000 } });
    expect(ok.status).toBe(200);
  });
});

describe("accrueCommissions (dipanggil validasi PSB)", () => {
  it("fee PSB dibagi rata ke teknisi, fee AE ke closing, cashback ke pelanggan program cashback; idempoten", async () => {
    const created = await db.transaction((tx) =>
      accrueCommissions(tx, { workOrderId, customerId, technicianStaffIds: [tech1, tech2, tech3], closingByStaffId: sales }),
    );
    const summary = created.map((c) => [c.type, c.staffId, c.amount]);
    expect(summary).toEqual([
      ["psb_fee", tech1, 33_334],
      ["psb_fee", tech2, 33_333],
      ["psb_fee", tech3, 33_333],
      ["ae_fee", sales, 50_000],
      ["cashback", null, 25_000],
    ]);
    expect(created.every((c) => c.workOrderId === workOrderId && c.status === "accrued")).toBe(true);

    const again = await db.transaction((tx) =>
      accrueCommissions(tx, { workOrderId, customerId, technicianStaffIds: [tech1, tech2, tech3], closingByStaffId: sales }),
    );
    expect(again).toEqual([]);
    const rows = await db.select().from(commissions).where(eq(commissions.workOrderId, workOrderId));
    expect(rows).toHaveLength(5);
  });

  it("pelanggan tanpa program cashback: tanpa cashback; WO tidak ada ditolak", async () => {
    const plain = await makeCustomer("KEU-F002");
    const wo = await makeWorkOrder(plain);
    const created = await db.transaction((tx) => accrueCommissions(tx, { workOrderId: wo, customerId: plain, technicianStaffIds: [tech1], closingByStaffId: null }));
    expect(created.map((c) => [c.type, c.amount])).toEqual([["psb_fee", 100_000]]);
    await expect(
      db.transaction((tx) =>
        accrueCommissions(tx, { workOrderId: "00000000-0000-4000-8000-000000000000", customerId: null, technicianStaffIds: [tech1], closingByStaffId: null }),
      ),
    ).rejects.toThrow(/Work order tidak ditemukan/);
  });
});

describe("fee: daftar, catat manual, batalkan", () => {
  it("kasir ditolak; admin melihat daftar & ringkasan per penerima", async () => {
    expect((await kasir("/api/finance/commissions")).status).toBe(403);
    const list = await j(admin(`/api/finance/commissions?staffId=${tech1}&status=accrued`));
    expect(list.rows.map((r: { amount: number }) => r.amount).sort()).toEqual([100_000, 33_334]);
    const due = await j(admin("/api/finance/commissions/due"));
    const t1 = due.find((d: { staffId: string }) => d.staffId === tech1);
    expect(t1).toMatchObject({ count: 2, total: 133_334, advanceOutstanding: 0 });
    const cb = due.find((d: { customerId: string }) => d.customerId === customerId);
    expect(cb).toMatchObject({ count: 1, total: 25_000, staffId: null });
  });

  it("catat manual: validasi penerima & nominal", async () => {
    expect((await admin("/api/finance/commissions", { method: "POST", body: { type: "psb_fee", amount: 10_000 } })).status).toBe(400);
    expect((await admin("/api/finance/commissions", { method: "POST", body: { type: "cashback", amount: 10_000 } })).status).toBe(400);
    expect((await admin("/api/finance/commissions", { method: "POST", body: { type: "other", staffId: tech2, amount: 0 } })).status).toBe(400);
    const res = await admin("/api/finance/commissions", { method: "POST", body: { type: "other", staffId: tech2, amount: 15_000, notes: "Lembur" } });
    expect(res.status).toBe(201);
    const row = await j(res);
    const cancel = await j(admin(`/api/finance/commissions/${row.id}/cancel`, { method: "POST", body: { reason: "Dobel input" } }));
    expect(cancel).toMatchObject({ status: "cancelled", cancelReason: "Dobel input" });
    expect((await admin(`/api/finance/commissions/${row.id}/cancel`, { method: "POST", body: { reason: "Lagi" } })).status).toBe(409);
  });
});

describe("kasbon & pembayaran fee dengan potongan", () => {
  let advanceId: string;
  let payoutId: string;

  it("kasbon: kas keluar di kategori Kasbon; tidak bisa dikoreksi dari buku kas", async () => {
    const before = await balanceOf(admin, kasId);
    const res = await admin("/api/finance/advances", {
      method: "POST",
      body: { staffId: tech1, amount: 50_000, advanceDate: DATE, description: "Pinjam untuk servis motor", accountId: kasId },
    });
    expect(res.status).toBe(201);
    const adv = await j(res);
    advanceId = adv.id;
    expect(adv).toMatchObject({ status: "open", outstanding: 50_000, repaid: 0, accountName: "Kas Fee Uji" });
    expect(await balanceOf(admin, kasId)).toBe(before - 50_000);
    const [cash] = await db.select().from(cashTransactions).where(eq(cashTransactions.id, adv.cashTransactionId));
    expect(cash).toMatchObject({ direction: "out", amount: 50_000, refType: "staff_advance", refId: advanceId, categoryId: await categoryIdByKey("advance") });
    const rev = await admin(`/api/finance/transactions/${cash!.id}/reverse`, { method: "POST", body: { reason: "coba" } });
    expect(rev.status).toBe(409);
    expect((await j(rev)).error).toMatch(/Kasbon/);

    expect((await admin("/api/finance/advances", { method: "POST", body: { staffId: tech1, amount: 1000, advanceDate: DATE, description: "x" } })).status).toBe(400);
    const out = await j(admin("/api/finance/advances/outstanding"));
    expect(out.find((o: { staffId: string }) => o.staffId === tech1)).toMatchObject({ count: 1, outstanding: 50_000 });
  });

  it("bayar fee + potong kasbon: kas keluar = fee − potongan, kasbon lunas, potongan tercatat", async () => {
    const fees = await j(admin(`/api/finance/commissions?staffId=${tech1}&status=accrued`));
    const ids = fees.rows.map((r: { id: string }) => r.id);
    const before = await balanceOf(admin, kasId);

    const tooMuch = await admin("/api/finance/commissions/pay", { method: "POST", body: { commissionIds: ids, accountId: kasId, txDate: DATE, deductAmount: 60_000 } });
    expect(tooMuch.status).toBe(400);
    expect((await j(tooMuch)).error).toMatch(/sisa kasbon/);
    const mixed = await admin("/api/finance/commissions/pay", {
      method: "POST",
      body: { commissionIds: [...ids, (await j(admin(`/api/finance/commissions?staffId=${tech2}&status=accrued`))).rows[0].id], accountId: kasId, txDate: DATE },
    });
    expect(mixed.status).toBe(400);

    const res = await admin("/api/finance/commissions/pay", {
      method: "POST",
      body: { commissionIds: ids, accountId: kasId, txDate: DATE, deductAmount: 50_000 },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const pay = await j(res);
    payoutId = pay.payoutId;
    expect(pay).toMatchObject({ total: 133_334, deducted: 50_000, paid: 83_334 });
    expect(pay.transactions).toHaveLength(1);
    expect(pay.transactions[0]).toMatchObject({
      direction: "out",
      amount: 83_334,
      refType: "commission_payout",
      refId: payoutId,
      categoryId: await categoryIdByKey("psb_fee"),
      staffId: tech1,
    });
    expect(await balanceOf(admin, kasId)).toBe(before - 83_334);

    const paid = await db.select().from(commissions).where(eq(commissions.payoutId, payoutId));
    expect(paid.every((c) => c.status === "paid" && c.paidTransactionId === pay.transactions[0].id && c.paidDate === DATE)).toBe(true);
    expect(paid.reduce((s, c) => s + c.deductedAmount, 0)).toBe(50_000);

    const adv = await j(admin(`/api/finance/advances/${advanceId}`));
    expect(adv).toMatchObject({ status: "settled", outstanding: 0, repaid: 50_000 });
    expect(adv.repayments.every((r: { method: string }) => r.method === "commission_deduction")).toBe(true);

    // Sudah dibayar: tidak bisa dibayar ulang / dibatalkan; baris kasnya terkunci di buku kas
    expect((await admin("/api/finance/commissions/pay", { method: "POST", body: { commissionIds: ids, accountId: kasId, txDate: DATE } })).status).toBe(409);
    expect((await admin(`/api/finance/commissions/${ids[0]}/cancel`, { method: "POST", body: { reason: "x" } })).status).toBe(409);
    expect((await admin(`/api/finance/transactions/${pay.transactions[0].id}/reverse`, { method: "POST", body: { reason: "x" } })).status).toBe(409);
  });

  it("batalkan pembayaran: kas dibalik, potongan batal, kasbon terbuka lagi, fee kembali belum dibayar", async () => {
    const before = await balanceOf(admin, kasId);
    const res = await admin(`/api/finance/commissions/payouts/${payoutId}/void`, { method: "POST", body: { reason: "Salah akun" } });
    expect(res.status).toBe(200);
    expect((await j(res)).reversals).toHaveLength(1);
    expect(await balanceOf(admin, kasId)).toBe(before + 83_334);
    const fees = await j(admin(`/api/finance/commissions?staffId=${tech1}&status=accrued`));
    expect(fees.total).toBe(2);
    expect(fees.rows.every((r: { deductedAmount: number; payoutId: string | null }) => r.deductedAmount === 0 && r.payoutId === null)).toBe(true);
    const adv = await j(admin(`/api/finance/advances/${advanceId}`));
    expect(adv).toMatchObject({ status: "open", outstanding: 50_000 });
    expect(adv.repayments.every((r: { voidedAt: string | null }) => r.voidedAt !== null)).toBe(true);
    expect((await admin(`/api/finance/commissions/payouts/${payoutId}/void`, { method: "POST", body: { reason: "Lagi" } })).status).toBe(404);
  });

  it("potongan penuh: tanpa baris kas, fee lunas lewat kasbon", async () => {
    const [fee] = (await j(admin(`/api/finance/commissions?staffId=${tech1}&status=accrued`))).rows.filter((r: { amount: number }) => r.amount === 33_334);
    const before = await balanceOf(admin, kasId);
    const pay = await j(admin("/api/finance/commissions/pay", { method: "POST", body: { commissionIds: [fee.id], accountId: kasId, txDate: DATE, deductAmount: 33_334 } }));
    expect(pay.transactions).toHaveLength(0);
    expect(await balanceOf(admin, kasId)).toBe(before);
    const adv = await j(admin(`/api/finance/advances/${advanceId}`));
    expect(adv.outstanding).toBe(50_000 - 33_334);
  });

  it("cashback dibayar ke pelanggan (tanpa pegawai), tidak bisa potong kasbon", async () => {
    const [cb] = (await j(admin(`/api/finance/commissions?type=cashback&customerId=${customerId}&status=accrued`))).rows;
    expect((await admin("/api/finance/commissions/pay", { method: "POST", body: { commissionIds: [cb.id], accountId: kasId, txDate: DATE, deductAmount: 1 } })).status).toBe(400);
    const pay = await j(admin("/api/finance/commissions/pay", { method: "POST", body: { commissionIds: [cb.id], accountId: kasId, txDate: DATE } }));
    expect(pay.transactions[0]).toMatchObject({ amount: 25_000, customerId, staffId: null, categoryId: await categoryIdByKey("cashback") });
  });
});

describe("kasbon: pengembalian tunai, batal, tautkan baris migrasi", () => {
  it("pengembalian tunai masuk kas; tidak boleh melebihi sisa; batalkan pengembalian membuka lagi kasbon", async () => {
    const adv = await j(admin("/api/finance/advances", { method: "POST", body: { staffId: tech2, amount: 40_000, advanceDate: DATE, description: "Kasbon", accountId: kasId } }));
    const before = await balanceOf(admin, kasId);
    expect((await admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 40_001, repaymentDate: DATE, accountId: kasId } })).status).toBe(400);
    const paid = await j(admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 40_000, repaymentDate: DATE, accountId: kasId } }));
    expect(paid).toMatchObject({ status: "settled", outstanding: 0 });
    expect(await balanceOf(admin, kasId)).toBe(before + 40_000);
    const rep = paid.repayments[0];
    const [cash] = await db.select().from(cashTransactions).where(eq(cashTransactions.id, rep.cashTransactionId));
    expect(cash).toMatchObject({ direction: "in", refType: "advance_repayment", refId: rep.id, categoryId: await categoryIdByKey("advance_repayment") });
    expect((await admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 1, repaymentDate: DATE, accountId: kasId } })).status).toBe(409);

    // Kasbon yang masih punya pengembalian tidak bisa dibatalkan
    expect((await admin(`/api/finance/advances/${adv.id}/cancel`, { method: "POST", body: { reason: "x" } })).status).toBe(409);
    const voided = await j(admin(`/api/finance/advances/repayments/${rep.id}/void`, { method: "POST", body: { reason: "Uang palsu" } }));
    expect(voided).toMatchObject({ status: "open", outstanding: 40_000 });
    expect(await balanceOf(admin, kasId)).toBe(before);
    const cancelled = await j(admin(`/api/finance/advances/${adv.id}/cancel`, { method: "POST", body: { reason: "Batal pinjam" } }));
    expect(cancelled).toMatchObject({ status: "cancelled", outstanding: 0 });
    expect(await balanceOf(admin, kasId)).toBe(before + 40_000);
  });

  it("potongan fee tidak bisa dibatalkan dari kasbon", async () => {
    const [rep] = await db
      .select()
      .from(advanceRepayments)
      .where(and(eq(advanceRepayments.method, "commission_deduction"), isNull(advanceRepayments.voidedAt)));
    const res = await admin(`/api/finance/advances/repayments/${rep!.id}/void`, { method: "POST", body: { reason: "x" } });
    expect(res.status).toBe(409);
    expect((await j(res)).error).toMatch(/Fee & Cashback/);
  });

  it("tautkan baris kas hasil migrasi sebagai kasbon (nominal harus sama)", async () => {
    const [migrated] = await db
      .insert(cashTransactions)
      .values({ accountId: kasId, direction: "out", amount: 30_000, txDate: "2026-11-20", description: "Kasbon teknisi (sheet)", needsReview: true })
      .returning();
    const mismatch = await admin("/api/finance/advances", {
      method: "POST",
      body: { staffId: tech3, amount: 31_000, advanceDate: "2026-11-20", description: "Kasbon lama", transactionId: migrated!.id },
    });
    expect(mismatch.status).toBe(400);
    const before = await balanceOf(admin, kasId);
    const adv = await j(
      admin("/api/finance/advances", {
        method: "POST",
        body: { staffId: tech3, amount: 30_000, advanceDate: "2026-11-20", description: "Kasbon lama", transactionId: migrated!.id },
      }),
    );
    expect(adv.cashTransactionId).toBe(migrated!.id);
    expect(await balanceOf(admin, kasId)).toBe(before);
    const [row] = await db.select().from(cashTransactions).where(eq(cashTransactions.id, migrated!.id));
    expect(row).toMatchObject({ refType: "staff_advance", refId: adv.id, staffId: tech3, amount: 30_000 });
    const [stored] = await db.select().from(staffAdvances).where(eq(staffAdvances.id, adv.id));
    expect(stored!.status).toBe("open");
    // Baris yang sudah ditautkan tidak bisa ditautkan lagi
    expect(
      (await admin("/api/finance/advances", { method: "POST", body: { staffId: tech3, amount: 30_000, advanceDate: "2026-11-20", description: "Dobel", transactionId: migrated!.id } })).status,
    ).toBe(409);
  });
});

describe("tautkan baris Buku Kas lama tanpa baris kas baru (keputusan owner #68)", () => {
  async function legacyRow(direction: "in" | "out", amount: number, extra: { categoryKey?: string; staffId?: string } = {}) {
    const [row] = await db
      .insert(cashTransactions)
      .values({
        accountId: kasId,
        direction,
        amount,
        txDate: "2026-11-18",
        description: direction === "out" ? "Pinjam uang (sheet lama)" : "Setor balik pinjaman (sheet lama)",
        needsReview: true,
        categoryId: extra.categoryKey ? await categoryIdByKey(extra.categoryKey) : null,
        staffId: extra.staffId ?? null,
      })
      .returning();
    return row!;
  }
  const countRows = async () => (await db.select().from(cashTransactions).where(eq(cashTransactions.accountId, kasId))).length;

  it("uang keluar menjadi kasbon dan uang masuk menjadi pengembaliannya: saldo & jumlah baris kas tidak berubah", async () => {
    const out = await legacyRow("out", 70_000);
    const back = await legacyRow("in", 70_000);
    const rowsBefore = await countRows();
    const balanceBefore = await balanceOf(admin, kasId);

    const adv = await j(
      admin("/api/finance/advances", {
        method: "POST",
        body: { staffId: tech3, amount: 70_000, advanceDate: "2026-11-18", description: "Kasbon lama", transactionId: out.id },
      }),
    );
    expect(adv).toMatchObject({ status: "open", outstanding: 70_000, cashTransactionId: out.id });

    // Salah arah / nominal melebihi sisa ditolak
    expect((await admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 70_000, repaymentDate: "2026-11-18", transactionId: out.id } })).status).toBe(409);
    const tooBig = await legacyRow("in", 80_000);
    expect((await admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 80_000, repaymentDate: "2026-11-18", transactionId: tooBig.id } })).status).toBe(400);
    const wrongAmount = await admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 60_000, repaymentDate: "2026-11-18", transactionId: back.id } });
    expect(wrongAmount.status).toBe(400);
    expect((await j(wrongAmount)).error).toMatch(/Nominal/);

    const settled = await j(
      admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 70_000, repaymentDate: "2026-11-18", transactionId: back.id, notes: "Tautan lama" } }),
    );
    expect(settled).toMatchObject({ status: "settled", outstanding: 0 });
    expect(settled.repayments[0]).toMatchObject({ cashTransactionId: back.id, method: "cash" });

    const [linkedBack] = await db.select().from(cashTransactions).where(eq(cashTransactions.id, back.id));
    expect(linkedBack).toMatchObject({ refType: "advance_repayment", refId: settled.repayments[0].id, staffId: tech3, categoryId: await categoryIdByKey("advance_repayment") });
    // Baris kas tidak bertambah dan saldo tetap (tidak dihitung dua kali) - hanya baris uji tooBig yang ditambahkan di tes ini
    expect(await countRows()).toBe(rowsBefore + 1);
    expect(await balanceOf(admin, kasId)).toBe(balanceBefore + 80_000);
    // Baris yang sudah ditautkan tidak bisa ditautkan lagi
    const again = await admin(`/api/finance/advances/${adv.id}/repayments`, { method: "POST", body: { amount: 70_000, repaymentDate: "2026-11-18", transactionId: back.id } });
    expect(again.status).toBe(409);
  });

  it("uang masuk tidak bisa dijadikan kasbon; kasir tidak boleh menautkan", async () => {
    const incoming = await legacyRow("in", 15_000);
    const res = await admin("/api/finance/advances", { method: "POST", body: { staffId: tech3, amount: 15_000, advanceDate: "2026-11-18", description: "Salah arah", transactionId: incoming.id } });
    expect(res.status).toBe(400);
    expect((await j(res)).error).toMatch(/uang keluar/);
    const outgoing = await legacyRow("out", 15_000);
    expect((await kasir("/api/finance/advances", { method: "POST", body: { staffId: tech3, amount: 15_000, advanceDate: "2026-11-18", description: "Kasir", transactionId: outgoing.id } })).status).toBe(403);
  });

  it("isian Pegawai: baris fee lama bisa ditautkan ke pegawai lewat ubah baris, tanpa baris baru; baris modul tetap terkunci", async () => {
    const fee = await legacyRow("out", 45_000, { categoryKey: "psb_fee" });
    const rowsBefore = await countRows();
    const patched = await j(admin(`/api/finance/transactions/${fee.id}`, { method: "PATCH", body: { staffId: tech1 } }));
    expect(patched).toMatchObject({ id: fee.id, staffId: tech1, amount: 45_000, direction: "out" });
    expect(await countRows()).toBe(rowsBefore);
    // Pegawai bisa dilepas lagi
    expect((await j(admin(`/api/finance/transactions/${fee.id}`, { method: "PATCH", body: { staffId: null } }))).staffId).toBeNull();
    // Baris kasbon dari modul kasbon tidak bisa diubah pegawainya dari Buku Kas
    const [managed] = await db.select().from(cashTransactions).where(eq(cashTransactions.refType, "staff_advance"));
    expect((await admin(`/api/finance/transactions/${managed!.id}`, { method: "PATCH", body: { staffId: tech1 } })).status).toBe(409);
    // Kasir tidak boleh mengubah
    expect((await kasir(`/api/finance/transactions/${fee.id}`, { method: "PATCH", body: { staffId: tech1 } })).status).toBe(403);
  });
});
