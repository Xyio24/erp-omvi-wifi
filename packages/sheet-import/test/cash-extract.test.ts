import { describe, expect, it } from "vitest";
import { checkImportedTotals, totalsByAccount, extractCash, type PlannedCashRow } from "../src/cash/extract";
import { consoleSummary, markdownReport } from "../src/cash/report";
import { Issues } from "../src/issues";
import { cashWorkbook, FINANCE_TODAY, type CashFixtureOptions } from "../src/testing/finance-fixtures";

function extract(opts?: CashFixtureOptions) {
  const issues = new Issues();
  const plan = extractCash(cashWorkbook(opts), issues, { today: FINANCE_TODAY });
  const at = (cellAddr: string) => plan.rows.find((r) => r.at === cellAddr) as PlannedCashRow;
  const issueAt = (a: string) => issues.list.filter((i) => i.at === a);
  return { plan, issues, at, issueAt };
}

describe("ekstraksi buku kas (CASH & TRANSFER)", () => {
  it("semua baris terbaca dengan akun, arah, tanggal & nominal", () => {
    const { plan, issues, at } = extract();
    expect(issues.hasErrors).toBe(false);
    expect(plan.rows).toHaveLength(11);
    expect(at("CASH!B6")).toMatchObject({
      tab: "CASH",
      row: 6,
      direction: "in",
      account: { name: "Kas Tunai", type: "cash" },
      amount: 150000,
      txDate: "2026-06-10",
      description: "Payment 123111",
      category: { key: "payment", matched: true },
      person: { name: null, codes: ["123111"] },
    });
    expect(at("CASH!G6")).toMatchObject({ direction: "out", amount: 30000, txDate: "2026-06-11", category: { key: "psb_fee" } });
    expect(at("CASH!G7").category.key).toBe("purchase");
    expect(at("TRANSFER!B6")).toMatchObject({ direction: "in", account: { name: "Rekening BRI", type: "bank" }, counterparty: "Pelanggan", txDate: "2026-05-15" });
    expect(at("TRANSFER!I6")).toMatchObject({ direction: "out", account: { name: "Rekening BRI" }, counterparty: "Sales Contoh", category: { key: "ae_fee" } });
  });

  it("total sheet vs total baris per tab dan per akun cocok persis", () => {
    const { plan } = extract();
    const cash = plan.tabs.find((t) => t.tab === "CASH")!;
    expect(cash).toMatchObject({ totalCell: "CASH!C2", sheetTotal: 420000 - 150000, sumIn: 420000, sumOut: 150000 });
    const transfer = plan.tabs.find((t) => t.tab === "TRANSFER")!;
    expect(transfer).toMatchObject({ totalCell: "TRANSFER!C2", sheetTotal: 325000, sumIn: 350000, sumOut: 25000 });
    expect(plan.grand).toEqual({ net: 595000, totalIn: 770000, totalOut: 175000 });
    // nominal teks diimpor tetapi tidak ikut dijumlah sheet
    expect(cash.textIn).toBe(75000);
    expect(totalsByAccount(plan.rows)).toEqual([
      { account: { name: "Kas Tunai", type: "cash" }, rows: 8, totalIn: 495000, totalOut: 150000 },
      { account: { name: "Rekening BRI", type: "bank" }, rows: 3, totalIn: 350000, totalOut: 25000 },
    ]);
  });

  it("tanggal masa depan (2028) ditandai perlu ditinjau; baris sesudahnya tidak ikut ditandai", () => {
    const { at, issueAt } = extract();
    expect(at("CASH!B9").reviewReasons.join(";")).toMatch(/masa depan/);
    expect(issueAt("CASH!C9")[0]).toMatchObject({ severity: "warning", message: expect.stringMatching(/mencurigakan/) });
    expect(at("CASH!B10").reviewReasons).toEqual(["nominal berupa teks di sheet"]);
    expect(at("CASH!B6").reviewReasons).toEqual([]);
  });

  it("nominal teks diimpor dengan peringatan; keterangan tak dikenali -> kategori Lainnya + tinjau", () => {
    const { at, issueAt } = extract();
    expect(at("CASH!B10")).toMatchObject({ amount: 75000, amountFromText: true });
    expect(issueAt("CASH!B10")[0]?.severity).toBe("warning");
    expect(at("CASH!B8").reviewReasons).toEqual([]); // "Payment tanpa nama jelas" tetap kategori payment
    const unknown = extract({ cashIn: [[1000, "1/Juni/2026", "zzz"]], cashOut: [], transferIn: [], transferOut: [] });
    expect(unknown.at("CASH!B6")).toMatchObject({ category: { key: "other", matched: false } });
    expect(unknown.at("CASH!B6").reviewReasons).toContain("kategori tidak dikenali");
  });

  it("transfer antar akun dipasangkan (tanggal + nominal sama, akun berbeda)", () => {
    const { at } = extract();
    expect(at("CASH!G8")).toMatchObject({ category: { key: "transfer" }, transferPair: "TRANSFER!B7" });
    expect(at("TRANSFER!B7")).toMatchObject({ category: { key: "transfer" }, transferPair: "CASH!G8" });
    const lonely = extract({ cashIn: [], cashOut: [[100000, "12/Juni/2026", "Setor ke bank"]], transferIn: [], transferOut: [] });
    expect(lonely.at("CASH!G6").reviewReasons.join(";")).toMatch(/tanpa pasangan/);
  });

  it("tanggal berbagai format: serial, Date, singkatan bulan", () => {
    const { plan } = extract({
      cashIn: [[1000, 46262, "Payment a"], [2000, new Date("2026-08-29T10:00:00Z"), "Payment b"], [3000, "30 Agt 2026", "Payment c"]],
      cashOut: [],
      transferIn: [],
      transferOut: [],
    });
    // semua setelah hari ini (2026-06-15) -> ditandai, tetapi tanggalnya terbaca benar
    expect(plan.rows.map((r) => r.txDate)).toEqual(["2026-08-28", "2026-08-29", "2026-08-30"]);
  });

  it("tanggal tidak terbaca memakai tanggal baris terdekat + tinjau; tanpa tanggal sama sekali = error", () => {
    const { at, issueAt, issues } = extract({
      cashIn: [[1000, "1/Juni/2026", "Payment a"], [2000, "besok", "Payment b"]],
      cashOut: [],
      transferIn: [],
      transferOut: [],
    });
    expect(at("CASH!B7")).toMatchObject({ txDate: "2026-06-01" });
    expect(at("CASH!B7").reviewReasons.join(";")).toMatch(/tanggal tidak terbaca/);
    expect(issueAt("CASH!C7")[0]?.severity).toBe("warning");
    expect(issues.hasErrors).toBe(false);
    const none = extract({ cashIn: [[1000, null, "Payment a"]], cashOut: [], transferIn: [], transferOut: [] });
    expect(none.issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "CASH!C6" }));
  });

  it("nominal kosong, 0 & negatif", () => {
    const { plan, at, issueAt } = extract({
      cashIn: [[null, "1/Juni/2026", "Payment kosong"], [0, "1/Juni/2026", "Payment nol"], [-5000, "2/Juni/2026", "Koreksi"], ["abc", "2/Juni/2026", "Payment rusak"]],
      cashOut: [],
      transferIn: [],
      transferOut: [],
      totals: { CASH: -5000, GRAND_NET: -5000, GRAND_IN: -5000, GRAND_OUT: 0 },
    });
    expect(plan.rows).toHaveLength(1);
    expect(at("CASH!B8")).toMatchObject({ direction: "out", amount: 5000 }); // negatif di kolom masuk -> keluar
    expect(at("CASH!B8").reviewReasons).toContain("nominal negatif");
    expect(issueAt("CASH!B6")[0]?.severity).toBe("warning");
    expect(issueAt("CASH!B7")[0]?.severity).toBe("info");
    expect(issueAt("CASH!B9")[0]?.message).toMatch(/tidak terbaca/);
  });

  describe("total sheet harus sama persis", () => {
    it("selisih total tab CASH = error", () => {
      const { issues } = extract({ totals: { CASH: 1 } });
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "CASH!C2", message: expect.stringMatching(/Total tab CASH di sheet 1, hasil penjumlahan baris 270000/) }));
    });
    it("selisih total TRANSFER dan TOTAL UANG = error", () => {
      const { issues } = extract({ totals: { TRANSFER: 5, GRAND_NET: 1, GRAND_IN: 2, GRAND_OUT: 3 } });
      const errors = issues.list.filter((i) => i.severity === "error").map((i) => i.at);
      expect(errors).toEqual(["TRANSFER!C2", "TOTAL UANG!A2", "TOTAL UANG!C2", "TOTAL UANG!E2"]);
    });
    it("tab hilang = error; struktur kolom berubah = berhenti", () => {
      const book = cashWorkbook();
      book.sheets.delete("TRANSFER");
      const issues = new Issues();
      extractCash(book, issues, { today: FINANCE_TODAY });
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", message: expect.stringMatching(/Tab "TRANSFER" tidak ada/) }));
      const broken = cashWorkbook();
      broken.sheets.get("CASH")![4]![1] = "Kolom Baru";
      expect(() => extractCash(broken, new Issues(), { today: FINANCE_TODAY })).toThrow(/Struktur CASH berubah/);
    });
  });
});

