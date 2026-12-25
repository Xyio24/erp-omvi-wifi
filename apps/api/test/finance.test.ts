/**
 * Uji API Keuangan: akun kas, kategori, buku kas (entri, saldo berjalan, filter), transfer atomik,
 * koreksi (baris pembalik), baris pembayaran terkunci, tanda perlu dicek, setoran kasir, lampiran, RBAC.
 * Data fiktif: email keu-*@test.local, akun "Kas Uji Keu"/"Bank Uji Keu", pelanggan KEU-*.
 */
import { and, auditLogs, eq } from "@omvi/db";
import { cashTransactions, payments } from "@omvi/db/schema";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { balanceOf, categoryIdByKey, categoryIdByName, j, loginAs, makeCustomer, upload, type Client } from "./finance-helpers";

let owner: Client;
let admin: Client;
let kasir: Client;
let teknisi: Client;
let kasId: string;
let bankId: string;
let operasionalId: string;
let customerPaymentCatId: string;
const TODAY = "2026-12-10";

beforeAll(async () => {
  owner = await loginAs("keu", ["owner"]);
  admin = await loginAs("keu", ["admin"]);
  kasir = await loginAs("keu", ["kasir"]);
  teknisi = await loginAs("keu", ["teknisi"]);
  operasionalId = await categoryIdByKey("operational");
  customerPaymentCatId = await categoryIdByKey("customer_payment");
});

afterAll(() => pool.end());

describe("RBAC keuangan", () => {
  it("tanpa login 401, teknisi 403 untuk semua bagian keuangan", async () => {
    expect((await app.request("/api/finance/accounts")).status).toBe(401);
    for (const path of [
      "/api/finance/summary",
      "/api/finance/accounts",
      "/api/finance/categories",
      "/api/finance/transactions",
      "/api/finance/transfers",
      "/api/finance/commissions",
      "/api/finance/advances",
      "/api/finance/reports/statement?accountId=" + randomUUID(),
      "/api/finance/reports/profit-loss",
    ]) {
      expect((await teknisi(path)).status, path).toBe(403);
    }
  });

  it("kasir boleh melihat buku kas & menambah entri, tetapi tidak mengelola akun/kategori/fee/kasbon/laba rugi", async () => {
    expect((await kasir("/api/finance/accounts")).status).toBe(200);
    expect((await kasir("/api/finance/categories")).status).toBe(200);
    expect((await kasir("/api/finance/transactions")).status).toBe(200);
    expect((await kasir("/api/finance/summary")).status).toBe(200);
    expect((await kasir("/api/finance/reports/cashier-deposits")).status).toBe(200);
    expect((await kasir("/api/finance/accounts", { method: "POST", body: { name: "Kas Kasir", type: "cash" } })).status).toBe(403);
    expect((await kasir("/api/finance/categories", { method: "POST", body: { name: "Kategori Kasir", direction: "out" } })).status).toBe(403);
    expect((await kasir("/api/finance/commissions")).status).toBe(403);
    expect((await kasir("/api/finance/advances")).status).toBe(403);
    expect((await kasir("/api/finance/reports/profit-loss")).status).toBe(403);
    expect((await kasir("/api/finance/reports/cash-flow")).status).toBe(403);
    expect((await kasir("/api/settings/commissions", { method: "PUT", body: { psbFeePerInstall: 1, aeFeePerClosing: 1, defaultCashback: 1 } })).status).toBe(403);
  });
});

