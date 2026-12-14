import { describe, expect, it } from "vitest";
import {
  assertAmountOverride,
  daysOverdue,
  documentPeriod,
  formatPaymentCode,
  MAX_PAYMENT_PERIODS,
  paymentBlockedReason,
  paymentCounterKey,
  planPayment,
  terbilang,
  terbilangRupiah,
  voidBlockedReason,
  type PaymentPlanInput,
  type VoidCheckInput,
} from "../src";

const base: PaymentPlanInput = {
  status: "active",
  isFasum: false,
  previousDueDate: "2026-12-20",
  paymentDate: "2026-12-14",
  periods: 1,
  unitPrice: 120_000,
  cycleDays: 30,
};

describe("nomor kuitansi KW-<YYMM>-<NNNN>", () => {
  it("periode dokumen dari tanggal lokal", () => {
    expect(documentPeriod("2026-12-14")).toBe("2612");
    expect(documentPeriod("2027-01-01")).toBe("2701");
    expect(paymentCounterKey("2026-12-31")).toBe("KW-2612");
  });

  it("nomor urut minimal 4 digit, lebih dari 9999 tetap tercetak", () => {
    expect(formatPaymentCode("2026-12-14", 1)).toBe("KW-2612-0001");
    expect(formatPaymentCode("2026-12-14", 123)).toBe("KW-2612-0123");
    expect(formatPaymentCode("2026-12-14", 12345)).toBe("KW-2612-12345");
    expect(() => formatPaymentCode("2026-12-14", 0)).toThrow();
  });
});

describe("rencana pembayaran (prabayar bergulir)", () => {
  it("AKTIF: diperpanjang dari jatuh tempo lama", () => {
    expect(planPayment(base)).toEqual({
      periods: 1,
      unitPrice: 120_000,
      amount: 120_000,
      previousDueDate: "2026-12-20",
      periodStart: "2026-12-20",
      periodEnd: "2027-01-19",
      restartedFromPayment: false,
      wasIsolated: false,
    });
  });

  it("ISOLIR: dihitung dari tanggal bayar", () => {
    const p = planPayment({ ...base, status: "isolated", previousDueDate: "2026-11-01" });
    expect(p).toMatchObject({ periodStart: "2026-12-14", periodEnd: "2027-01-13", restartedFromPayment: true, wasIsolated: true });
    expect(p.previousDueDate).toBe("2026-11-01");
  });

  it("ISOLIR walau jatuh tempo lama masih di depan (isolir manual) tetap dari tanggal bayar", () => {
    const p = planPayment({ ...base, status: "isolated", previousDueDate: "2026-12-30" });
    expect(p.periodStart).toBe("2026-12-14");
    expect(p.periodEnd).toBe("2027-01-13");
  });

  it("AKTIF tapi jatuh tempo sudah lewat (belum diisolir): dari tanggal bayar seperti sheet", () => {
    const p = planPayment({ ...base, previousDueDate: "2026-12-10" });
    expect(p).toMatchObject({ periodStart: "2026-12-14", periodEnd: "2027-01-13", restartedFromPayment: true, wasIsolated: false });
  });

  it("beberapa periode sekaligus: nominal & jatuh tempo berlipat", () => {
    const p = planPayment({ ...base, periods: 3 });
    expect(p.amount).toBe(360_000);
    expect(p.periodEnd).toBe("2027-03-20");
  });

  it("siklus hari mengikuti pengaturan", () => {
    expect(planPayment({ ...base, cycleDays: 31 }).periodEnd).toBe("2027-01-20");
  });

  it("fasum, berhenti, ditangguhkan & menunggu pasang ditolak", () => {
    expect(() => planPayment({ ...base, isFasum: true })).toThrow("fasum");
    expect(() => planPayment({ ...base, status: "terminated" })).toThrow("berhenti");
    expect(() => planPayment({ ...base, status: "suspended" })).toThrow("Ditangguhkan");
    expect(() => planPayment({ ...base, status: "pending_install", previousDueDate: null })).toThrow("Menunggu pasang");
  });

  it("PSB boleh membayar layanan yang masih menunggu pasang", () => {
    const p = planPayment({ ...base, status: "pending_install", previousDueDate: null, allowPendingInstall: true });
    expect(p).toMatchObject({ periodStart: "2026-12-14", periodEnd: "2027-01-13", wasIsolated: false });
  });

  it("periode 1..12 dan harga paket wajib", () => {
    expect(() => planPayment({ ...base, periods: 0 })).toThrow("periode");
    expect(() => planPayment({ ...base, periods: MAX_PAYMENT_PERIODS + 1 })).toThrow("periode");
    expect(() => planPayment({ ...base, periods: 1.5 })).toThrow("periode");
    expect(() => planPayment({ ...base, unitPrice: 0 })).toThrow("Harga paket");
  });

  it("alasan blokir untuk tampilan kasir", () => {
    expect(paymentBlockedReason({ status: "active", isFasum: false })).toBeNull();
    expect(paymentBlockedReason({ status: "isolated", isFasum: false })).toBeNull();
    expect(paymentBlockedReason({ status: "active", isFasum: true })).toMatch(/fasum/);
  });
});

