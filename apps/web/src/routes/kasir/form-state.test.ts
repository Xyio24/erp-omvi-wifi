import { describe, expect, it } from "vitest";
import { type PaymentFormState, paymentBlockedReason } from "./form-state";

const ready: PaymentFormState = {
  payable: true,
  hasPreview: true,
  previewStale: false,
  accountId: "acc-1",
  method: "cash",
  proofDate: "",
  today: "2026-12-10",
  override: false,
  manualAmount: null,
  amountReason: "",
};

describe("kasir: alasan tombol Proses nonaktif", () => {
  it("siap diproses tanpa alasan", () => {
    expect(paymentBlockedReason(ready)).toBeNull();
  });

  it("pratinjau lama (jumlah periode baru belum dihitung) menahan Proses", () => {
    expect(paymentBlockedReason({ ...ready, previewStale: true })).toMatch(/dihitung ulang/);
    expect(paymentBlockedReason({ ...ready, hasPreview: false })).toMatch(/perhitungan total/);
  });

  it("akun kas wajib, kalimatnya mengikuti metode", () => {
    expect(paymentBlockedReason({ ...ready, accountId: "" })).toBe("Pilih akun di Masuk ke kas.");
    expect(paymentBlockedReason({ ...ready, accountId: "", method: "transfer" })).toBe("Pilih akun di Rekening tujuan.");
  });

  it("transfer butuh tanggal bukti yang tidak melewati hari ini", () => {
    expect(paymentBlockedReason({ ...ready, method: "transfer" })).toMatch(/tanggal bukti/i);
    expect(paymentBlockedReason({ ...ready, method: "transfer", proofDate: "2026-12-11" })).toMatch(/setelah hari ini/);
    expect(paymentBlockedReason({ ...ready, method: "transfer", proofDate: "2026-12-10" })).toBeNull();
  });

  it("nominal manual butuh angka dan alasan", () => {
    expect(paymentBlockedReason({ ...ready, override: true })).toBe("Isi nominal manual.");
    expect(paymentBlockedReason({ ...ready, override: true, manualAmount: 100000, amountReason: "  " })).toBe("Isi alasan nominal manual.");
    expect(paymentBlockedReason({ ...ready, override: true, manualAmount: 100000, amountReason: "Diskon" })).toBeNull();
  });

  it("layanan yang tidak bisa dibayar tidak menampilkan alasan (kartu sendiri menjelaskan)", () => {
    expect(paymentBlockedReason({ ...ready, payable: false })).toBeNull();
  });
});
