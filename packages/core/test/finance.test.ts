import { describe, expect, it } from "vitest";
import {
  advanceStatusFor,
  allocateDeduction,
  cashRowLinkActions,
  cashTransactionLock,
  categoryUsesStaff,
  categoryAllowsDirection,
  categoryAllowsManualEntry,
  COMMISSION_CATEGORY,
  COMMISSION_TYPES,
  DEFAULT_COMMISSION_SETTINGS,
  DeductionError,
  deductionPerCommission,
  isModuleManagedRefType,
  monthKeyRange,
  monthRange,
  planPsbCommissions,
  splitEvenly,
  SYSTEM_CASH_CATEGORIES,
  SYSTEM_CATEGORY_KEYS,
  toCsv,
} from "../src";

describe("pembagian fee PSB (splitEvenly)", () => {
  it("dibagi rata bila habis dibagi", () => {
    expect(splitEvenly(150_000, 3)).toEqual([50_000, 50_000, 50_000]);
    expect(splitEvenly(100_000, 1)).toEqual([100_000]);
  });

  it("sisa rupiah diberikan mulai teknisi pertama (ketua tim), total selalu tepat", () => {
    expect(splitEvenly(100_000, 3)).toEqual([33_334, 33_333, 33_333]);
    expect(splitEvenly(100_001, 4)).toEqual([25_001, 25_000, 25_000, 25_000]);
    expect(splitEvenly(5, 3)).toEqual([2, 2, 1]);
    for (const [total, n] of [[99_999, 7], [1, 3], [250_000, 6]] as const) {
      const parts = splitEvenly(total, n);
      expect(parts).toHaveLength(n);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
    }
  });

  it("tanpa penerima = tanpa bagian; input tidak valid ditolak", () => {
    expect(splitEvenly(100_000, 0)).toEqual([]);
    expect(() => splitEvenly(-1, 2)).toThrow();
    expect(() => splitEvenly(10.5, 2)).toThrow();
    expect(() => splitEvenly(10, 1.5)).toThrow();
  });
});

describe("rencana komisi PSB", () => {
  const settings = { psbFeePerInstall: 100_000, aeFeePerClosing: 50_000, defaultCashback: 25_000 };

  it("fee PSB dibagi ke teknisi unik, fee AE ke closing, cashback ke pelanggan bila diminta", () => {
    const plan = planPsbCommissions(settings, {
      customerId: "c1",
      technicianStaffIds: ["t1", "t2", "t1", "t3"],
      closingByStaffId: "ae1",
      cashback: true,
    });
    expect(plan).toEqual([
      { type: "psb_fee", staffId: "t1", customerId: "c1", amount: 33_334 },
      { type: "psb_fee", staffId: "t2", customerId: "c1", amount: 33_333 },
      { type: "psb_fee", staffId: "t3", customerId: "c1", amount: 33_333 },
      { type: "ae_fee", staffId: "ae1", customerId: "c1", amount: 50_000 },
      { type: "cashback", staffId: null, customerId: "c1", amount: 25_000 },
    ]);
  });

  it("nominal cashback khusus menggantikan bawaan; tanpa cashback bila tidak diminta", () => {
    const custom = planPsbCommissions(settings, { customerId: "c1", technicianStaffIds: [], closingByStaffId: null, cashback: 10_000 });
    expect(custom).toEqual([{ type: "cashback", staffId: null, customerId: "c1", amount: 10_000 }]);
    expect(planPsbCommissions(settings, { customerId: "c1", technicianStaffIds: [], closingByStaffId: null })).toEqual([]);
  });

  it("pengaturan bawaan 0: tidak ada komisi yang dicatat", () => {
    expect(
      planPsbCommissions(DEFAULT_COMMISSION_SETTINGS, { customerId: "c1", technicianStaffIds: ["t1"], closingByStaffId: "ae1", cashback: true }),
    ).toEqual([]);
  });

  it("fee lebih kecil dari jumlah teknisi: teknisi dengan bagian 0 dilewati", () => {
    const plan = planPsbCommissions({ ...settings, psbFeePerInstall: 2 }, { customerId: null, technicianStaffIds: ["a", "b", "c"], closingByStaffId: null });
    expect(plan.map((p) => [p.staffId, p.amount])).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
  });

  it("setiap jenis komisi punya kategori kas sistem", () => {
    for (const t of COMMISSION_TYPES) expect(SYSTEM_CATEGORY_KEYS).toContain(COMMISSION_CATEGORY[t]);
  });
});