describe("akun kas", () => {
  it("buat akun dengan saldo awal; nama unik; validasi", async () => {
    const kas = await owner("/api/finance/accounts", { method: "POST", body: { name: "Kas Uji Keu", type: "cash", openingBalance: 1_000_000 } });
    expect(kas.status).toBe(201);
    kasId = (await j(kas)).id;
    const bank = await j(
      admin("/api/finance/accounts", {
        method: "POST",
        body: { name: "Bank Uji Keu", type: "bank", accountNumber: "0000-1111", holderName: "Pemilik Contoh" },
      }),
    );
    bankId = bank.id;
    expect(bank.openingBalance).toBe(0);

    const dup = await admin("/api/finance/accounts", { method: "POST", body: { name: "Kas Uji Keu", type: "cash" } });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toBe("Nama akun kas sudah dipakai");

    const bad = await admin("/api/finance/accounts", { method: "POST", body: { name: "", type: "deposito", openingBalance: 1.5 } });
    expect(bad.status).toBe(400);
    const issues = (await j(bad)).issues.map((i: { path: string }) => i.path);
    expect(issues).toEqual(expect.arrayContaining(["name", "type", "openingBalance"]));

    expect(await balanceOf(admin, kasId)).toBe(1_000_000);
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "cash_account"), eq(auditLogs.entityId, kasId)));
    expect(audit.map((a) => a.action)).toContain("cash_account.create");
  });

  it("akun tanpa transaksi boleh dihapus; akun bertransaksi hanya bisa dinonaktifkan", async () => {
    const tmp = await j(admin("/api/finance/accounts", { method: "POST", body: { name: "Akun Sementara Keu", type: "ewallet" } }));
    expect((await admin(`/api/finance/accounts/${tmp.id}`, { method: "DELETE" })).status).toBe(204);

    const used = await j(admin("/api/finance/accounts", { method: "POST", body: { name: "Akun Terpakai Keu", type: "ewallet" } }));
    await admin("/api/finance/transactions", {
      method: "POST",
      body: { accountId: used.id, direction: "in", amount: 1000, txDate: TODAY, categoryId: await categoryIdByName("Lainnya"), description: "Isi saldo" },
    });
    // Daftar akun menghitung transaksinya (web menyembunyikan "Hapus" bila txCount > 0)
    const listed = (await j(admin("/api/finance/accounts"))) as { id: string; txCount: number }[];
    expect(listed.find((a) => a.id === used.id)?.txCount).toBe(1);
    const del = await admin(`/api/finance/accounts/${used.id}`, { method: "DELETE" });
    expect(del.status).toBe(409);
    expect((await j(del)).error).toMatch(/nonaktifkan/);
    const off = await j(admin(`/api/finance/accounts/${used.id}`, { method: "PATCH", body: { active: false } }));
    expect(off.active).toBe(false);
    // Akun nonaktif tidak bisa dipakai untuk entri baru
    const res = await admin("/api/finance/transactions", {
      method: "POST",
      body: { accountId: used.id, direction: "out", amount: 500, txDate: TODAY, categoryId: operasionalId, description: "Tidak boleh" },
    });
    expect(res.status).toBe(400);
  });
});

describe("PATCH tidak menimpa field yang tidak dikirim", () => {
  it("ganti nama akun/kategori tidak mereset saldo awal, status aktif, excludeFromPnl", async () => {
    const acc = await j(
      admin("/api/finance/accounts", { method: "POST", body: { name: "Akun Patch Keu", type: "bank", openingBalance: 5_000_000, active: false } }),
    );
    const renamedAcc = await j(admin(`/api/finance/accounts/${acc.id}`, { method: "PATCH", body: { name: "Akun Patch Keu 2" } }));
    expect(renamedAcc).toMatchObject({ name: "Akun Patch Keu 2", openingBalance: 5_000_000, active: false });

    const cat = await j(
      admin("/api/finance/categories", { method: "POST", body: { name: "Kategori Patch Keu", direction: "in", excludeFromPnl: true, active: false } }),
    );
    const renamedCat = await j(admin(`/api/finance/categories/${cat.id}`, { method: "PATCH", body: { name: "Kategori Patch Keu 2" } }));
    expect(renamedCat).toMatchObject({ name: "Kategori Patch Keu 2", excludeFromPnl: true, active: false });
  });
});

