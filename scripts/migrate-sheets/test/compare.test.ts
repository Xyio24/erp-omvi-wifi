/** Uji logika perbandingan parallel run (murni, tanpa database). Semua data fiktif. */
import { describe, expect, it } from "vitest";
import {
  compareCash,
  compareCustomers,
  comparePayments,
  compareStock,
  defaultRange,
  normalizeKey,
  type ErpCustomer,
  type PaymentLine,
  type SheetCustomer,
} from "../src/compare/compare";
import { markdownReport } from "../src/compare/report";
import { Issues } from "../src/issues";
import type { ComparisonResult } from "../src/compare/run";

const OPTS = { today: "2026-06-15", cycleDays: 30, isolationMode: "manual" as const };

const sheetC = (code: string, cls: SheetCustomer["cls"], due: string | null): SheetCustomer => ({ code, cls, nextDueDate: due, where: `DB Pelanggan Active!X${code}` });
const erpC = (code: string, cls: ErpCustomer["cls"], due: string | null, extra: Partial<ErpCustomer> = {}): ErpCustomer => ({
  code,
  cls,
  nextDueDate: due,
  deferredUntil: null,
  lastPaymentOn: null,
  lastPaymentSource: null,
  ...extra,
});

describe("compareCustomers", () => {
  it("data sama = tanpa selisih", () => {
    const r = compareCustomers([sheetC("123111", "aktif", "2026-07-10"), sheetC("123112", "fasum", null)], [erpC("123111", "aktif", "2026-07-10"), erpC("123112", "fasum", null)], OPTS);
    expect(r.diffs).toEqual([]);
    expect(r.matched).toBe(2);
    expect(r.byStatus.aktif).toEqual({ sheet: 1, erp: 1 });
  });

  it("pelanggan hanya di salah satu sisi; pelanggan berhenti di ERP tidak dihitung hilang dari sheet", () => {
    const r = compareCustomers([sheetC("123111", "aktif", "2026-07-10")], [erpC("123113", "aktif", "2026-07-01"), erpC("123114", "berhenti", null)], OPTS);
    expect(r.diffs.map((d) => [d.kind, d.code])).toEqual([
      ["missing_in_erp", "123111"],
      ["missing_in_sheet", "123113"],
    ]);
    expect(r.erpCount).toBe(1);
  });

  it("sheet isolir tetapi ERP aktif: penyebab mode manual, penundaan, atau pembayaran di ERP", () => {
    const manual = compareCustomers([sheetC("123111", "isolir", "2026-06-10")], [erpC("123111", "aktif", "2026-06-10")], OPTS);
    expect(manual.diffs).toHaveLength(1);
    expect(manual.diffs[0]).toMatchObject({ kind: "status", sheet: "isolir", erp: "aktif" });
    expect(manual.diffs[0]!.cause).toContain("manual");

    const deferred = compareCustomers([sheetC("123111", "isolir", "2026-06-10")], [erpC("123111", "aktif", "2026-06-10", { deferredUntil: "2026-06-20" })], OPTS);
    expect(deferred.diffs[0]!.cause).toContain("ditunda");

    const paid = compareCustomers([sheetC("123111", "isolir", "2026-06-10")], [erpC("123111", "aktif", "2026-07-10")], OPTS);
    expect(paid.diffs.map((d) => d.kind)).toEqual(["status", "due_date"]);
    expect(paid.diffs[0]!.cause).toContain("Pembayaran sudah dicatat di ERP");
  });

  it("sheet aktif tetapi ERP isolir", () => {
    const r = compareCustomers([sheetC("123111", "aktif", "2026-07-10")], [erpC("123111", "isolir", "2026-06-10")], OPTS);
    expect(r.diffs.map((d) => d.kind)).toEqual(["status", "due_date"]);
    expect(r.diffs[0]!.cause).toContain("belum di ERP");
  });

  it("jatuh tempo beda: arah, kelipatan siklus, dan petunjuk pembayaran ERP", () => {
    const ahead = compareCustomers([sheetC("1", "aktif", "2026-06-20")], [erpC("1", "aktif", "2026-07-20", { lastPaymentOn: "2026-06-14", lastPaymentSource: "cashier" })], OPTS);
    expect(ahead.diffs[0]!.cause).toContain("ERP lebih jauh 30 hari");
    expect(ahead.diffs[0]!.cause).toContain("2026-06-14 (cashier)");
    expect(ahead.diffs[0]!.cause).not.toContain("bukan kelipatan");

    const behind = compareCustomers([sheetC("1", "aktif", "2026-07-20")], [erpC("1", "aktif", "2026-07-17")], OPTS);
    expect(behind.diffs[0]!.cause).toContain("Sheet lebih jauh 3 hari");
    expect(behind.diffs[0]!.cause).toContain("bukan kelipatan siklus 30");
  });

  it("jatuh tempo tidak dibandingkan untuk fasum, menunggu pasang, atau bila salah satunya kosong", () => {
    const r = compareCustomers(
      [sheetC("1", "fasum", null), sheetC("2", "menunggu_pasang", "2026-06-30"), sheetC("3", "aktif", null)],
      [erpC("1", "fasum", "2026-01-01"), erpC("2", "menunggu_pasang", "2026-07-30"), erpC("3", "aktif", "2026-07-01")],
      OPTS,
    );
    expect(r.diffs).toEqual([]);
  });

  it("fasum vs aktif, menunggu pasang vs aktif, dan berhenti di ERP", () => {
    const r = compareCustomers(
      [sheetC("1", "fasum", null), sheetC("2", "menunggu_pasang", "2026-06-30"), sheetC("3", "aktif", "2026-07-01")],
      [erpC("1", "aktif", "2026-07-01"), erpC("2", "aktif", "2026-07-30"), erpC("3", "berhenti", null)],
      OPTS,
    );
    const causes = Object.fromEntries(r.diffs.filter((d) => d.kind === "status").map((d) => [d.code, d.cause]));
    expect(causes["1"]).toContain("fasum");
    expect(causes["2"]).toContain("WO PSB sudah divalidasi");
    expect(causes["3"]).toContain("dihentikan");
  });
});