describe("potongan kasbon dari fee", () => {
  const fees = [
    { id: "f1", amount: 60_000 },
    { id: "f2", amount: 40_000 },
  ];
  const debts = [
    { id: "a-lama", outstanding: 30_000 },
    { id: "a-baru", outstanding: 50_000 },
  ];

  it("kasbon tertua dilunasi dulu, fee dipotong berurutan", () => {
    expect(allocateDeduction(70_000, fees, debts)).toEqual([
      { commissionId: "f1", advanceId: "a-lama", amount: 30_000 },
      { commissionId: "f1", advanceId: "a-baru", amount: 30_000 },
      { commissionId: "f2", advanceId: "a-baru", amount: 10_000 },
    ]);
  });

  it("potongan per fee dijumlahkan", () => {
    const per = deductionPerCommission(allocateDeduction(80_000, fees, debts));
    expect(Object.fromEntries(per)).toEqual({ f1: 60_000, f2: 20_000 });
  });

  it("potongan 0 = tanpa alokasi", () => {
    expect(allocateDeduction(0, fees, debts)).toEqual([]);
  });

  it("tidak boleh melebihi total fee atau sisa kasbon", () => {
    expect(() => allocateDeduction(100_001, fees, [{ id: "a", outstanding: 500_000 }])).toThrow(DeductionError);
    expect(() => allocateDeduction(80_001, fees, debts)).toThrow(/sisa kasbon/);
    expect(() => allocateDeduction(-1, fees, debts)).toThrow(DeductionError);
  });

  it("status kasbon dari jumlah yang sudah dikembalikan", () => {
    expect(advanceStatusFor(100_000, 0)).toBe("open");
    expect(advanceStatusFor(100_000, 99_999)).toBe("open");
    expect(advanceStatusFor(100_000, 100_000)).toBe("settled");
  });
});

describe("kunci baris buku kas", () => {
  const base = { refType: null, transferGroupId: null, reversalOfId: null, reversedById: null };

  it("entri manual biasa boleh dikoreksi & diubah klasifikasinya", () => {
    expect(cashTransactionLock(base)).toEqual({ canReverse: true, canEditText: true, canEditClassification: true, reason: null });
  });

  it("baris pembayaran pelanggan & modul lain terkunci penuh", () => {
    for (const refType of ["payment", "commission_payout", "staff_advance", "advance_repayment"]) {
      const lock = cashTransactionLock({ ...base, refType });
      expect(lock.canReverse).toBe(false);
      expect(lock.canEditText).toBe(false);
      expect(lock.canEditClassification).toBe(false);
      expect(lock.reason).toBeTruthy();
      expect(isModuleManagedRefType(refType)).toBe(true);
    }
    expect(cashTransactionLock({ ...base, refType: "payment" }).reason).toMatch(/Kasir/);
  });

  it("petunjuk baris gateway_charge sesuai perilaku: pembatalan Kasir membalik otomatis, bukan koreksi manual", () => {
    const lock = cashTransactionLock({ ...base, refType: "gateway_charge" });
    expect(lock.canReverse).toBe(false);
    expect(lock.reason).toMatch(/otomatis membalik/);
    expect(lock.reason).not.toMatch(/tidak membalik|pengeluaran atau pemasukan manual/);
  });

  it("transfer & setoran kasir boleh dibalik, tapi klasifikasinya tetap", () => {
    expect(cashTransactionLock({ ...base, transferGroupId: "g" })).toMatchObject({ canReverse: true, canEditClassification: false });
    expect(cashTransactionLock({ ...base, refType: "cashier_deposit" })).toMatchObject({ canReverse: true, canEditClassification: false });
  });

  it("baris koreksi & baris yang sudah dikoreksi tidak bisa dibalik lagi", () => {
    expect(cashTransactionLock({ ...base, reversalOfId: "x" }).canReverse).toBe(false);
    expect(cashTransactionLock({ ...base, reversedById: "y" })).toMatchObject({ canReverse: false, canEditClassification: false });
  });
});

