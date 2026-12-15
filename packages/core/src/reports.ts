/**
 * Laporan lanjutan (hanya baca) dan ekspornya: katalog laporan, periode bulan Asia/Jakarta, hak akses per
 * bagian, umur piutang, retensi kohort PSB, tingkat tertagih, dan bentuk tabel untuk ekspor CSV/XLSX.
 *
 * Angka laporan dihitung di SQL (apps/api/src/services/reports/*); aturan yang tidak bergantung pada
 * database ada di sini supaya bisa diuji dengan angka hitungan tangan.
 */
import { DASHBOARD_SECTION_ROLES, addMonthsToKey, dashboardAccess, monthKeyOf, monthStart, type DashboardAccess, type DashboardSection, type MonthKey } from "./dashboard";
import { addDays, isLocalDate, todayLocal, type LocalDate } from "./dates";
import { toCsv } from "./finance";

// ---------------------------------------------------------------------------
// Katalog
// ---------------------------------------------------------------------------

export const REPORT_IDS = ["revenue", "receivables", "customers", "operations", "finance", "inventory"] as const;
export type ReportId = (typeof REPORT_IDS)[number];

export function isReportId(v: unknown): v is ReportId {
  return typeof v === "string" && (REPORT_IDS as readonly string[]).includes(v);
}

export type ReportFilterKey = "area" | "package";

export interface ReportTableDef {
  key: string;
  title: string;
  /** Bagian dashboard yang menentukan siapa boleh melihat tabel ini (DASHBOARD_SECTION_ROLES). */
  section: DashboardSection;
  /** Tabel panjang: JSON dibagi halaman, ekspor memuat semua baris (sampai REPORT_EXPORT_ROW_LIMIT). */
  paged?: boolean;
}

export interface ReportDef {
  id: ReportId;
  title: string;
  description: string;
  /** Filter yang berarti untuk laporan ini. */
  filters: readonly ReportFilterKey[];
  /** Laporan memakai rentang bulan (false = potret keadaan saat ini / per tanggal). */
  usesPeriod: boolean;
  /** Bagian untuk kartu ringkasan. */
  summarySection: DashboardSection;
  tables: readonly ReportTableDef[];
}