const pay = (customerCode: string, paidOn: string, amount: number, ref = "cashier", extra: Partial<PaymentLine> = {}): PaymentLine => ({ customerCode, paidOn, amount, account: "Kas Tunai", ref, ...extra });
const RANGE = { from: "2026-06-08", to: "2026-06-14" };

describe("comparePayments", () => {
  it("pembayaran sama (tanggal selisih 1 hari) dianggap cocok; di luar periode diabaikan", () => {
    const r = comparePayments(
      [pay("1", "2026-06-10", 150000, "LOG Payment baris 9"), pay("2", "2026-05-01", 99000)],
      [pay("1", "2026-06-11", 150000), pay("3", "2026-06-20", 99000)],
      RANGE,
      new Set(["1", "2", "3"]),
    );
    expect(r.diffs).toEqual([]);
    expect(r.matched).toBe(1);
    expect(r.sheet).toEqual({ count: 1, total: 150000 });
    expect(r.erp).toEqual({ count: 1, total: 150000 });
  });

  it("hanya di sheet, hanya di ERP, dan nominal beda, lengkap dengan penyebab", () => {
    const r = comparePayments(
      [pay("1", "2026-06-09", 150000, "LOG Payment baris 9"), pay("2", "2026-06-10", 200000, "LOG Payment baris 10"), pay("9", "2026-06-12", 100000, "LOG Payment baris 11")],
      [pay("2", "2026-06-10", 180000, "cashier", { normalAmount: 200000 }), pay("3", "2026-06-12", 120000, "gateway"), pay("4", "2026-06-13", 120000, "psb")],
      RANGE,
      new Set(["1", "2", "3", "4"]),
    );
    const byKey = Object.fromEntries(r.diffs.map((d) => [`${d.kind}:${d.customerCode}`, d]));
    expect(byKey["sheet_only:1"]!.cause).toContain("belum dicatat di ERP");
    expect(byKey["sheet_only:9"]!.cause).toContain("tidak ada di ERP");
    expect(byKey["amount:2"]!.cause).toContain("lebih kecil 20000");
    expect(byKey["amount:2"]!.cause).toContain("nominal diisi manual");
    expect(byKey["erp_only:3"]!.cause).toContain("payment gateway");
    expect(byKey["erp_only:4"]!.cause).toContain("PSB");
    expect(r.diffs).toHaveLength(5);
  });

  it("dua pembayaran sama nominal pada satu pelanggan dicocokkan satu-satu", () => {
    const r = comparePayments([pay("1", "2026-06-09", 100000), pay("1", "2026-06-10", 100000)], [pay("1", "2026-06-09", 100000)], RANGE, new Set(["1"]));
    expect(r.matched).toBe(1);
    expect(r.diffs.map((d) => d.kind)).toEqual(["sheet_only"]);
  });
});

describe("comparePayments di tepi periode", () => {
  it("pasangan di tepi periode (sheet di batas akhir, ERP sehari sesudahnya) tetap cocok", () => {
    const r = comparePayments([pay("1", "2026-06-14", 100000)], [pay("1", "2026-06-15", 100000)], RANGE, new Set(["1"]));
    expect(r.diffs).toEqual([]);
    expect(r.matched).toBe(1);
    expect(r.sheet.count).toBe(1);
    expect(r.erp.count).toBe(0);
  });

  it("pasangan di tepi awal (ERP sebelum periode, sheet di batas awal) cocok; baris luar periode tanpa pasangan tidak dilaporkan", () => {
    const r = comparePayments(
      [pay("1", "2026-06-08", 100000), pay("2", "2026-06-06", 50000)],
      [pay("1", "2026-06-07", 100000), pay("3", "2026-06-16", 70000)],
      RANGE,
      new Set(["1", "2", "3"]),
    );
    expect(r.diffs).toEqual([]);
    expect(r.matched).toBe(1);
  });
});