describe("kategori", () => {
  it("arah kategori", () => {
    expect(categoryAllowsDirection("both", "in")).toBe(true);
    expect(categoryAllowsDirection("in", "out")).toBe(false);
    expect(categoryAllowsDirection("out", "out")).toBe(true);
  });

  it("kategori sistem modul tidak bisa dipakai entri manual", () => {
    expect(categoryAllowsManualEntry("customer_payment")).toBe(false);
    expect(categoryAllowsManualEntry("transfer")).toBe(false);
    expect(categoryAllowsManualEntry("advance")).toBe(false);
    expect(categoryAllowsManualEntry("operational")).toBe(true);
    expect(categoryAllowsManualEntry(null)).toBe(true);
  });

  it("nama kategori sistem sesuai daftar yang disepakati", () => {
    expect(Object.values(SYSTEM_CASH_CATEGORIES).map((c) => c.name)).toEqual([
      "Pembayaran Pelanggan",
      "Fee PSB Teknisi",
      "Fee AE/Sales",
      "Cashback Pelanggan",
      "Kasbon",
      "Pengembalian Kasbon",
      "Pembelian Barang",
      "Transfer Antar Akun",
      "Operasional",
      "Voucher hotspot",
      "Biaya Payment Gateway",
      "Biaya Admin Pembayaran Online",
    ]);
  });
});

describe("periode & CSV", () => {
  it("rentang bulan", () => {
    expect(monthRange("2026-12-14")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(monthRange("2028-02-10")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthKeyRange("2027-02")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(() => monthKeyRange("2027-13")).toThrow();
  });

  it("CSV: pemisah titik koma, kutip bila perlu, cegah rumus", () => {
    const csv = toCsv([
      ["Tanggal", "Keterangan", "Nominal"],
      ["2026-12-01", 'Beli "kabel"; 2 roll', 150000],
      ["2026-12-02", "=HYPERLINK(\"x\")", -5000],
      ["2026-12-03", "+62812", null],
    ]);
    expect(csv.split("\r\n")).toEqual([
      "Tanggal;Keterangan;Nominal",
      '2026-12-01;"Beli ""kabel""; 2 roll";150000',
      "2026-12-02;\"'=HYPERLINK(\"\"x\"\")\";-5000",
      "2026-12-03;'+62812;",
    ]);
  });
});

describe("tautan baris kas lama ke pegawai (keputusan owner #68)", () => {
  const plain = { refType: null, transferGroupId: null, reversalOfId: null, reversedById: null };

  it("isian Pegawai hanya untuk kategori fee & kasbon", () => {
    for (const key of ["psb_fee", "ae_fee", "advance", "advance_repayment"]) expect(categoryUsesStaff(key), key).toBe(true);
    for (const key of ["purchase", "operational", "customer_payment", "transfer", null, undefined]) expect(categoryUsesStaff(key), String(key)).toBe(false);
  });

  it("uang keluar bisa dijadikan kasbon, uang masuk ditautkan sebagai pengembalian", () => {
    expect(cashRowLinkActions({ direction: "out", lock: cashTransactionLock(plain) })).toEqual({ makeAdvance: true, linkRepayment: false });
    expect(cashRowLinkActions({ direction: "in", lock: cashTransactionLock(plain) })).toEqual({ makeAdvance: false, linkRepayment: true });
  });

  it("baris yang dikelola modul, transfer, sudah dikoreksi atau koreksi tidak bisa ditautkan", () => {
    for (const over of [{ refType: "staff_advance" }, { refType: "payment" }, { transferGroupId: "g" }, { reversedById: "r" }, { reversalOfId: "o" }]) {
      const lock = cashTransactionLock({ ...plain, ...over });
      expect(cashRowLinkActions({ direction: "out", lock }), JSON.stringify(over)).toEqual({ makeAdvance: false, linkRepayment: false });
    }
  });
});