export const REPORT_CATALOG: Record<ReportId, ReportDef> = {
  revenue: {
    id: "revenue",
    title: "Pendapatan",
    description: "Pendapatan per bulan, paket, area, metode dan kasir; tingkat tertagih; pergerakan MRR.",
    filters: ["area", "package"],
    usesPeriod: true,
    summarySection: "revenue",
    tables: [
      { key: "monthly", title: "Pendapatan per bulan", section: "revenue" },
      { key: "collection", title: "Tingkat tertagih per bulan", section: "revenue" },
      { key: "byPackage", title: "Per paket", section: "revenue" },
      { key: "byArea", title: "Per area", section: "revenue" },
      { key: "byCashier", title: "Per kasir", section: "revenue" },
      { key: "mrrMovement", title: "Pergerakan MRR", section: "revenue" },
    ],
  },
  receivables: {
    id: "receivables",
    title: "Piutang & umur tunggakan",
    description: "Layanan tertunggak dan terisolir menurut umur (satu periode per layanan) dan batas masa isolir.",
    filters: ["area", "package"],
    usesPeriod: false,
    summarySection: "revenue",
    tables: [
      { key: "aging", title: "Umur tunggakan", section: "revenue" },
      { key: "overdue", title: "Daftar tunggakan", section: "revenue", paged: true },
      { key: "deadline", title: "Batas masa isolir (kandidat cabut)", section: "revenue", paged: true },
    ],
  },
  customers: {
    id: "customers",
    title: "Pelanggan",
    description: "Pertumbuhan, churn dan retensi kohort PSB; sebaran status per area; pemakaian port ODP dan PON.",
    filters: ["area", "package"],
    usesPeriod: true,
    summarySection: "business",
    tables: [
      { key: "growth", title: "Pertumbuhan & churn per bulan", section: "business" },
      { key: "retention", title: "Retensi kohort PSB", section: "business" },
      { key: "statusByArea", title: "Status pelanggan per area", section: "business" },
      { key: "statusByOdp", title: "Status pelanggan per ODP", section: "business", paged: true },
      { key: "ponUtilization", title: "Pemakaian PON per area", section: "network" },
      { key: "odpUtilization", title: "Pemakaian port ODP", section: "network", paged: true },
    ],
  },
  operations: {
    id: "operations",
    title: "Operasional",
    description: "Work order per jenis dan status, durasi rata-rata, kinerja teknisi, tiket dan SLA, serta MTTR alarm.",
    filters: ["area"],
    usesPeriod: true,
    summarySection: "network",
    tables: [
      { key: "woByType", title: "Work order per jenis dan status", section: "network" },
      { key: "woDurations", title: "Durasi rata-rata work order", section: "network" },
      { key: "technicians", title: "Kinerja teknisi", section: "technicians" },
      { key: "ticketsByCategory", title: "Tiket per kategori dan SLA", section: "network" },
      { key: "alarmMttr", title: "MTTR alarm", section: "network" },
    ],
  },
  finance: {
    id: "finance",
    title: "Keuangan",
    description: "Arus kas per akun dan kategori, laba rugi sederhana, komisi per pegawai dan kasbon berjalan.",
    filters: [],
    usesPeriod: true,
    summarySection: "cash",
    tables: [
      { key: "cashByAccount", title: "Arus kas per akun", section: "cash" },
      { key: "cashByCategory", title: "Arus kas per kategori", section: "cash" },
      { key: "profitLoss", title: "Laba rugi sederhana (basis kas)", section: "cash" },
      { key: "profitLossMonthly", title: "Laba rugi per bulan", section: "cash" },
      { key: "commissions", title: "Komisi per pegawai", section: "cash" },
      { key: "advances", title: "Kasbon berjalan", section: "cash" },
    ],
  },
  inventory: {
    id: "inventory",
    title: "Inventaris",
    description: "Nilai stok, mutasi per barang, ONT per status dan model, serta pemakaian material per work order.",
    filters: [],
    usesPeriod: true,
    summarySection: "business",
    tables: [
      { key: "stockValue", title: "Nilai stok", section: "cash" },
      { key: "movements", title: "Mutasi per barang", section: "business" },
      { key: "onuByStatus", title: "ONT per model dan status", section: "business" },
      { key: "materialsByType", title: "Material per jenis work order", section: "business" },
      { key: "materialsByWo", title: "Material per work order", section: "business", paged: true },
    ],
  },
};

export const REPORT_DEFAULT_PAGE_SIZE = 25;
export const REPORT_MAX_PAGE_SIZE = 200;
/** Batas baris per tabel pada ekspor (berkas di atas ini dipotong dan diberi catatan). */
export const REPORT_EXPORT_ROW_LIMIT = 50_000;
/** Batas rentang bulan satu laporan. */
export const REPORT_MAX_MONTHS = 36;
export const REPORT_DEFAULT_MONTHS = 6;

// ---------------------------------------------------------------------------
// Hak akses (selaras DASHBOARD_SECTION_ROLES)
// ---------------------------------------------------------------------------

/**
 * Bagian laporan per peran. Sama dengan dashboard, kecuali bagian "business" tidak terbuka untuk sales:
 * laporan tidak dipakai oleh sales sama sekali. Kasir tidak melihat laba, saldo kas maupun nilai stok
 * (bagian "cash"); NOC tidak melihat nominal uang; teknisi tidak punya laporan.
 */
export function reportAccess(roles: readonly string[]): DashboardAccess {
  const base = dashboardAccess(roles);
  const isSuper = roles.includes("owner") || roles.includes("super_admin");
  const business = isSuper || roles.some((r) => r !== "sales" && (DASHBOARD_SECTION_ROLES.business as readonly string[]).includes(r));
  return { ...base, business };
}

export function accessibleTables(report: ReportId, roles: readonly string[]): ReportTableDef[] {
  const access = reportAccess(roles);
  return REPORT_CATALOG[report].tables.filter((t) => access[t.section]);
}