describe("nominal teks vs SUM sheet: total sheet + teks = total impor", () => {
  it("nominal teks dicatat per sel dengan nilai terbaca, dan total sheet dihitung hanya dari sel angka", () => {
    const { plan, issues } = extract();
    expect(issues.hasErrors).toBe(false);
    const cash = plan.tabs.find((t) => t.tab === "CASH")!;
    expect(cash.textCells).toEqual([{ at: "CASH!B10", side: "in", value: 75000, recordedAs: "in" }]);
    // SUM sheet (angka saja) + teks = total impor
    expect(cash.sheetTotal).toBe(270000);
    expect(cash.sheetTotal! + cash.textIn - cash.textOut).toBe(345000);
    expect(cash.importedIn - cash.importedOut).toBe(345000);
    const transfer = plan.tabs.find((t) => t.tab === "TRANSFER")!;
    expect(transfer.textCells).toEqual([]);
    expect(transfer.importedIn - transfer.importedOut).toBe(transfer.sheetTotal);
  });

  it("nominal teks di kolom keluar dan teks negatif menggeser total impor sesuai arahnya", () => {
    const { plan, issues } = extract({
      cashIn: [[100000, "1/Juni/2026", "Payment a"], ["Rp-20.000", "2/Juni/2026", "Koreksi payment"]],
      cashOut: [[30000, "3/Juni/2026", "Beli kabel"], ["Rp15.000", "4/Juni/2026", "Beli konektor"]],
      transferIn: [],
      transferOut: [],
    });
    expect(issues.hasErrors).toBe(false);
    const cash = plan.tabs.find((t) => t.tab === "CASH")!;
    expect(cash.textCells).toEqual([
      { at: "CASH!B7", side: "in", value: -20000, recordedAs: "out" },
      { at: "CASH!G7", side: "out", value: 15000, recordedAs: "out" },
    ]);
    // sheet: 100000 - 30000 = 70000; teks: -20000 (masuk) - 15000 (keluar) = -35000; impor: 100000 - (20000 + 30000 + 15000) = 35000
    expect(cash.sheetTotal).toBe(70000);
    expect(cash.importedIn - cash.importedOut).toBe(70000 + (-20000 - 15000));
  });

  it("teks yang tidak terbaca dicatat terpisah (tidak diimpor, tidak mengganggu total)", () => {
    const { plan, issues } = extract({ cashIn: [[100000, "1/Juni/2026", "Payment a"], ["abc", "2/Juni/2026", "Payment rusak"]], cashOut: [], transferIn: [], transferOut: [] });
    expect(issues.hasErrors).toBe(false);
    const cash = plan.tabs.find((t) => t.tab === "CASH")!;
    expect(cash.unreadable).toEqual(["CASH!B7"]);
    expect(cash.textCells).toEqual([]);
    expect(cash.importedIn).toBe(100000);
  });

  it("selisih di luar nominal teks = error (mis. baris hilang saat dibaca)", () => {
    const { plan } = extract();
    const broken = structuredClone(plan.tabs);
    broken.find((t) => t.tab === "CASH")!.importedIn -= 1000;
    const issues = new Issues();
    checkImportedTotals(broken, plan.grand, issues);
    expect(issues.list.filter((i) => i.severity === "error").map((i) => i.at)).toEqual(["CASH!C2", "TOTAL UANG!A2"]);
    expect(issues.list[0]!.message).toMatch(/Total impor tab CASH 344000 tidak sama dengan total sheet 270000 \+ nominal teks 75000 = 345000/);
    // tanpa selisih: tidak ada error
    const ok = new Issues();
    checkImportedTotals(plan.tabs, plan.grand, ok);
    expect(ok.list).toEqual([]);
  });

  it("selisih total sheet vs SUM angka tidak diberi error kedua (hanya error total sheet)", () => {
    const { issues } = extract({ totals: { CASH: 1 } });
    expect(issues.list.filter((i) => i.severity === "error" && i.at === "CASH!C2")).toHaveLength(1);
  });

  it("baris tak terimpor karena error tanggal ikut menjadi selisih total impor", () => {
    const { issues } = extract({ cashIn: [[1000, null, "Payment a"]], cashOut: [], transferIn: [], transferOut: [] });
    const errors = issues.list.filter((i) => i.severity === "error");
    expect(errors.map((e) => e.at)).toContain("CASH!C6");
    expect(errors.some((e) => /Total impor tab CASH 0 tidak sama dengan total sheet 1000/.test(e.message))).toBe(true);
  });

  it("laporan menampilkan total sheet + teks = total impor dan daftar sel teks dengan nilainya", () => {
    const { plan, issues } = extract();
    const md = markdownReport(plan, issues, null, { generatedAt: new Date("2026-06-15T00:00:00Z") });
    expect(md).toContain("### Total sheet + nominal teks = total impor");
    expect(md).toMatch(/\| CASH \| Rp\s?270\.000 \| Rp\s?75\.000 \(1 sel\) \| Rp\s?345\.000 \| Rp\s?345\.000 \| cocok \|/);
    expect(md).toMatch(/\| CASH!B10 \| uang masuk \| Rp\s?75\.000 \| masuk \|/);
    const summary = consoleSummary(plan, issues, null);
    expect(summary).toMatch(/total sheet \+ teks = total impor: .*1 sel teks.* cocok/);
  });
});