describe("nominal manual & keterlambatan", () => {
  it("nominal manual wajib bilangan bulat positif dengan alasan", () => {
    expect(() => assertAmountOverride(100_000, "Diskon promo")).not.toThrow();
    expect(() => assertAmountOverride(0, "x")).toThrow();
    expect(() => assertAmountOverride(10.5, "x")).toThrow();
    expect(() => assertAmountOverride(100_000, "  ")).toThrow("Alasan");
  });

  it("hari terlambat dihitung dari jatuh tempo", () => {
    expect(daysOverdue("2026-12-10", "2026-12-14")).toBe(4);
    expect(daysOverdue("2026-12-14", "2026-12-14")).toBe(0);
    expect(daysOverdue("2026-12-20", "2026-12-14")).toBe(0);
    expect(daysOverdue(null, "2026-12-14")).toBeNull();
  });
});

describe("pembatalan pembayaran", () => {
  const payment: VoidCheckInput["payment"] = {
    id: "p2",
    code: "KW-2612-0002",
    source: "cashier",
    subscriptionId: "s1",
    voidedAt: null,
    periodEnd: "2027-01-19",
  };
  const ok: VoidCheckInput = { payment, latest: { id: "p2", code: "KW-2612-0002" }, currentDueDate: "2027-01-19" };

  it("pembayaran terakhir dengan jatuh tempo yang belum berubah boleh dibatalkan", () => {
    expect(voidBlockedReason(ok)).toBeNull();
  });

  it("hanya pembayaran terakhir", () => {
    expect(voidBlockedReason({ ...ok, latest: { id: "p3", code: "KW-2612-0003" } })).toMatch(/terakhir.*KW-2612-0003/);
  });

  it("sudah batal, hasil migrasi, atau jatuh tempo sudah berubah ditolak", () => {
    expect(voidBlockedReason({ ...ok, payment: { ...payment, voidedAt: new Date() } })).toMatch(/sudah dibatalkan/);
    expect(voidBlockedReason({ ...ok, payment: { ...payment, source: "migration" } })).toMatch(/migrasi/);
    expect(voidBlockedReason({ ...ok, payment: { ...payment, subscriptionId: null } })).toMatch(/layanan/);
    expect(voidBlockedReason({ ...ok, currentDueDate: "2027-02-01" })).toMatch(/berubah/);
  });
});

describe("terbilang (kuitansi)", () => {
  it("angka ke kata bahasa Indonesia", () => {
    expect(terbilang(0)).toBe("nol");
    expect(terbilang(11)).toBe("sebelas");
    expect(terbilang(15)).toBe("lima belas");
    expect(terbilang(100)).toBe("seratus");
    expect(terbilang(1000)).toBe("seribu");
    expect(terbilang(1_500)).toBe("seribu lima ratus");
    expect(terbilang(120_000)).toBe("seratus dua puluh ribu");
    expect(terbilang(175_000)).toBe("seratus tujuh puluh lima ribu");
    expect(terbilang(1_250_000)).toBe("satu juta dua ratus lima puluh ribu");
    expect(terbilang(2_000_001)).toBe("dua juta satu");
    expect(terbilang(111_111)).toBe("seratus sebelas ribu seratus sebelas");
  });

  it("rupiah dengan huruf besar di awal", () => {
    expect(terbilangRupiah(360_000)).toBe("Tiga ratus enam puluh ribu rupiah");
  });
});