/** Laporan yang boleh dibuka peran ini = punya minimal satu tabel yang boleh dilihat. */
export function accessibleReports(roles: readonly string[]): ReportDef[] {
  return REPORT_IDS.filter((id) => accessibleTables(id, roles).length > 0).map((id) => REPORT_CATALOG[id]);
}

// ---------------------------------------------------------------------------
// Periode (bulan penuh, Asia/Jakarta)
// ---------------------------------------------------------------------------

export class ReportPeriodError extends Error {}

export interface ReportPeriod {
  fromMonth: MonthKey;
  toMonth: MonthKey;
  /** Semua bulan dari fromMonth sampai toMonth. */
  months: MonthKey[];
  /** Tanggal pertama bulan awal. */
  from: LocalDate;
  /** Tanggal terakhir bulan akhir (inklusif). */
  to: LocalDate;
  /** Tanggal pertama bulan setelah bulan akhir (batas atas eksklusif). */
  toExclusive: LocalDate;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonthKey = (v: unknown): v is MonthKey => typeof v === "string" && MONTH_RE.test(v);

function monthIndex(key: MonthKey): number {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return y * 12 + (m - 1);
}

/** Bulan akhir bawaan = bulan berjalan; bulan awal bawaan = 5 bulan sebelumnya. */
export function resolveReportPeriod(input: { from?: string | undefined; to?: string | undefined }, now: Date = new Date()): ReportPeriod {
  for (const [name, v] of [["awal", input.from], ["akhir", input.to]] as const) {
    if (v !== undefined && !isMonthKey(v)) throw new ReportPeriodError(`Bulan ${name} tidak valid (format YYYY-MM)`);
  }
  const current = monthKeyOf(todayLocal(now));
  const toMonth = input.to ?? (input.from && input.from > current ? input.from : current);
  const fromMonth = input.from ?? addMonthsToKey(toMonth, -(REPORT_DEFAULT_MONTHS - 1));
  if (fromMonth > toMonth) throw new ReportPeriodError("Bulan awal harus sebelum atau sama dengan bulan akhir");
  const count = monthIndex(toMonth) - monthIndex(fromMonth) + 1;
  if (count > REPORT_MAX_MONTHS) throw new ReportPeriodError(`Rentang laporan maksimal ${REPORT_MAX_MONTHS} bulan`);
  const toExclusive = monthStart(addMonthsToKey(toMonth, 1));
  return {
    fromMonth,
    toMonth,
    months: Array.from({ length: count }, (_, i) => addMonthsToKey(fromMonth, i)),
    from: monthStart(fromMonth),
    to: addDays(toExclusive, -1),
    toExclusive,
  };
}

/** Tanggal acuan laporan "per tanggal" (umur tunggakan); bawaan hari ini (Asia/Jakarta). */
export function resolveAsOf(input: string | undefined, now: Date = new Date()): LocalDate {
  if (input === undefined) return todayLocal(now);
  if (!isLocalDate(input)) throw new ReportPeriodError("Tanggal acuan tidak valid (format YYYY-MM-DD)");
  return input;
}

// ---------------------------------------------------------------------------
// Umur tunggakan
// ---------------------------------------------------------------------------

export const AGING_BUCKETS = [
  { key: "1-7", label: "1–7 hari", from: 1, to: 7 },
  { key: "8-30", label: "8–30 hari", from: 8, to: 30 },
  { key: "31-60", label: "31–60 hari", from: 31, to: 60 },
  { key: "61-90", label: "61–90 hari", from: 61, to: 90 },
  { key: "90+", label: "Lebih dari 90 hari", from: 91, to: Number.POSITIVE_INFINITY },
] as const;

export type AgingBucketKey = (typeof AGING_BUCKETS)[number]["key"];

/** Kunci bucket untuk umur tunggakan (hari sejak jatuh tempo); null bila belum jatuh tempo. */
export function agingBucketKey(daysOverdue: number): AgingBucketKey | null {
  if (!(daysOverdue >= 1)) return null;
  return AGING_BUCKETS.find((b) => daysOverdue >= b.from && daysOverdue <= b.to)!.key;
}

export interface ReceivableAgingRow {
  key: AgingBucketKey;
  label: string;
  active: number;
  isolated: number;
  count: number;
  amount: number;
}

/** Ringkasan umur tunggakan: satu periode harga paket per layanan (keputusan #84), bukan akumulasi bulan. */
export function summarizeAging(rows: readonly { daysOverdue: number; amount: number; status: string }[]): ReceivableAgingRow[] {
  const out: ReceivableAgingRow[] = AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, active: 0, isolated: 0, count: 0, amount: 0 }));
  for (const r of rows) {
    const key = agingBucketKey(r.daysOverdue);
    if (!key) continue;
    const row = out.find((o) => o.key === key)!;
    row.count++;
    row.amount += r.amount;
    if (r.status === "isolated") row.isolated++;
    else row.active++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tingkat tertagih
// ---------------------------------------------------------------------------

/**
 * Tingkat tertagih satu bulan: tagihan yang jatuh tempo di bulan itu = sudah dibayar (pembayaran yang
 * periodStart-nya di bulan itu) + belum dibayar (jatuh tempo berikutnya masih di bulan itu).
 * Persen dihitung dari nominal; 0 bila tidak ada tagihan.
 */
export function collectionRate(paidAmount: number, unpaidAmount: number): number {
  const due = paidAmount + unpaidAmount;
  if (!(due > 0)) return 0;
  return Math.round((paidAmount / due) * 1000) / 10;
}

// ---------------------------------------------------------------------------
// Pergerakan MRR
// ---------------------------------------------------------------------------

export const MRR_MOVEMENT_KINDS = ["new", "churn", "upgrade", "downgrade", "reactivation", "isolated"] as const;
export type MrrMovementKind = (typeof MRR_MOVEMENT_KINDS)[number];

export const MRR_MOVEMENT_LABELS: Record<MrrMovementKind, string> = {
  new: "Pelanggan baru",
  churn: "Berhenti (churn)",
  upgrade: "Naik paket",
  downgrade: "Turun paket",
  reactivation: "Aktif kembali (buka isolir)",
  isolated: "Diisolir",
};

/** Perubahan MRR dari ganti paket: naik/turun menurut selisih harga; harga sama = tidak ada pergerakan. */
export function classifyPackageChange(oldPrice: number, newPrice: number): { kind: "upgrade" | "downgrade"; delta: number } | null {
  if (newPrice === oldPrice) return null;
  return newPrice > oldPrice ? { kind: "upgrade", delta: newPrice - oldPrice } : { kind: "downgrade", delta: newPrice - oldPrice };
}

/** Tanda pergerakan: pemasukan MRR bernilai plus, kehilangan MRR bernilai minus. */
export function mrrSigned(kind: MrrMovementKind, amount: number): number {
  const abs = Math.abs(amount);
  return kind === "churn" || kind === "isolated" || kind === "downgrade" ? -abs : abs;
}

// ---------------------------------------------------------------------------
// Retensi kohort PSB
// ---------------------------------------------------------------------------

export const RETENTION_OFFSETS = [1, 3, 6, 12] as const;

export interface CohortInput {
  /** Bulan PSB/aktivasi (kohort). */
  joinedMonth: MonthKey;
  /** Bulan layanan berhenti; null = belum berhenti. */
  endedMonth: MonthKey | null;
  count: number;
}

export interface CohortRow {
  cohort: MonthKey;
  size: number;
  /** Masih berlangganan sekarang. */
  stillActive: number;
  /** Persen yang masih berlangganan pada akhir bulan ke-n sesudah bulan PSB; null bila bulan itu belum tiba. */
  retention: Record<number, number | null>;
}

/**
 * Pelanggan kohort dianggap bertahan sampai akhir bulan ke-n bila tidak berhenti pada bulan PSB + n atau
 * sebelumnya. Bulan ke-n yang belum tiba (setelah bulan berjalan) bernilai null, bukan 100%.
 */
export function buildRetentionCohorts(inputs: readonly CohortInput[], currentMonth: MonthKey, cohorts: readonly MonthKey[]): CohortRow[] {
  return cohorts.map((cohort) => {
    const mine = inputs.filter((i) => i.joinedMonth === cohort);
    const size = mine.reduce((s, i) => s + i.count, 0);
    const retention: Record<number, number | null> = {};
    for (const n of RETENTION_OFFSETS) {
      const at = addMonthsToKey(cohort, n);
      if (size === 0 || at > currentMonth) {
        retention[n] = null;
        continue;
      }
      const kept = mine.filter((i) => i.endedMonth === null || i.endedMonth > at).reduce((s, i) => s + i.count, 0);
      retention[n] = Math.round((kept / size) * 1000) / 10;
    }
    return { cohort, size, stillActive: mine.filter((i) => i.endedMonth === null).reduce((s, i) => s + i.count, 0), retention };
  });
}

// ---------------------------------------------------------------------------
// Bentuk tabel laporan (dipakai API, UI dan ekspor)
// ---------------------------------------------------------------------------

export type ReportColumnType = "text" | "integer" | "money" | "percent" | "decimal" | "date";
export type ReportCell = string | number | null;

export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColumnType;
}

