/**
 * Bagian bersama laporan lanjutan: konteks permintaan, bentuk pemuat tabel, dan potongan SQL.
 * Semua laporan hanya membaca. Batas bulan memakai Asia/Jakarta: kolom timestamptz dikonversi dengan
 * `at time zone`, kolom date dipakai apa adanya. Nilai dari pengguna selalu menjadi parameter SQL.
 */
import { BUSINESS_TIMEZONE, type DashboardSection, type LocalDate, type ReportCell, type ReportColumn, type ReportKpi, type ReportPeriod } from "@omvi/core";
import { sql, type SQL } from "@omvi/db";
import { db } from "../../db";

export const TZ = BUSINESS_TIMEZONE;

export interface ReportCtx {
  period: ReportPeriod;
  /** Tanggal acuan laporan per-tanggal (umur tunggakan); bawaan hari ini. */
  asOf: LocalDate;
  now: Date;
  areaId?: string | undefined;
  packageId?: string | undefined;
  /** Pembagian halaman untuk tabel panjang (ekspor memakai batas besar). */
  paging: { limit: number; offset: number };
}

export interface TableBody {
  columns: ReportColumn[];
  rows: Record<string, ReportCell>[];
  totals?: Record<string, ReportCell> | null;
  /** Jumlah baris seluruhnya bila tabel berhalaman (bawaan = rows.length). */
  total?: number;
  description?: string | null;
  note?: string | null;
}

export type TableLoader = (ctx: ReportCtx) => Promise<TableBody>;

export interface ReportModule {
  tables: Record<string, TableLoader>;
  /**
   * Kartu ringkasan. `section` per kartu menimpa bagian bawaan laporan (mis. nilai stok = "cash");
   * kartu yang bagiannya tidak boleh dilihat peran peminta dibuang oleh route.
   */
  summary: (ctx: ReportCtx) => Promise<(Omit<ReportKpi, "section"> & { section?: DashboardSection })[]>;
}

/** Batas awal periode (awal bulan pertama, WIB) dan batas atas eksklusif sebagai timestamptz. */
export const tsFrom = (ctx: ReportCtx): SQL => sql`(${ctx.period.from}::date::timestamp at time zone ${TZ})`;
export const tsTo = (ctx: ReportCtx): SQL => sql`(${ctx.period.toExclusive}::date::timestamp at time zone ${TZ})`;

/**
 * Area sebuah layanan (alias `s` = subscriptions): lewat PON (1 PON = 1 area) atau, bila PON kosong,
 * lewat rantai ODP -> port RK -> RK. Menghasilkan kolom `sa.area_id` (null = tanpa area).
 */
export const AREA_JOIN: SQL = sql`
  left join lateral (
    select coalesce(ap.id, rk.area_id) as area_id
    from (select 1) one
    left join areas ap on ap.pon_port_id = s.pon_port_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps d on d.id = op.odp_id
    left join rk_ports rp on rp.id = d.rk_port_id
    left join rks rk on rk.id = rp.rk_id
  ) sa on true
  left join areas ar on ar.id = sa.area_id`;

/** Filter area/paket untuk layanan beralias `s` (dengan AREA_JOIN). */
export function subFilters(ctx: ReportCtx): SQL {
  const parts: SQL[] = [];
  if (ctx.areaId) parts.push(sql`and sa.area_id = ${ctx.areaId}`);
  if (ctx.packageId) parts.push(sql`and s.package_id = ${ctx.packageId}`);
  return parts.length ? sql.join(parts, sql` `) : sql``;
}

/** Tanggal bergabung (sama dengan dashboard): tanggal PSB, atau aktivasi, atau saat dibuat. */
export const JOINED_DATE: SQL = sql`coalesce(s.psb_date, (s.activated_at at time zone ${TZ})::date, (s.created_at at time zone ${TZ})::date)`;

export const monthOf = (expr: SQL): SQL => sql`to_char(${expr}, 'YYYY-MM')`;

/** Jalankan SQL mentah dan kembalikan barisnya. */
export async function rowsOf<T extends Record<string, unknown>>(query: SQL): Promise<T[]> {
  const res = await db.execute<T>(query);
  return res.rows as unknown as T[];
}

export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

/** Jumlahkan kolom numerik dari baris. */
export function sumBy<T>(rows: readonly T[], pick: (r: T) => number): number {
  return rows.reduce((s, r) => s + pick(r), 0);
}

/** Peta bulan -> nilai dari baris SQL (month, ...). */
export function byMonth<T extends { month: string }>(rows: readonly T[]): Map<string, T> {
  return new Map(rows.map((r) => [r.month, r]));
}

export const col = {
  text: (key: string, label: string): ReportColumn => ({ key, label, type: "text" }),
  date: (key: string, label: string): ReportColumn => ({ key, label, type: "date" }),
  int: (key: string, label: string): ReportColumn => ({ key, label, type: "integer" }),
  money: (key: string, label: string): ReportColumn => ({ key, label, type: "money" }),
  pct: (key: string, label: string): ReportColumn => ({ key, label, type: "percent" }),
  dec: (key: string, label: string): ReportColumn => ({ key, label, type: "decimal" }),
};

/** Format nama bulan "2026-03" -> "Mar 2026" untuk kolom bulan. */
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
export function monthLabel(key: string): string {
  const [y, m] = key.split("-");
  return `${MONTH_NAMES[Number(m) - 1]} ${y}`;
}
