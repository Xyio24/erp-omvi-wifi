/** Parameter URL halaman Laporan (dipisah dari halaman yang dimuat lazy). */
import { isMonthKey, isReportId, type ReportId } from "@omvi/core";

export interface ReportsSearch {
  report: ReportId;
  /** Bulan awal/akhir (YYYY-MM); kosong = 6 bulan berakhir di bulan berjalan. */
  from?: string | undefined;
  to?: string | undefined;
  /** Tanggal acuan laporan per-tanggal (YYYY-MM-DD). */
  asOf?: string | undefined;
  area?: string | undefined;
  package?: string | undefined;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseReportsSearch(s: Record<string, unknown>): ReportsSearch {
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const from = str(s.from);
  const to = str(s.to);
  const asOf = str(s.asOf);
  const area = str(s.area);
  const pkg = str(s.package);
  return {
    report: isReportId(s.report) ? s.report : "revenue",
    from: from && isMonthKey(from) ? from : undefined,
    to: to && isMonthKey(to) ? to : undefined,
    asOf: asOf && DATE_RE.test(asOf) ? asOf : undefined,
    area: area && UUID_RE.test(area) ? area : undefined,
    package: pkg && UUID_RE.test(pkg) ? pkg : undefined,
  };
}