export interface ReportTableData {
  key: string;
  title: string;
  description?: string | null;
  section: DashboardSection;
  columns: ReportColumn[];
  rows: Record<string, ReportCell>[];
  /** Baris total (kolom yang tidak berarti dikosongkan). */
  totals?: Record<string, ReportCell> | null;
  /** Jumlah baris seluruhnya (lebih besar dari rows.length pada tabel berhalaman atau terpotong). */
  total: number;
  page?: number | undefined;
  pageSize?: number | undefined;
  truncated?: boolean | undefined;
  note?: string | null;
}

export interface ReportKpi {
  key: string;
  label: string;
  type: ReportColumnType;
  value: ReportCell;
  section: DashboardSection;
}

/** Baris tabel -> matriks (judul kolom + baris + total) untuk CSV/XLSX. */
export function reportTableMatrix(table: Pick<ReportTableData, "columns" | "rows" | "totals">): ReportCell[][] {
  const head: ReportCell[] = table.columns.map((c) => c.label);
  const body = table.rows.map((r) => table.columns.map((c) => r[c.key] ?? null));
  const totals = table.totals ? [table.columns.map((c) => table.totals![c.key] ?? null)] : [];
  return [head, ...body, ...totals];
}

/** CSV tabel laporan: pemisah ";", awalan BOM supaya Excel membaca UTF-8. */
export function reportTableCsv(table: Pick<ReportTableData, "columns" | "rows" | "totals">): string {
  return `﻿${toCsv(reportTableMatrix(table))}\r\n`;
}

