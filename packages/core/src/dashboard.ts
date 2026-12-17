/**
 * Pembantu dashboard (murni): deret bulan Asia/Jakarta, pengisian bulan kosong, dan persentase.
 */
import { todayLocal, type LocalDate } from "./dates";

/** Kunci bulan "YYYY-MM". */
export type MonthKey = string;

export const DASHBOARD_MAX_MONTHS = 24;
export const DASHBOARD_DEFAULT_MONTHS = 12;

export function monthKeyOf(date: LocalDate): MonthKey {
  return date.slice(0, 7);
}

export function addMonthsToKey(key: MonthKey, delta: number): MonthKey {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) + delta;
  const year = Math.floor(index / 12);
  return `${String(year).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** `count` bulan berakhir pada bulan berjalan (zona Asia/Jakarta), urut dari yang terlama. */
export function lastMonthKeys(count: number, now: Date = new Date()): MonthKey[] {
  const current = monthKeyOf(todayLocal(now));
  return Array.from({ length: count }, (_, i) => addMonthsToKey(current, i - (count - 1)));
}

/** Tanggal pertama bulan (YYYY-MM-01). */
export function monthStart(key: MonthKey): LocalDate {
  return `${key}-01`;
}

/** Isi bulan yang tidak punya data dengan nilai 0 (urutan mengikuti `months`). */
export function fillMonthSeries(months: readonly MonthKey[], rows: ReadonlyArray<{ month: MonthKey; value: number }>): number[] {
  const byMonth = new Map(rows.map((r) => [r.month, r.value]));
  return months.map((m) => byMonth.get(m) ?? 0);
}

/** Persentase bulat (0..100) dengan 1 desimal; 0 bila penyebut 0. */
export function percentOf(part: number, total: number): number {
  if (!(total > 0)) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export type DashboardRole = "owner" | "super_admin" | "admin" | "kasir" | "noc" | "teknisi" | "sales";

/**
 * Bagian dashboard per peran (owner & super_admin selalu melihat semuanya):
 * - business    : pelanggan per status, PSB baru, churn, stok menipis (tanpa nominal uang);
 * - revenue     : MRR, pendapatan per bulan/metode, tunggakan (admin, kasir, NOC; keputusan owner #101);
 * - cash        : saldo kas dan laba kas (hanya admin; kasir tidak melihat laba/saldo);
 * - technicians : kinerja teknisi;
 * - network     : utilisasi PON, pengisian ODP, ONU bermasalah.
 * Teknisi tidak melihat dashboard bisnis (pekerjaannya ada di menu Work Order).
 */
export const DASHBOARD_SECTION_ROLES = {
  business: ["admin", "kasir", "noc", "sales"],
  revenue: ["admin", "kasir", "noc"],
  cash: ["admin"],
  technicians: ["admin"],
  network: ["admin", "noc"],
} as const satisfies Record<string, readonly DashboardRole[]>;

export type DashboardSection = keyof typeof DASHBOARD_SECTION_ROLES;
export type DashboardAccess = Record<DashboardSection, boolean>;

export function dashboardAccess(roles: readonly string[]): DashboardAccess {
  const isSuper = roles.includes("owner") || roles.includes("super_admin");
  const out = {} as DashboardAccess;
  for (const section of Object.keys(DASHBOARD_SECTION_ROLES) as DashboardSection[]) {
    const allowed: readonly string[] = DASHBOARD_SECTION_ROLES[section];
    out[section] = isSuper || roles.some((r) => allowed.includes(r));
  }
  return out;
}