describe("kategori", () => {
  it("kategori sistem ter-seed dan dilindungi", async () => {
    const list = await j(kasir("/api/finance/categories"));
    const system = list.filter((c: { system: boolean }) => c.system).map((c: { name: string }) => c.name).sort();
    expect(system).toEqual(
      [
        "Pembayaran Pelanggan",
        "Fee PSB Teknisi",
        "Fee AE/Sales",
        "Cashback Pelanggan",
        "Kasbon",
        "Pengembalian Kasbon",
        "Pembelian Barang",
        "Transfer Antar Akun",
        "Biaya Payment Gateway",
        "Biaya Admin Pembayaran Online",
        "Operasional",
        "Voucher hotspot",
      ].sort(),
    );
    const payment = list.find((c: { systemKey: string }) => c.systemKey === "customer_payment");
    expect(payment.manualEntry).toBe(false);
    expect((await admin(`/api/finance/categories/${payment.id}`, { method: "PATCH", body: { name: "Ganti" } })).status).toBe(400);
    expect((await owner(`/api/finance/categories/${payment.id}`, { method: "DELETE" })).status).toBe(400);
  });

  it("kategori buatan: CRUD, hapus hanya bila belum dipakai, arah harus cocok dengan transaksi", async () => {
    const cat = await j(admin("/api/finance/categories", { method: "POST", body: { name: "Biaya Listrik Keu", direction: "out" } }));
    expect(cat.system).toBe(false);
    const renamed = await j(admin(`/api/finance/categories/${cat.id}`, { method: "PATCH", body: { name: "Listrik & Air Keu" } }));
    expect(renamed.name).toBe("Listrik & Air Keu");
    await admin("/api/finance/transactions", {
      method: "POST",
      body: { accountId: kasId, direction: "out", amount: 75_000, txDate: TODAY, categoryId: cat.id, description: "Token listrik" },
    });
    const flip = await admin(`/api/finance/categories/${cat.id}`, { method: "PATCH", body: { direction: "in" } });
    expect(flip.status).toBe(409);
    expect((await admin(`/api/finance/categories/${cat.id}`, { method: "DELETE" })).status).toBe(409);

    const unused = await j(admin("/api/finance/categories", { method: "POST", body: { name: "Tak Terpakai Keu", direction: "both" } }));
    // Daftar kategori menghitung transaksinya: kategori terpakai > 0, kategori baru 0
    const listed = (await j(admin("/api/finance/categories"))) as { id: string; txCount: number }[];
    expect(listed.find((c) => c.id === cat.id)?.txCount).toBe(1);
    expect(listed.find((c) => c.id === unused.id)?.txCount).toBe(0);
    expect((await admin(`/api/finance/categories/${unused.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await admin("/api/finance/categories", { method: "POST", body: { name: "Operasional", direction: "out" } })).status).toBe(409);
  });
});

describe("entri manual & saldo berjalan", () => {
  let entryId: string;

  it("kasir menambah pengeluaran; validasi nominal, arah kategori & kategori modul", async () => {
    const before = await balanceOf(kasir, kasId);
    const res = await kasir("/api/finance/transactions", {
      method: "POST",
      body: {
        accountId: kasId,
        direction: "out",
        amount: 50_000,
        txDate: TODAY,
        categoryId: operasionalId,
        description: "Bensin motor teknisi",
        counterparty: "SPBU Contoh",
      },
    });
    expect(res.status).toBe(201);
    entryId = (await j(res)).id;
    expect(await balanceOf(kasir, kasId)).toBe(before - 50_000);

    const invalid = await kasir("/api/finance/transactions", {
      method: "POST",
      body: { accountId: kasId, direction: "keluar", amount: 0, txDate: "2026-13-01", categoryId: "x", description: "" },
    });
    expect(invalid.status).toBe(400);
    const paths = (await j(invalid)).issues.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(["direction", "amount", "txDate", "categoryId", "description"]));

    const fraction = await kasir("/api/finance/transactions", {
      method: "POST",
      body: { accountId: kasId, direction: "out", amount: 10.5, txDate: TODAY, categoryId: operasionalId, description: "Pecahan" },
    });
    expect(fraction.status).toBe(400);

    const wrongDir = await kasir("/api/finance/transactions", {
      method: "POST",
      body: { accountId: kasId, direction: "in", amount: 1000, txDate: TODAY, categoryId: operasionalId, description: "Salah arah" },
    });
    expect(wrongDir.status).toBe(400);
    expect((await j(wrongDir)).error).toMatch(/hanya untuk pengeluaran/);

    const moduleOnly = await kasir("/api/finance/transactions", {
      method: "POST",
      body: { accountId: kasId, direction: "in", amount: 1000, txDate: TODAY, categoryId: customerPaymentCatId, description: "Bayar manual" },
    });
    expect(moduleOnly.status).toBe(400);
    expect((await j(moduleOnly)).error).toMatch(/otomatis/);
  });

  it("buku kas per akun: saldo berjalan, filter, saldo awal/akhir periode", async () => {
    const lainnya = await categoryIdByName("Lainnya");
    // Dua entri tanggal lampau supaya urutan saldo jelas
    await admin("/api/finance/transactions", {
      method: "POST",
      body: { accountId: bankId, direction: "in", amount: 300_000, txDate: "2026-11-01", categoryId: lainnya, description: "Setoran awal bank" },
    });
    await admin("/api/finance/transactions", {
      method: "POST",
      body: { accountId: bankId, direction: "out", amount: 20_000, txDate: "2026-11-02", categoryId: operasionalId, description: "Biaya admin bank" },
    });
    await admin("/api/finance/transactions", {
      method: "POST",
      body: { accountId: bankId, direction: "in", amount: 5_000, txDate: "2026-11-03", categoryId: lainnya, description: "Bunga bank" },
    });

    const asc = await j(kasir(`/api/finance/transactions?accountId=${bankId}&sort=asc`));
    expect(asc.rows.map((r: { runningBalance: number }) => r.runningBalance)).toEqual([300_000, 280_000, 285_000]);
    expect(asc.openingBalance).toBe(0);
    expect(asc.closingBalance).toBe(285_000);
    expect(asc.totalIn).toBe(305_000);
    expect(asc.totalOut).toBe(20_000);

    // Periode: saldo awal = saldo sebelum tanggal awal; saldo berjalan tetap dari seluruh riwayat
    const period = await j(kasir(`/api/finance/transactions?accountId=${bankId}&from=2026-11-02&to=2026-11-02`));
    expect(period.openingBalance).toBe(300_000);
    expect(period.closingBalance).toBe(280_000);
    expect(period.rows).toHaveLength(1);
    expect(period.rows[0].runningBalance).toBe(280_000);

    const outOnly = await j(kasir(`/api/finance/transactions?accountId=${bankId}&direction=out`));
    expect(outOnly.rows.map((r: { description: string }) => r.description)).toEqual(["Biaya admin bank"]);
    const search = await j(kasir(`/api/finance/transactions?q=${encodeURIComponent("bunga")}`));
    expect(search.rows.map((r: { description: string }) => r.description)).toEqual(["Bunga bank"]);
    const byCat = await j(kasir(`/api/finance/transactions?accountId=${bankId}&categoryId=${operasionalId}`));
    expect(byCat.total).toBe(1);
    // Wildcard LIKE dicari apa adanya
    expect((await j(kasir(`/api/finance/transactions?q=${encodeURIComponent("%")}`))).total).toBe(0);

    const invalid = await kasir(`/api/finance/transactions?from=2026-12-31&to=2026-01-01&direction=x`);
    expect(invalid.status).toBe(400);
  });

  it("buku kas gabungan: saldo berjalan terakhir = total saldo semua akun", async () => {
    const all = await j(admin("/api/finance/transactions?sort=desc&pageSize=1"));
    const accounts = await j(admin("/api/finance/accounts"));
    const total = accounts.reduce((s: number, a: { balance: number }) => s + a.balance, 0);
    expect(all.rows[0].runningBalance).toBe(total);
    expect(all.closingBalance).toBe(total);
  });

  it("ubah keterangan boleh; nominal tidak bisa diubah; kasir tidak bisa mengubah", async () => {
    expect((await kasir(`/api/finance/transactions/${entryId}`, { method: "PATCH", body: { description: "Ganti" } })).status).toBe(403);
    const ok = await j(admin(`/api/finance/transactions/${entryId}`, { method: "PATCH", body: { description: "Bensin motor teknisi (PSB)" } }));
    expect(ok.description).toBe("Bensin motor teknisi (PSB)");
    const amount = await admin(`/api/finance/transactions/${entryId}`, { method: "PATCH", body: { amount: 1 } });
    expect(amount.status).toBe(400);
    const [row] = await db.select().from(cashTransactions).where(eq(cashTransactions.id, entryId));
    expect(row!.amount).toBe(50_000);
  });

  it("koreksi = baris pembalik; saldo kembali; tidak bisa dikoreksi dua kali", async () => {
    const before = await balanceOf(admin, kasId);
    expect((await kasir(`/api/finance/transactions/${entryId}/reverse`, { method: "POST", body: { reason: "Salah input" } })).status).toBe(403);
    expect((await admin(`/api/finance/transactions/${entryId}/reverse`, { method: "POST", body: { reason: "" } })).status).toBe(400);
    const res = await admin(`/api/finance/transactions/${entryId}/reverse`, { method: "POST", body: { reason: "Salah input", txDate: TODAY } });
    expect(res.status).toBe(201);
    const [rev] = (await j(res)).reversals;
    expect(rev).toMatchObject({ direction: "in", amount: 50_000, reversalOfId: entryId, accountId: kasId, categoryId: operasionalId });
    expect(await balanceOf(admin, kasId)).toBe(before + 50_000);

    // Baris asli tetap ada (tidak dihapus) dan tercatat sudah dikoreksi
    const detail = await j(admin(`/api/finance/transactions/${entryId}`));
    expect(detail.reversedById).toBe(rev.id);
    expect(detail.reversal.id).toBe(rev.id);
    expect(detail.lock.canReverse).toBe(false);
    expect((await admin(`/api/finance/transactions/${entryId}/reverse`, { method: "POST", body: { reason: "Lagi" } })).status).toBe(409);
    expect((await admin(`/api/finance/transactions/${rev.id}/reverse`, { method: "POST", body: { reason: "Balik koreksi" } })).status).toBe(409);
    // Klasifikasi baris yang sudah dikoreksi dikunci
    expect((await admin(`/api/finance/transactions/${entryId}`, { method: "PATCH", body: { txDate: "2026-12-01" } })).status).toBe(409);
  });
});

describe("transfer antar akun", () => {
  it("dua baris atomik dengan transferGroupId sama, total saldo tidak berubah", async () => {
    const kasBefore = await balanceOf(kasir, kasId);
    const bankBefore = await balanceOf(kasir, bankId);
    const res = await kasir("/api/finance/transfers", {
      method: "POST",
      body: { fromAccountId: kasId, toAccountId: bankId, amount: 200_000, txDate: TODAY },
    });
    expect(res.status).toBe(201);
    const t = await j(res);
    expect(t.out).toMatchObject({ accountId: kasId, direction: "out", amount: 200_000, transferGroupId: t.transferGroupId });
    expect(t.in).toMatchObject({ accountId: bankId, direction: "in", amount: 200_000, transferGroupId: t.transferGroupId });
    expect(t.out.description).toBe("Transfer Kas Uji Keu → Bank Uji Keu");
    const legs = await db.select().from(cashTransactions).where(eq(cashTransactions.transferGroupId, t.transferGroupId));
    expect(legs).toHaveLength(2);
    expect(legs.reduce((s, l) => s + (l.direction === "in" ? l.amount : -l.amount), 0)).toBe(0);
    expect(await balanceOf(kasir, kasId)).toBe(kasBefore - 200_000);
    expect(await balanceOf(kasir, bankId)).toBe(bankBefore + 200_000);

    const list = await j(kasir("/api/finance/transfers"));
    const row = list.rows.find((r: { transferGroupId: string }) => r.transferGroupId === t.transferGroupId);
    expect(row).toMatchObject({ fromAccountName: "Kas Uji Keu", toAccountName: "Bank Uji Keu", amount: 200_000 });

    // Kategori transfer tidak bisa diubah ke kategori lain
    expect((await admin(`/api/finance/transactions/${t.out.id}`, { method: "PATCH", body: { categoryId: operasionalId } })).status).toBe(409);
  });

  it("gagal = tidak ada baris yang tercatat (akun sama, akun tidak ada, nominal salah)", async () => {
    const count = async () => (await db.select({ id: cashTransactions.id }).from(cashTransactions)).length;
    const before = await count();
    expect((await kasir("/api/finance/transfers", { method: "POST", body: { fromAccountId: kasId, toAccountId: kasId, amount: 1000, txDate: TODAY } })).status).toBe(400);
    expect(
      (await kasir("/api/finance/transfers", { method: "POST", body: { fromAccountId: kasId, toAccountId: randomUUID(), amount: 1000, txDate: TODAY } })).status,
    ).toBe(404);
    expect((await kasir("/api/finance/transfers", { method: "POST", body: { fromAccountId: kasId, toAccountId: bankId, amount: -5, txDate: TODAY } })).status).toBe(400);
    expect(await count()).toBe(before);
  });

  it("koreksi transfer membalik kedua kaki sekaligus", async () => {
    const t = await j(admin("/api/finance/transfers", { method: "POST", body: { fromAccountId: bankId, toAccountId: kasId, amount: 30_000, txDate: TODAY } }));
    const kas = await balanceOf(admin, kasId);
    const bank = await balanceOf(admin, bankId);
    const res = await j(admin(`/api/finance/transactions/${t.in.id}/reverse`, { method: "POST", body: { reason: "Batal setor" } }));
    expect(res.reversals).toHaveLength(2);
    expect(new Set(res.reversals.map((r: { transferGroupId: string }) => r.transferGroupId)).size).toBe(1);
    expect(await balanceOf(admin, kasId)).toBe(kas - 30_000);
    expect(await balanceOf(admin, bankId)).toBe(bank + 30_000);
    expect((await admin(`/api/finance/transactions/${t.out.id}/reverse`, { method: "POST", body: { reason: "Lagi" } })).status).toBe(409);
  });
});

describe("baris pembayaran pelanggan & hasil migrasi", () => {
  let paymentTxId: string;
  let migratedId: string;

  beforeAll(async () => {
    const customerId = await makeCustomer("KEU-0001");
    const [payment] = await db
      .insert(payments)
      .values({ code: "KW-KEU-0001", customerId, amount: 150_000, method: "cash", cashAccountId: kasId, source: "cashier" })
      .returning();
    const [row] = await db
      .insert(cashTransactions)
      .values({
        accountId: kasId,
        direction: "in",
        amount: 150_000,
        txDate: TODAY,
        categoryId: customerPaymentCatId,
        description: "Pembayaran KEU-0001",
        refType: "payment",
        refId: payment!.id,
        customerId,
      })
      .returning();
    paymentTxId = row!.id;
    const [migrated] = await db
      .insert(cashTransactions)
      .values({ accountId: kasId, direction: "out", amount: 12_000, txDate: "2026-10-01", description: "Fotokopi (sheet)", needsReview: true })
      .returning();
    migratedId = migrated!.id;
  });

  it("baris pembayaran hanya-baca: tidak bisa diubah atau dikoreksi dari buku kas", async () => {
    const detail = await j(kasir(`/api/finance/transactions/${paymentTxId}`));
    expect(detail.lock).toMatchObject({ canReverse: false, canEditText: false, canEditClassification: false });
    expect(detail.link.label).toBe("Kuitansi KW-KEU-0001");
    const patch = await owner(`/api/finance/transactions/${paymentTxId}`, { method: "PATCH", body: { description: "Ubah" } });
    expect(patch.status).toBe(409);
    expect((await j(patch)).error).toMatch(/Kasir/);
    expect((await owner(`/api/finance/transactions/${paymentTxId}/reverse`, { method: "POST", body: { reason: "Coba" } })).status).toBe(409);
    const [row] = await db.select().from(cashTransactions).where(eq(cashTransactions.id, paymentTxId));
    expect(row).toMatchObject({ amount: 150_000, description: "Pembayaran KEU-0001", direction: "in" });
  });

  it("tanda perlu dicek: filter, tandai/hapus massal (admin), kasir ditolak", async () => {
    const flagged = await j(admin("/api/finance/transactions?needsReview=1"));
    expect(flagged.rows.map((r: { id: string }) => r.id)).toContain(migratedId);
    expect((await kasir("/api/finance/transactions/review", { method: "POST", body: { ids: [migratedId], needsReview: false } })).status).toBe(403);
    expect((await admin("/api/finance/transactions/review", { method: "POST", body: { ids: [], needsReview: false } })).status).toBe(400);
    const res = await j(admin("/api/finance/transactions/review", { method: "POST", body: { ids: [migratedId, paymentTxId], needsReview: false } }));
    expect(res.updated).toBe(2);
    const after = await j(admin("/api/finance/transactions?needsReview=1"));
    expect(after.rows.map((r: { id: string }) => r.id)).not.toContain(migratedId);
  });

  it("baris migrasi tanpa kategori bisa difilter & diklasifikasikan ulang", async () => {
    const none = await j(admin("/api/finance/transactions?categoryId=none"));
    expect(none.rows.map((r: { id: string }) => r.id)).toContain(migratedId);
    const updated = await j(admin(`/api/finance/transactions/${migratedId}`, { method: "PATCH", body: { categoryId: operasionalId, txDate: "2026-10-02" } }));
    expect(updated).toMatchObject({ categoryId: operasionalId, txDate: "2026-10-02", amount: 12_000 });
    // Kategori modul tidak bisa dipakai untuk klasifikasi ulang
    const kasbon = await categoryIdByKey("advance");
    expect((await admin(`/api/finance/transactions/${migratedId}`, { method: "PATCH", body: { categoryId: kasbon } })).status).toBe(400);
  });
});

describe("setoran kasir & ringkasan", () => {
  it("setoran kasir masuk ke kategori Pembayaran Pelanggan dengan refType cashier_deposit", async () => {
    const res = await kasir("/api/finance/cashier-deposits", {
      method: "POST",
      body: { cashierStaffId: kasir.staffId, accountId: kasId, amount: 40_000, txDate: TODAY },
    });
    expect(res.status).toBe(201);
    const row = await j(res);
    expect(row).toMatchObject({ refType: "cashier_deposit", staffId: kasir.staffId, categoryId: customerPaymentCatId, direction: "in" });
    expect((await teknisi("/api/finance/cashier-deposits", { method: "POST", body: { cashierStaffId: kasir.staffId, accountId: kasId, amount: 1, txDate: TODAY } })).status).toBe(403);
  });

  it("ringkasan: saldo per akun, total; info fee/kasbon hanya untuk admin", async () => {
    const forKasir = await j(kasir("/api/finance/summary?month=2026-12"));
    expect(forKasir.period).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    const kas = forKasir.accounts.find((a: { id: string }) => a.id === kasId);
    expect(kas.balance).toBe(await balanceOf(kasir, kasId));
    expect(forKasir.commissionsDue).toBeNull();
    expect(forKasir.advancesOpen).toBeNull();
    const forAdmin = await j(admin("/api/finance/summary"));
    expect(forAdmin.commissionsDue).toEqual(expect.objectContaining({ count: expect.any(Number) }));
    expect((await admin("/api/finance/summary?month=2026-13")).status).toBe(400);
  });
});

describe("lampiran bukti transaksi kas", () => {
  it("kasir boleh unggah nota; teknisi ditolak; jumlah lampiran tampil di buku kas", async () => {
    const tx = await j(
      kasir("/api/finance/transactions", {
        method: "POST",
        body: { accountId: kasId, direction: "out", amount: 15_000, txDate: TODAY, categoryId: await categoryIdByKey("purchase"), description: "Beli konektor" },
      }),
    );
    const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])], "nota.jpg", { type: "image/jpeg" });
    const res = await upload(kasir, { ownerType: "cash_transaction", ownerId: tx.id, kind: "receipt", file: jpeg });
    expect(res.status, await res.clone().text()).toBe(201);
    const denied = await upload(teknisi, { ownerType: "cash_transaction", ownerId: tx.id, kind: "receipt", file: jpeg });
    expect(denied.status).toBe(403);
    const detail = await j(kasir(`/api/finance/transactions/${tx.id}`));
    expect(detail.attachmentCount).toBe(1);
  });
});