const SHEET_FORBIDDEN = /[\\/?*[\]:]/g;

/** Nama sheet Excel: maks. 31 karakter, tanpa \ / ? * [ ] :, unik (nama kembar diberi nomor). */
export function safeSheetName(title: string, used: ReadonlySet<string>): string {
  const base = (title.replace(SHEET_FORBIDDEN, " ").replace(/\s+/g, " ").trim() || "Sheet").slice(0, 31);
  const taken = new Set([...used].map((u) => u.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** Nama berkas ekspor tanpa karakter bermasalah: laporan-<id>[-<tabel>]-<awal>_<akhir>.<ekstensi> */
export function reportFileName(parts: { report: ReportId; table?: string | undefined; from: string; to: string; ext: "csv" | "xlsx" }): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "");
  const middle = parts.table ? `-${clean(parts.table)}` : "";
  return `laporan-${parts.report}${middle}-${clean(parts.from)}_${clean(parts.to)}.${parts.ext}`;
}

/** Selisih persen pembulatan 1 desimal; null bila penyebut 0 (dipakai kolom persentase tabel). */
export function pct(part: number, total: number): number | null {
  if (!(total > 0)) return null;
  return Math.round((part / total) * 1000) / 10;
}

/** Rata-rata pembulatan 1 desimal; null bila tidak ada sampel. */
export function round1(n: number | null | undefined): number | null {
  return n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10) / 10;
}
