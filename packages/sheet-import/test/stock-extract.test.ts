import { describe, expect, it } from "vitest";
import { Issues } from "../src/issues";
import { extractStock, type PlannedOnt } from "../src/stock/extract";
import { ONT_PASS, ONT_USER, stockWorkbook, type StockFixtureOptions } from "../src/testing/finance-fixtures";
import { row, sheetTime } from "../src/testing/fixtures";

function extract(opts?: StockFixtureOptions) {
  const issues = new Issues();
  const plan = extractStock(stockWorkbook(opts), issues);
  const ont = (sn: string) => plan.onts.find((o) => o.sn === sn) as PlannedOnt;
  const issueAt = (at: string) => issues.list.filter((i) => i.at === at);
  return { plan, issues, ont, issueAt };
}

describe("ekstraksi stok: model ONT (tab Bank)", () => {
  it("prefix & counter; counter dinaikkan sampai kode aset terpakai; duplikat dan nilai rusak diperingatkan", () => {
    const { plan, issueAt } = extract();
    expect(plan.models.map((m) => [m.name, m.prefix, m.lastNumber])).toEqual([
      ["ZTE F670L - 5G", "F670L", 3], // Last Number 2 tertinggal dari F670L-003
      ["ZTE F609 - V3", "F609V3", 1], // 0 tertinggal dari F609V3-001
      ["ZTE F672Y", "F672Y", 0],
    ]);
    expect(plan.models[0]!.category).toBe("ZTE Dual-Band");
    expect(issueAt("Bank!D2")[0]?.message).toMatch(/Last Number 2 tertinggal dari kode aset F670L-003/);
    expect(issueAt("Bank!D4")[0]?.message).toMatch(/tidak valid/);
    expect(issueAt("Bank!B5")[0]?.message).toMatch(/ganda/);
  });
});

