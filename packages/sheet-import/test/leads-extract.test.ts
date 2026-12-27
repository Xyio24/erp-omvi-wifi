import { describe, expect, it } from "vitest";
import { extractLeads } from "../src/leads/extract";
import * as leadReport from "../src/leads/report";
import { Issues } from "../src/issues";
import { urlList } from "../src/values";
import { LEAD_TODAY, leadRow, leadWorkbook } from "../src/testing/lead-fixtures";
import { TEST_REFERENCE } from "../src/testing/fixtures";

function extract(book = leadWorkbook()) {
  const issues = new Issues();
  const plan = extractLeads(book, issues, { today: LEAD_TODAY, reference: TEST_REFERENCE });
  const lead = (cellAddr: string) => plan.leads.find((l) => l.at === cellAddr)!;
  const issueAt = (a: string, severity?: string) => issues.list.filter((i) => i.at === a && (!severity || i.severity === severity));
  return { plan, issues, lead, issueAt };
}

describe("ekstraksi lead (F. Pem Baru)", () => {
  it("hanya jawaban form (punya Timestamp) yang dibaca; contoh isian & baris kosong dilewati", () => {
    const { plan, issues } = extract();
    expect(issues.hasErrors).toBe(false);
    expect(plan.answerRows).toBe(9);
    expect(plan.skippedRows).toBe(2); // tanpa nama + baris ganda
    expect(plan.leads.map((l) => l.row)).toEqual([4, 5, 6, 7, 8, 10, 12]);
  });

  it("memetakan kolom: nama, telepon, alamat, koordinat, paket, closing, cashback", () => {
    const { lead } = extract();
    expect(lead("F. Pem Baru!A4")).toMatchObject({
      name: "Budi Contoh Satu",
      phone: "6281200000001",
      address: "Jl. Contoh No. 1",
      location: { lat: -6.1754, lng: 106.8271 },
      packageText: "30 Mbps",
      closingByLabel: "Sales",
      cashbackInfo: null,
      requestedInstallDate: "2026-06-08",
    });
    expect(lead("F. Pem Baru!A6").cashbackInfo).toBe("Cashback 3 bulan");
    // jawaban "Tidak" tidak dianggap program cashback
    const tidak = extract(leadWorkbook([leadRow(9, { C: "Calon Tidak", E: "0812-0000-0105", K: "Tidak" })]));
    expect(tidak.lead("F. Pem Baru!A13").cashbackInfo).toBeNull();
  });

  it("status awal: scheduled bila request pemasangan belum lewat, selain itu new", () => {
    const { lead } = extract();
    expect(lead("F. Pem Baru!A5").status).toBe("scheduled");
    expect(lead("F. Pem Baru!A4").status).toBe("new"); // request 8 Juni sudah lewat
    expect(lead("F. Pem Baru!A6").status).toBe("new"); // tanpa request
  });

  it("satu sel boleh berisi beberapa tautan foto; jenis house & ktp", () => {
    const { lead } = extract();
    expect(lead("F. Pem Baru!A5").photos).toEqual([
      { kind: "house", url: "https://drive.example/rumah-a" },
      { kind: "house", url: "https://drive.example/rumah-b" },
      { kind: "ktp", url: "https://drive.example/ktp-a" },
      { kind: "ktp", url: "https://drive.example/ktp-b" },
    ]);
    expect(urlList("-")).toEqual({ urls: [], invalid: 0 });
    expect(urlList("https://drive.example/a, bukan-tautan, https://drive.example/a")).toEqual({ urls: ["https://drive.example/a"], invalid: 1 });
  });

  it("baris bermasalah diberi peringatan dengan alamat sel, bukan error", () => {
    const { lead, issueAt, issues } = extract();
    expect(issueAt("F. Pem Baru!C9", "warning")[0]?.message).toMatch(/Nama pelanggan kosong/);
    expect(issueAt("F. Pem Baru!E10", "warning")[0]?.message).toMatch(/tidak valid/);
    expect(issueAt("F. Pem Baru!F10", "warning")[0]?.message).toMatch(/tidak bisa dibaca/);
    expect(issueAt("F. Pem Baru!G10", "warning")[0]?.message).toMatch(/bukan tautan/);
    expect(issueAt("F. Pem Baru!J10", "warning")[0]?.message).toMatch(/tidak terbaca/);
    expect(issueAt("F. Pem Baru!J12", "warning")[0]?.message).toMatch(/terlalu jauh/);
    expect(issueAt("F. Pem Baru!A11", "warning")[0]?.message).toMatch(/sama persis dengan F\. Pem Baru!A5/);
    expect(issueAt("F. Pem Baru!F8", "warning")[0]?.message).toMatch(/kosong/);
    expect(lead("F. Pem Baru!A10")).toMatchObject({ phone: null, location: null, requestedInstallDate: null, status: "new" });
    expect(lead("F. Pem Baru!A12").requestedInstallDate).toBeNull();
    expect(issues.hasErrors).toBe(false);
  });

  it("struktur kolom berubah = berhenti; tab hilang = berhenti", () => {
    const broken = leadWorkbook();
    broken.sheets.get("F. Pem Baru")![0]![4] = "Kolom Baru";
    expect(() => extractLeads(broken, new Issues(), { today: LEAD_TODAY })).toThrow(/Struktur F\. Pem Baru berubah/);
    const missing = leadWorkbook();
    missing.sheets.delete("F. Pem Baru");
    expect(() => extractLeads(missing, new Issues(), { today: LEAD_TODAY })).toThrow(/Tab "F\. Pem Baru" tidak ada/);
  });

  it("sheet tanpa jawaban form (hanya contoh) menghasilkan rencana kosong tanpa masalah", () => {
    const { plan, issues } = extract(leadWorkbook([], true));
    expect(plan.leads).toEqual([]);
    expect(plan.answerRows).toBe(0);
    expect(issues.list).toEqual([]);
  });

  it("laporan tidak memuat nama, telepon, alamat maupun tautan foto", () => {
    const { plan, issues } = extract();
    const md = leadReport.markdownReport(plan, issues, null, { generatedAt: new Date("2026-06-15T00:00:00Z") });
    expect(md).toContain("F. Pem Baru!A4");
    for (const secret of ["Budi Contoh Satu", "6281200000001", "Jl. Contoh", "drive.example"]) expect(md).not.toContain(secret);
  });
});
