import { describe, expect, it } from "vitest";
import { Issues } from "../src/issues";
import { extractNodeWorkOrders } from "../src/work-orders/extract";
import * as woReport from "../src/work-orders/report";
import { row, sheetTime, TEST_REFERENCE } from "../src/testing/fixtures";
import { woWorkbook } from "../src/testing/wo-fixtures";

function extract(book = woWorkbook()) {
  const issues = new Issues();
  const plan = extractNodeWorkOrders(book, issues, { reference: TEST_REFERENCE });
  const wo = (cellAddr: string) => plan.workOrders.find((w) => w.at === cellAddr)!;
  const issueAt = (a: string, severity?: string) => issues.list.filter((i) => i.at === a && (!severity || i.severity === severity));
  return { plan, issues, wo, issueAt };
}

describe("ekstraksi WO RK/ODP terbuka", () => {
  it("baris placeholder rumus (##) dilewati: sheet asli tanpa WO terbuka menghasilkan rencana kosong", () => {
    const { plan, issues } = extract(woWorkbook({ rk: [[], [null]], odp: [] }));
    expect(plan.workOrders).toEqual([]);
    expect(plan.filledRows).toBe(0);
    expect(issues.list).toEqual([]);
    const withPlaceholder = extract(woWorkbook({ odp: [] }));
    expect(withPlaceholder.plan.workOrders.map((w) => w.at)).toEqual(["Shet Wo RK!A5", "Shet Wo RK!A6"]);
  });

  it("RK: kode dari Kode RK, dengan koordinat, jarak, penempatan, kabel, teknisi, catatan & foto", () => {
    const { wo, issues } = extract();
    expect(issues.hasErrors).toBe(false);
    expect(wo("Shet Wo RK!A5")).toMatchObject({
      type: "build_rk",
      plannedCode: "TSTM 1.2.3.2",
      areaShortCode: "TSTM",
      ponCode: "1.2.3",
      rkNo: 2,
      rkCode: "TSTM 1.2.3.2",
      rkPort: null,
      inputDate: "2026-06-01",
      location: { lat: -6.1759, lng: 106.8275 },
      distanceM: 55,
      placement: "Tiang Listrik",
      cableType: "2 Core",
      technicianNames: ["Teknisi Uji"],
      notes: "RK kedua area uji",
      photoUrls: ["https://drive.example/wo-rk-2"],
    });
  });

  it("ODP: kode dari Kode ODP; jarak teks masuk catatan; beberapa teknisi & foto", () => {
    const { wo } = extract();
    expect(wo("Shet Wo ODP!B8")).toMatchObject({
      type: "build_odp",
      plannedCode: "TSTM 1.2.3.1.4",
      rkCode: "TSTM 1.2.3.1",
      rkPort: 4,
      rkNo: 1,
      distanceM: null,
      technicianNames: ["Teknisi Uji", "Teknisi Tidak Dikenal"],
      notes: "Jarak di sheet: pakai kabel sisa\nODP keempat",
      photoUrls: ["https://drive.example/wo-odp-4", "https://drive.example/wo-odp-4b"],
    });
  });

  it("kode dibentuk dari Kode Port + nomor RK atau Kode RK + port RK bila kolom kode kosong", () => {
    const { wo } = extract();
    expect(wo("Shet Wo ODP!B11")).toMatchObject({ plannedCode: "TSTM 1.2.3.1.5", rkPort: 5 });
    // Kode RK kosong: dibentuk dari Kode Port + nomor RK
    const parts = extract(woWorkbook({ rk: [row({ A: sheetTime("2026-06-01T08:00:00"), D: "TSTM", E: 2, F: "TSTM 1.2.3" })], odp: [] }));
    expect(parts.plan.workOrders[0]).toMatchObject({ plannedCode: "TSTM 1.2.3.2", rkNo: 2 });
  });

  it("baris ganda, kode tidak terbaca dan kode yang bentrok diberi peringatan dan dilewati", () => {
    const { plan, issueAt, issues } = extract();
    expect(issues.hasErrors).toBe(false);
    expect(issueAt("Shet Wo RK!A7", "warning")[0]?.message).toMatch(/juga tercatat di Shet Wo RK!A5/);
    expect(issueAt("Shet Wo RK!G8", "warning")[0]?.message).toMatch(/Kode RK tidak terbaca/);
    expect(issueAt("Shet Wo ODP!F12", "warning")[0]?.message).toMatch(/berbeda dengan Kode RK \+ port RK/);
    expect(plan.workOrders.map((w) => w.at)).toEqual(["Shet Wo RK!A5", "Shet Wo RK!A6", "Shet Wo ODP!B8", "Shet Wo ODP!B9", "Shet Wo ODP!B10", "Shet Wo ODP!B11"]);
    expect(plan.filledRows).toBe(9);
    expect(plan.skippedRows).toBe(3);
  });

  it("struktur kolom berubah atau tab hilang = berhenti", () => {
    const broken = woWorkbook();
    broken.sheets.get("Shet Wo RK")![2]![6] = "Kolom Baru";
    expect(() => extractNodeWorkOrders(broken, new Issues())).toThrow(/Struktur Shet Wo RK berubah/);
    const missing = woWorkbook();
    missing.sheets.delete("Shet Wo ODP");
    expect(() => extractNodeWorkOrders(missing, new Issues())).toThrow(/Tab "Shet Wo ODP" tidak ada/);
  });

  it("laporan hanya memuat kode RK/ODP dan alamat sel, tanpa nama teknisi atau tautan", () => {
    const { plan, issues } = extract();
    const md = woReport.markdownReport(plan, issues, null, { generatedAt: new Date("2026-06-15T00:00:00Z") });
    expect(md).toContain("| Shet Wo RK!A5 | RK | TSTM 1.2.3.2 |");
    for (const secret of ["Teknisi Uji", "drive.example", "-6.1759"]) expect(md).not.toContain(secret);
  });
});