describe("ekstraksi stok: ONT per SN (MASTER DB ONT + INPUT DATA ONT)", () => {
  it("dedupe lewat SN ternormalisasi; SN ganda di MASTER dilewati; hanya-INPUT ikut", () => {
    const { plan, ont, issueAt } = extract();
    expect(plan.onts.map((o) => o.sn).sort()).toEqual(
      ["SN-CAMPURAN", "ZTEG00000001", "ZTEG00000003", "ZTEG00000009", "ZTEG00000011", "ZTEG00000012", "ZTEGD1DA11A0"].sort(),
    );
    expect(plan.counts).toEqual({ masterRows: 6, inputRows: 4, inputOnly: 2, duplicates: 2 });
    expect(ont("ZTEGD1DA11A0")).toMatchObject({ assetCode: "F670L-003", snValid: true, receivedAt: "2026-01-05", notes: "Catatan uji" }); // "SN: ztegd1da11a0 " dinormalisasi
    expect(issueAt("MASTER DB ONT!E6")[0]?.message).toMatch(/SN ZTEG00000001 ganda di MASTER DB ONT/);
    expect(ont("ZTEG00000003")).toMatchObject({ sheet: "INPUT DATA ONT", assetCode: null, status: "installed" });
    expect(ont("ZTEG00000011")).toMatchObject({ sheet: "INPUT DATA ONT", assetCode: null, status: "stock" });
  });

  it("status Stock/Keluar -> stock/installed; status lain dipetakan, tak dikenal -> stok + peringatan", () => {
    const { ont } = extract();
    expect(ont("ZTEG00000001")).toMatchObject({ status: "installed", issuedAt: "2026-01-15", receivedAt: "2026-01-02" });
    expect(ont("ZTEG00000009").status).toBe("stock");
    expect(ont("SN-CAMPURAN").status).toBe("faulty");
    const odd = extract({ extraMaster: [row({ B: "F670L-009", C: "ZTE F670L - 5G", E: "ZTEG00000099", H: "entah" })] });
    expect(odd.ont("ZTEG00000099").status).toBe("stock");
    expect(odd.issueAt("MASTER DB ONT!H9")[0]?.severity).toBe("warning");
  });

  it("kode aset ganda atau kosong -> kode sementara; SN tidak berbentuk GPON SN tetap dimigrasi", () => {
    const { ont, issueAt } = extract();
    expect(ont("ZTEG00000012").assetCode).toBeNull();
    expect(issueAt("MASTER DB ONT!B7")[0]?.message).toMatch(/ganda dengan MASTER DB ONT!B4/);
    expect(ont("SN-CAMPURAN")).toMatchObject({ snValid: false, assetCode: "F609V3-001" });
    expect(issueAt("MASTER DB ONT!E8")[0]?.message).toMatch(/tidak berbentuk GPON SN/);
  });

  it("jawaban INPUT terbaru melengkapi MASTER yang kosong (kredensial & QC)", () => {
    const { ont, issueAt } = extract();
    expect(ont("ZTEG00000009").superadmin).toEqual({ user: ONT_USER, pass: ONT_PASS });
    expect(ont("ZTEG00000009").qcLabel).toBe("QC Baru");
    expect(issueAt("INPUT DATA ONT!D4")[0]?.message).toMatch(/juga diisi di INPUT DATA ONT!D3|jawaban terbaru/);
    // kredensial MASTER yang sudah ada tidak ditimpa
    expect(ont("ZTEG00000001").superadmin).toEqual({ user: ONT_USER, pass: ONT_PASS });
  });

  it("kredensial superadmin tidak pernah muncul di pesan masalah", () => {
    const { issues } = extract();
    expect(JSON.stringify(issues.list)).not.toContain(ONT_PASS);
    expect(JSON.stringify(issues.list)).not.toContain(ONT_USER);
  });

  it("jawaban INPUT dengan SN sama diurut menurut Timestamp (bukan urutan baris)", () => {
    const { ont } = extract({
      extraInput: [row({ A: sheetTime("2025-12-01T10:00:00"), B: "ZTE F670L - 5G", D: "ZTEG00000011", F: "pass-lama", E: "user-lama", G: "Stock", H: sheetTime("2025-12-01T00:00:00") })],
    });
    // jawaban baru (2026-02-05) menang walau baris lama muncul belakangan
    expect(ont("ZTEG00000011").receivedAt).toBe("2026-02-05");
  });
});

