import { describe, expect, it } from "vitest";
import {
  AGING_BUCKETS,
  REPORT_CATALOG,
  REPORT_IDS,
  ReportPeriodError,
  accessibleReports,
  accessibleTables,
  agingBucketKey,
  buildRetentionCohorts,
  classifyPackageChange,
  collectionRate,
  mrrSigned,
  pct,
  reportAccess,
  reportFileName,
  reportTableCsv,
  reportTableMatrix,
  resolveAsOf,
  resolveReportPeriod,
  round1,
  safeSheetName,
  summarizeAging,
} from "../src/reports";

describe("periode laporan", () => {
  it("bawaan 6 bulan berakhir di bulan berjalan menurut Asia/Jakarta", () => {
    // 2026-11-30 18:00 UTC = 1 Des 2026 01:00 WIB
    const p = resolveReportPeriod({}, new Date("2026-11-30T18:00:00Z"));
    expect(p.fromMonth).toBe("2026-07");
    expect(p.toMonth).toBe("2026-12");
    expect(p.months).toHaveLength(6);
    expect(p.from).toBe("2026-07-01");
    expect(p.to).toBe("2026-12-31");
    expect(p.toExclusive).toBe("2027-01-01");
  });
  it("batas bulan: 30 Nov 23:59 WIB masih November", () => {
    const p = resolveReportPeriod({}, new Date("2026-11-30T16:59:00Z"));
    expect(p.toMonth).toBe("2026-11");
  });
  it("rentang eksplisit lintas tahun dan Februari kabisat", () => {
    const p = resolveReportPeriod({ from: "2023-11", to: "2024-02" });
    expect(p.months).toEqual(["2023-11", "2023-12", "2024-01", "2024-02"]);
    expect(p.to).toBe("2024-02-29");
    expect(p.toExclusive).toBe("2024-03-01");
  });
  it("hanya from: bulan akhir = bulan berjalan", () => {
    const p = resolveReportPeriod({ from: "2026-10" }, new Date("2026-12-15T00:00:00Z"));
    expect(p.months).toEqual(["2026-10", "2026-11", "2026-12"]);
  });
  it("menolak urutan terbalik, format salah dan rentang terlalu panjang", () => {
    expect(() => resolveReportPeriod({ from: "2026-05", to: "2026-04" })).toThrow(ReportPeriodError);
    expect(() => resolveReportPeriod({ from: "2026-13" })).toThrow(ReportPeriodError);
    expect(() => resolveReportPeriod({ from: "2020-01", to: "2023-01" })).toThrow(/maksimal 36 bulan/);
    expect(resolveReportPeriod({ from: "2023-01", to: "2025-12" }).months).toHaveLength(36);
  });
  it("tanggal acuan", () => {
    expect(resolveAsOf("2026-03-31")).toBe("2026-03-31");
    expect(resolveAsOf(undefined, new Date("2026-12-14T20:00:00Z"))).toBe("2026-12-15");
    expect(() => resolveAsOf("2026-02-30")).toThrow(ReportPeriodError);
  });
});

