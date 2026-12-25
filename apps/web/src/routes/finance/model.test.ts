import { describe, expect, it } from "vitest";
import { LEDGER_FLAG } from "../../lib/status";
import { activeLedgerFilterCount, ADVANCE_STATUS, COMMISSION_STATUS, isNarrowed, ledgerBalance } from "./model";
import { signedRupiah } from "./shared";

describe("ledgerBalance", () => {
  const list = { openingBalance: 1_000_000, totalIn: 500_000, totalOut: 200_000, closingBalance: 1_300_000 };

  it("tanpa filter penyaring: persamaan lengkap", () => {
    expect(ledgerBalance(list, false)).toEqual({ kind: "equation", opening: 1_000_000, totalIn: 500_000, totalOut: 200_000, closing: 1_300_000 });
  });

  it("dengan filter penyaring: tanpa tanda sama dengan (saldo akhir tidak ikut tersaring)", () => {
    expect(ledgerBalance(list, true).kind).toBe("filtered");
  });

  it("angka yang tidak cocok tidak pernah ditampilkan sebagai persamaan", () => {
    expect(ledgerBalance({ ...list, closingBalance: 1_299_999 }, false).kind).toBe("filtered");
  });
});

describe("filter Buku Kas", () => {
  it("akun dan tanggal tidak menyaring persamaan, kategori/arah/cari/perlu dicek menyaring", () => {
    expect(isNarrowed({})).toBe(false);
    expect(isNarrowed({ needsReview: "0" })).toBe(false);
    expect(isNarrowed({ categoryId: "none" })).toBe(true);
    expect(isNarrowed({ direction: "in" })).toBe(true);
    expect(isNarrowed({ q: "kabel" })).toBe(true);
    expect(isNarrowed({ needsReview: "1" })).toBe(true);
  });

  it("menghitung filter aktif", () => {
    expect(activeLedgerFilterCount({ page: 2, pageSize: 50 })).toBe(0);
    expect(activeLedgerFilterCount({ accountId: "a", from: "2026-12-01", needsReview: "1", q: "x" })).toBe(4);
  });
});

describe("peta status Keuangan", () => {
  it("perlu dicek peringatan, koreksi netral, status fee dan kasbon berlabel Indonesia", () => {
    expect(LEDGER_FLAG.review).toEqual({ label: "Perlu dicek", family: "warning" });
    expect(LEDGER_FLAG.correction.family).toBe("neutral");
    expect(COMMISSION_STATUS.accrued).toEqual({ label: "Belum dibayar", family: "warning" });
    expect(COMMISSION_STATUS.paid.family).toBe("success");
    expect(ADVANCE_STATUS.open).toEqual({ label: "Belum lunas", family: "warning" });
    expect(ADVANCE_STATUS.cancelled.family).toBe("neutral");
  });
});

describe("signedRupiah", () => {
  it("tanda arah, bukan warna", () => {
    expect(signedRupiah(120_000, "in")).toBe("+Rp 120.000");
    expect(signedRupiah(50_000, "out")).toBe("−Rp 50.000");
  });
});
