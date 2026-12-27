import { describe, expect, it } from "vitest";
import { extractPayments } from "../src/payments/extract";
import { Issues } from "../src/issues";
import { FINANCE_TODAY, paymentRow, paymentWorkbook, type PaymentFixtureOptions } from "../src/testing/finance-fixtures";
import { sheetTime } from "../src/testing/fixtures";

function extract(opts?: PaymentFixtureOptions) {
  const issues = new Issues();
  const plan = extractPayments(paymentWorkbook(opts), issues, { today: FINANCE_TODAY });
  const issueAt = (at: string) => issues.list.filter((i) => i.at === at);
  return { plan, issues, issueAt, byCode: (code: string) => plan.payments.find((p) => p.code === code)! };
}

describe("ekstraksi pembayaran (LOG Payment)", () => {
  it("baris sah terbaca; baris ganda, nominal rusak & ID bukan angka dilewati dengan peringatan", () => {
    const { plan, issues, issueAt } = extract();
    expect(issues.hasErrors).toBe(false);
    expect(plan.payments.map((p) => p.code)).toEqual(["MIG-123111-20260610", "MIG-123112-20260515", "MIG-123131-20260601", "MIG-999991-20260301"]);
    expect(plan.counts).toEqual({ rows: 7, skipped: 3 });
    expect(plan.totals).toEqual({ amount: 640000, cash: 390000, transfer: 250000 });
    expect(issueAt("LOG Payment!B13")[0]).toMatchObject({ severity: "warning", message: expect.stringMatching(/Baris ganda dengan LOG Payment!B9/) });
    expect(issueAt("LOG Payment!H14")[0]).toMatchObject({ severity: "warning", message: expect.stringMatching(/Nominal .* tidak valid/) });
    expect(issueAt("LOG Payment!B15")[0]).toMatchObject({ severity: "warning", message: expect.stringMatching(/bukan angka/) });
  });

  it("waktu bayar = WIB, periode = Payment Before + 30 hari, metode & akun dari kolom konfirmasi", () => {
    const { byCode } = extract();
    const cash = byCode("MIG-123111-20260610");
    expect(cash).toMatchObject({
      customerCode: "123111",
      paidOn: "2026-06-10",
      periodStart: "2026-06-10",
      periodEnd: "2026-07-10",
      amount: 150000,
      method: "cash",
      account: { name: "Kas Tunai", type: "cash" },
      proofDate: null,
      cashierLabel: "Kasir Contoh",
      firstPayment: false,
      row: 9,
    });
    expect(cash.paidAt.toISOString()).toBe("2026-06-10T02:00:00.000Z");
    expect(byCode("MIG-123112-20260515")).toMatchObject({
      method: "transfer",
      account: { name: "Rekening BRI", type: "bank" },
      proofDate: "2026-05-15",
      periodStart: "2026-05-15",
      periodEnd: "2026-06-14",
    });
  });

  it("akhir periode mengikuti siklus tagihan dari pengaturan (cycleDays)", () => {
    const issues = new Issues();
    const plan = extractPayments(paymentWorkbook(), issues, { today: FINANCE_TODAY, cycleDays: 31 });
    expect(plan.payments.find((p) => p.code === "MIG-123111-20260610")).toMatchObject({ periodStart: "2026-06-10", periodEnd: "2026-07-11" });
  });

  it("pembayaran PSB tanpa Payment Before: periode dari tanggal bayar; nominal teks 'Rp' terbaca", () => {
    expect(extract().byCode("MIG-123131-20260601")).toMatchObject({
      amount: 120000,
      firstPayment: true,
      periodStart: "2026-06-01",
      periodEnd: "2026-07-01",
    });
  });

  it("kode kuitansi unik & deterministik; pembayaran kedua di hari yang sama diberi akhiran", () => {
    const { plan, issueAt } = extract({ extra: [paymentRow(123111, "2026-06-10T15:00:00", 50000)] });
    const codes = plan.payments.map((p) => p.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toContain("MIG-123111-20260610-2");
    expect(issueAt("LOG Payment!B16")[0]).toMatchObject({ severity: "info" });
    // dijalankan ulang = kode yang sama
    expect(extract({ extra: [paymentRow(123111, "2026-06-10T15:00:00", 50000)] }).plan.payments.map((p) => p.code)).toEqual(codes);
  });

  it("metode tidak dikenali -> peringatan; tanpa bukti transfer dianggap tunai", () => {
    const { plan, issueAt } = extract({ rows: [paymentRow(123111, "2026-06-10T09:00:00", 100000, { E: "Pak Contoh" })] });
    expect(plan.payments[0]).toMatchObject({ method: "cash", account: null });
    expect(issueAt("LOG Payment!E9")[0]).toMatchObject({ severity: "warning" });
    const withProof = extract({ rows: [paymentRow(123111, "2026-06-10T09:00:00", 100000, { E: "Pak Contoh", G: sheetTime("2026-06-10T00:00:00") })] });
    expect(withProof.plan.payments[0]).toMatchObject({ method: "transfer", account: null });
  });

  it("tanggal bayar di masa depan & Payment Before janggal diperingatkan", () => {
    const { issueAt } = extract({
      rows: [
        paymentRow(123111, "2028-06-10T09:00:00", 100000),
        paymentRow(123112, "2026-06-10T09:00:00", 100000, { D: sheetTime("2022-01-01T00:00:00") }),
        paymentRow(123121, "2026-06-10T09:00:00", 100000, { D: "besok" }),
      ],
    });
    expect(issueAt("LOG Payment!C9")[0]?.message).toMatch(/masa depan/);
    expect(issueAt("LOG Payment!D10")[0]?.message).toMatch(/terlalu jauh/);
    expect(issueAt("LOG Payment!D11")[0]?.message).toMatch(/tidak terbaca/);
  });

  it("struktur kolom berubah -> berhenti", () => {
    const book = paymentWorkbook();
    book.sheets.get("LOG Payment")![6]![7] = "Kolom Baru"; // H7
    expect(() => extractPayments(book, new Issues(), { today: FINANCE_TODAY })).toThrow(/Struktur LOG Payment berubah/);
  });
});