describe("ekstraksi stok: barang, barang keluar & RAB", () => {
  it("barang + saldo awal; duplikat, negatif, bukan angka & kosong dilaporkan", () => {
    const { plan, issueAt } = extract();
    expect(plan.items.map((i) => [i.name, i.brand, i.qty, i.unit, i.category])).toEqual([
      ["Kabel Dropcore", "Contoh", 100, "Meter", "Kabel"],
      ["Splitter 1:8", "Contoh", 5, "Pcs", "Pasif"],
      ["Konektor", null, null, "Pcs", "Pasif"],
      ["Patchcord", null, null, "Pcs", "Lainnya"],
      ["Pigtail", null, null, "Pcs", "Lainnya"],
    ]);
    expect(plan.items[0]).toMatchObject({ sku: "KBL-001", notes: "Gudang utama; Status sheet: Tersedia" });
    expect(issueAt("Stock Barang!B5")[0]?.message).toMatch(/ganda/);
    expect(issueAt("Stock Barang!F6")[0]?.message).toMatch(/negatif/);
    expect(issueAt("Stock Barang!F7")[0]?.message).toMatch(/bukan angka/);
    expect(issueAt("Stock Barang!F4")[0]?.severity).toBe("info");
    expect(issueAt("Stock Barang!I3")[0]?.message).toMatch(/Terpakai/i);
  });

  it("form barang keluar: tanggal, teknisi, pelanggan & baris barang", () => {
    const { plan } = extract();
    expect(plan.issue).toMatchObject({ date: "2026-06-12", technician: "Teknisi Contoh", customerName: "Pelanggan Contoh 1", customerCode: "123111" });
    expect(plan.issue!.movedAt?.toISOString()).toBe("2026-06-11T17:00:00.000Z");
    expect(plan.issue!.lines.map((l) => [l.itemName, l.qty, l.where])).toEqual([
      ["Kabel Dropcore", 20, "Log Barang Keluar!D8"],
      ["Barang Tidak Dikenal", 1, "Log Barang Keluar!D9"],
    ]);
  });

  it("baris ONT di form dikenali dari label atau kode aset; jumlah rusak dilewati; form kosong = null", () => {
    const { plan, issueAt } = extract({
      issue: { date: "12/Juni/2026", lines: [["ONT", "ZTE F670L - 5G", "f670l-001"], ["Barang 1", "Kabel Dropcore", "banyak"], ["Barang 2", "Splitter 1:8", 0]] },
    });
    expect(plan.issue!.onts).toEqual([{ model: "ZTE F670L - 5G", assetCode: "F670L-001", where: "Log Barang Keluar!D8" }]);
    expect(plan.issue!.lines).toEqual([]);
    expect(issueAt("Log Barang Keluar!E9")[0]?.severity).toBe("warning");
    expect(extract({ issue: { lines: [] } }).plan.issue).toBeNull();
    expect(extract({ issue: null }).plan.issue).toBeNull();
  });

  it("RAB: baris + total di sheet cocok dengan jumlah baris", () => {
    const { plan, issues } = extract();
    expect(plan.rab!.sheetTotal).toBe(1250000);
    expect(plan.rab!.lines.map((l) => [l.name, l.qty, l.unitPrice, l.total, l.link])).toEqual([
      ["Kabel Dropcore", 2, 500000, 1000000, "https://toko.example/kabel"],
      ["Splitter 1:8", 10, 25000, 250000, null],
    ]);
    expect(plan.rab!.lines[1]!.linkText).toBe("Splitter contoh"); // judul produk disimpan sebagai teks, tidak pernah dibuka
    expect(issues.list.filter((i) => i.at.startsWith("RAB Pengadaan"))).toEqual([]);
  });

  it("RAB: total sheet berbeda & harga total tidak sama dengan qty x harga satuan diperingatkan", () => {
    const { issues } = extract({ extraRab: [row({ B: "Konektor", E: 3, G: 1000, H: 9999 })] });
    const warned = issues.list.filter((i) => i.at.startsWith("RAB Pengadaan") && i.severity === "warning").map((i) => i.at);
    expect(warned).toEqual(["RAB Pengadaan!H4", "RAB Pengadaan!H5"]);
  });

  it("RAB: baris berjumlah 0 atau tidak valid tidak diimpor (database mewajibkan jumlah > 0)", () => {
    const { plan, issueAt } = extract({
      extraRab: [row({ B: "Konektor", E: 0, G: 1000, J: "belum butuh" }), row({ B: "Pigtail", E: "banyak", G: 2000, H: 4000 })],
    });
    expect(plan.rab!.lines.map((l) => l.name)).toEqual(["Kabel Dropcore", "Splitter 1:8"]);
    expect(plan.rab!.lines.every((l) => l.qty > 0)).toBe(true);
    expect(issueAt("RAB Pengadaan!E4")[0]).toMatchObject({ severity: "info", message: expect.stringMatching(/tidak diimpor/) });
    expect(issueAt("RAB Pengadaan!E5")[0]).toMatchObject({ severity: "warning", message: expect.stringMatching(/tidak valid.*tidak diimpor/) });
    expect(issueAt("RAB Pengadaan!H5")[0]?.message).toMatch(/baris yang tidak diimpor/);
  });

  it("struktur kolom berubah -> berhenti", () => {
    const book = stockWorkbook();
    book.sheets.get("MASTER DB ONT")![0]![4] = "Kolom Baru";
    expect(() => extractStock(book, new Issues())).toThrow(/Struktur MASTER DB ONT berubah/);
  });
});