describe("compareCash", () => {
  it("total sama dan selisih per akun beserta penyebab", () => {
    const r = compareCash(
      [
        { account: "Kas Tunai", totalIn: 300000, totalOut: 50000 },
        { account: "Rekening BRI", totalIn: 250000, totalOut: 25000 },
        { account: "DANA", totalIn: 10000, totalOut: 0 },
      ],
      [
        { account: "Kas Tunai", totalIn: 300000, totalOut: 50000 },
        { account: "Rekening BRI", totalIn: 250000, totalOut: 40000 },
        { account: "OVO", totalIn: 5000, totalOut: 0 },
      ],
      RANGE,
    );
    expect(r.accounts.find((a) => a.account === "Kas Tunai")!.same).toBe(true);
    const by = Object.fromEntries(r.diffs.map((d) => [d.account, d]));
    expect(Object.keys(by).sort()).toEqual(["DANA", "OVO", "Rekening BRI"]);
    expect(by["Rekening BRI"]!.cause).toContain("uang keluar di ERP lebih besar 15000");
    expect(by["DANA"]!.cause).toContain("hanya ada di LOG UANG");
    expect(by["OVO"]!.cause).toContain("hanya ada di ERP");
    expect(by["Rekening BRI"]!.erp).toEqual({ totalIn: 250000, totalOut: 40000, net: 210000 });
  });
});

describe("compareStock", () => {
  const item = (name: string, brand: string | null, qty: number) => ({ key: normalizeKey(name, brand), name, brand, qty });

  it("barang: jumlah beda, hilang di salah satu sisi, jumlah kosong di sheet dilewati", () => {
    const r = compareStock(
      [item("Kabel Dropcore", "Contoh", 10), item("Patchcord", null, 5), { ...item("Konektor", null, 0), qty: null }, item("Barang Baru", null, 1)],
      [item("kabel  dropcore", "contoh", 8), item("Patchcord", null, 7), item("Konektor", null, 3), item("Barang Hanya ERP", null, 2)],
      [],
      [],
    );
    const by = Object.fromEntries(r.items.diffs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(by["qty:Kabel Dropcore"]).toMatchObject({ sheetQty: 10, erpQty: 8 });
    expect(by["qty:Kabel Dropcore"]!.cause).toContain("lebih sedikit 2");
    expect(by["qty:Patchcord"]!.cause).toContain("lebih banyak 2");
    expect(by["missing_in_erp:Barang Baru"]).toBeDefined();
    expect(by["missing_in_sheet:Barang Hanya ERP"]).toBeDefined();
    expect(Object.keys(by)).toHaveLength(4);
    expect(r.items.matched).toBe(3);
  });

  it("ONT: status beda dan SN hilang (tanpa membedakan huruf besar/kecil)", () => {
    const r = compareStock(
      [],
      [],
      [
        { sn: "ZTEG00000001", status: "stock" },
        { sn: "ZTEG00000002", status: "installed" },
        { sn: "ZTEG00000003", status: "stock" },
      ],
      [
        { sn: "zteg00000001", status: "installed" },
        { sn: "ZTEG00000002", status: "installed" },
        { sn: "ZTEG00000004", status: "stock" },
      ],
    );
    expect(r.onts.matched).toBe(2);
    expect(r.onts.diffs.map((d) => `${d.kind}:${d.sn}`)).toEqual(["status:ZTEG00000001", "missing_in_erp:ZTEG00000003", "missing_in_sheet:ZTEG00000004"]);
    expect(r.onts.diffs[0]!.cause).toContain("sudah dipasang di ERP");
    expect(r.onts.byStatus.stock).toEqual({ sheet: 2, erp: 1 });
  });
});

describe("defaultRange & laporan", () => {
  it("7 hari terakhir termasuk hari ini", () => {
    expect(defaultRange("2026-06-15")).toEqual({ from: "2026-06-09", to: "2026-06-15" });
  });

  it("laporan markdown memuat ringkasan, selisih, penyebab, dan bagian yang dilewati", () => {
    const customers = compareCustomers([sheetC("123111", "isolir", "2026-06-10")], [erpC("123111", "aktif", "2026-06-10")], OPTS);
    const result: ComparisonResult = {
      today: "2026-06-15",
      range: RANGE,
      erpSettings: { cycleDays: 30, isolationMode: "manual" },
      customers: { status: "ok", data: customers, issues: new Issues(), files: ["database-uji.xlsx"] },
      payments: { status: "skipped", reason: "Export tidak ditemukan" },
      cash: { status: "skipped", reason: "Export tidak ditemukan" },
      stock: { status: "skipped", reason: "Export tidak ditemukan" },
    };
    const md = markdownReport(result, { generatedAt: new Date("2026-06-15T01:00:00Z") });
    expect(md).toContain("# Perbandingan parallel run");
    expect(md).toContain("| 123111 | Status beda | isolir | aktif |");
    expect(md).toContain("Kemungkinan penyebab");
    expect(md).toContain("Dilewati: Export tidak ditemukan.");
    expect(md).toContain("Total 1 selisih.");
  });
});