describe("hak akses laporan", () => {
  it("owner dan admin melihat semua tabel", () => {
    for (const role of ["owner", "super_admin", "admin"]) {
      for (const id of REPORT_IDS) expect(accessibleTables(id, [role])).toHaveLength(REPORT_CATALOG[id].tables.length);
    }
  });
  it("kasir: pendapatan & piutang, tanpa laba/saldo kas, nilai stok maupun jaringan", () => {
    const keys = (id: (typeof REPORT_IDS)[number]) => accessibleTables(id, ["kasir"]).map((t) => t.key);
    expect(keys("revenue")).toHaveLength(6);
    expect(keys("receivables")).toHaveLength(3);
    expect(keys("finance")).toEqual([]);
    expect(keys("inventory")).not.toContain("stockValue");
    expect(keys("customers")).toEqual(["growth", "retention", "statusByArea", "statusByOdp"]);
    expect(keys("operations")).toEqual([]);
    expect(accessibleReports(["kasir"]).map((r) => r.id)).toEqual(["revenue", "receivables", "customers", "inventory"]);
  });
  it("noc: pendapatan & piutang (keputusan owner #101), tanpa laba/kas; punya jaringan dan operasional (tanpa kinerja teknisi)", () => {
    const access = reportAccess(["noc"]);
    expect(access.revenue).toBe(true);
    expect(access.cash).toBe(false);
    expect(accessibleTables("revenue", ["noc"])).toHaveLength(6);
    expect(accessibleTables("receivables", ["noc"])).toHaveLength(3);
    expect(accessibleTables("finance", ["noc"])).toEqual([]);
    expect(accessibleTables("operations", ["noc"]).map((t) => t.key)).not.toContain("technicians");
    expect(accessibleTables("customers", ["noc"]).map((t) => t.key)).toContain("odpUtilization");
    expect(accessibleTables("inventory", ["noc"]).map((t) => t.key)).not.toContain("stockValue");
  });
  it("sales dan teknisi tidak punya laporan", () => {
    expect(accessibleReports(["sales"])).toEqual([]);
    expect(accessibleReports(["teknisi"])).toEqual([]);
    expect(accessibleReports([])).toEqual([]);
  });
  it("sales yang juga kasir tetap mengikuti kasir", () => {
    expect(accessibleTables("revenue", ["sales", "kasir"])).toHaveLength(6);
  });
  it("kunci tabel katalog unik per laporan", () => {
    for (const id of REPORT_IDS) {
      const keys = REPORT_CATALOG[id].tables.map((t) => t.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("umur tunggakan", () => {
  it("batas bucket", () => {
    expect(agingBucketKey(0)).toBeNull();
    expect(agingBucketKey(-3)).toBeNull();
    expect(agingBucketKey(1)).toBe("1-7");
    expect(agingBucketKey(7)).toBe("1-7");
    expect(agingBucketKey(8)).toBe("8-30");
    expect(agingBucketKey(30)).toBe("8-30");
    expect(agingBucketKey(31)).toBe("31-60");
    expect(agingBucketKey(60)).toBe("31-60");
    expect(agingBucketKey(61)).toBe("61-90");
    expect(agingBucketKey(90)).toBe("61-90");
    expect(agingBucketKey(91)).toBe("90+");
    expect(agingBucketKey(400)).toBe("90+");
  });
  it("ringkasan satu periode per layanan, aktif vs isolir, belum jatuh tempo diabaikan", () => {
    const rows = summarizeAging([
      { daysOverdue: 3, amount: 100_000, status: "active" },
      { daysOverdue: 5, amount: 200_000, status: "active" },
      { daysOverdue: 45, amount: 100_000, status: "isolated" },
      { daysOverdue: 120, amount: 150_000, status: "isolated" },
      { daysOverdue: 0, amount: 999_000, status: "active" },
    ]);
    expect(rows.map((r) => r.key)).toEqual(AGING_BUCKETS.map((b) => b.key));
    expect(rows[0]).toMatchObject({ count: 2, active: 2, isolated: 0, amount: 300_000 });
    expect(rows[1]).toMatchObject({ count: 0, amount: 0 });
    expect(rows[2]).toMatchObject({ count: 1, isolated: 1, amount: 100_000 });
    expect(rows[4]).toMatchObject({ count: 1, isolated: 1, amount: 150_000 });
    expect(rows.reduce((s, r) => s + r.count, 0)).toBe(4);
  });
  it("tanpa data semua nol", () => {
    expect(summarizeAging([]).every((r) => r.count === 0 && r.amount === 0)).toBe(true);
  });
});

describe("tingkat tertagih & MRR", () => {
  it("collectionRate", () => {
    expect(collectionRate(0, 0)).toBe(0);
    expect(collectionRate(300_000, 100_000)).toBe(75);
    expect(collectionRate(100_000, 200_000)).toBe(33.3);
    expect(collectionRate(0, 50_000)).toBe(0);
    expect(collectionRate(50_000, 0)).toBe(100);
  });
  it("ganti paket naik/turun menurut selisih harga", () => {
    expect(classifyPackageChange(100_000, 150_000)).toEqual({ kind: "upgrade", delta: 50_000 });
    expect(classifyPackageChange(200_000, 150_000)).toEqual({ kind: "downgrade", delta: -50_000 });
    expect(classifyPackageChange(100_000, 100_000)).toBeNull();
  });
  it("tanda pergerakan", () => {
    expect(mrrSigned("new", 100)).toBe(100);
    expect(mrrSigned("reactivation", 100)).toBe(100);
    expect(mrrSigned("upgrade", 50)).toBe(50);
    expect(mrrSigned("churn", 100)).toBe(-100);
    expect(mrrSigned("isolated", 100)).toBe(-100);
    expect(mrrSigned("downgrade", 50)).toBe(-50);
  });
});

describe("retensi kohort", () => {
  const input = [
    { joinedMonth: "2026-01", endedMonth: null, count: 6 },
    { joinedMonth: "2026-01", endedMonth: "2026-02", count: 1 }, // hilang di bulan ke-1
    { joinedMonth: "2026-01", endedMonth: "2026-04", count: 1 }, // hilang di bulan ke-3
    { joinedMonth: "2026-01", endedMonth: "2026-08", count: 2 }, // hilang di bulan ke-7
    { joinedMonth: "2026-06", endedMonth: null, count: 4 },
  ];
  it("persen bertahan per bulan ke-n; bulan yang belum tiba = null", () => {
    // sekarang Agustus 2026: kohort Januari sudah melewati +1,+3,+6 tetapi +12 belum
    const rows = buildRetentionCohorts(input, "2026-08", ["2026-01", "2026-06", "2026-07"]);
    const jan = rows[0]!;
    expect(jan.size).toBe(10);
    expect(jan.stillActive).toBe(6);
    expect(jan.retention[1]).toBe(90); // 9 dari 10 (yang berhenti Feb hilang)
    expect(jan.retention[3]).toBe(80); // berhenti April (<= bulan ke-3 = April) hilang
    expect(jan.retention[6]).toBe(80); // Agustus > Juli (bulan ke-6)
    expect(jan.retention[12]).toBeNull();
    const jun = rows[1]!;
    expect(jun.size).toBe(4);
    expect(jun.retention[1]).toBe(100);
    expect(jun.retention[3]).toBeNull(); // September belum tiba
    expect(rows[2]).toMatchObject({ cohort: "2026-07", size: 0, stillActive: 0 });
    expect(rows[2]!.retention[1]).toBeNull();
  });
  it("berhenti tepat di bulan ke-n dihitung hilang pada n", () => {
    const rows = buildRetentionCohorts([{ joinedMonth: "2026-01", endedMonth: "2026-07", count: 1 }, { joinedMonth: "2026-01", endedMonth: null, count: 1 }], "2026-08", ["2026-01"]);
    expect(rows[0]!.retention[6]).toBe(50);
  });
});

describe("bentuk tabel & ekspor", () => {
  const table = {
    columns: [
      { key: "name", label: "Nama", type: "text" as const },
      { key: "amount", label: "Jumlah", type: "money" as const },
      { key: "rate", label: "Persen", type: "percent" as const },
    ],
    rows: [
      { name: "Paket; Contoh", amount: 150_000, rate: 33.3 },
      { name: "=cmd()", amount: 0, rate: null },
      { name: 'Kutip "x"', amount: -5, rate: 100 },
    ],
    totals: { name: "Total", amount: 149_995, rate: null },
  };
  it("matriks: judul, baris dan total", () => {
    const m = reportTableMatrix(table);
    expect(m[0]).toEqual(["Nama", "Jumlah", "Persen"]);
    expect(m).toHaveLength(5);
    expect(m[4]).toEqual(["Total", 149_995, null]);
  });
  it("CSV: BOM, pemisah ;, kutip dan penangkal injeksi rumus", () => {
    const csv = reportTableCsv(table);
    expect(csv.startsWith("﻿Nama;Jumlah;Persen\r\n")).toBe(true);
    expect(csv).toContain('"Paket; Contoh";150000;33.3');
    expect(csv).toContain("'=cmd()");
    expect(csv).toContain('"Kutip ""x"""');
    expect(csv).toContain("Total;149995;");
  });
  it("CSV tabel kosong tetap berisi judul kolom", () => {
    expect(reportTableCsv({ columns: table.columns, rows: [] })).toBe("﻿Nama;Jumlah;Persen\r\n");
  });
  it("nama sheet aman dan unik", () => {
    expect(safeSheetName("Laba/rugi: [bulan]?", new Set())).toBe("Laba rugi bulan");
    expect(safeSheetName("A".repeat(40), new Set())).toHaveLength(31);
    const used = new Set(["Per paket"]);
    expect(safeSheetName("per PAKET", used)).toBe("per PAKET (2)");
    expect(safeSheetName("", new Set())).toBe("Sheet");
  });
  it("nama berkas bersih", () => {
    expect(reportFileName({ report: "revenue", table: "by/../Package", from: "2026-01", to: "2026-03", ext: "csv" })).toBe("laporan-revenue-byPackage-2026-01_2026-03.csv");
    expect(reportFileName({ report: "finance", from: "2026-01", to: "2026-03", ext: "xlsx" })).toBe("laporan-finance-2026-01_2026-03.xlsx");
  });
  it("pct dan round1", () => {
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(1, 0)).toBeNull();
    expect(round1(2.349)).toBe(2.3);
    expect(round1(null)).toBeNull();
    expect(round1(Number.NaN)).toBeNull();
  });
});
