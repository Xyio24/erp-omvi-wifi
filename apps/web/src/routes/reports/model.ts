/**
 * Logika murni halaman Laporan (diuji di model.test.ts): parameter query per laporan, jumlah filter aktif untuk
 * tombol "Filter (n)" dan "Hapus filter", dan kalimat periode di bawah bilah filter.
 */
import { formatDateId, type LocalDate } from "@omvi/core";
import type { ReportCatalogEntry, ReportParams } from "./queries";
import type { ReportsSearch } from "./search";

/** Parameter API untuk satu laporan: filter yang tidak dipakai laporan itu tidak ikut dikirim. */
export function reportParams(entry: Pick<ReportCatalogEntry, "id" | "usesPeriod" | "filters">, search: ReportsSearch): ReportParams {
  return {
    id: entry.id,
    from: entry.usesPeriod ? search.from : undefined,
    to: entry.usesPeriod ? search.to : undefined,
    asOf: search.asOf,
    areaId: entry.filters.includes("area") ? search.area : undefined,
    packageId: entry.filters.includes("package") ? search.package : undefined,
  };
}

/** Filter yang diisi sendiri (bukan bawaan) untuk laporan ini. */
export function reportFilterCount(entry: Pick<ReportCatalogEntry, "usesPeriod" | "filters">, search: ReportsSearch): number {
  return [
    entry.usesPeriod ? search.from : undefined,
    entry.usesPeriod ? search.to : undefined,
    search.asOf,
    entry.filters.includes("area") ? search.area : undefined,
    entry.filters.includes("package") ? search.package : undefined,
  ].filter(Boolean).length;
}

/** "Periode 01 Jul 2026 sampai 31 Des 2026, per 18 Des 2026." atau hanya "Per 18 Des 2026." untuk laporan per tanggal. */
export function reportPeriodSentence(period: { from: LocalDate; to: LocalDate } | null, asOf: LocalDate): string {
  const per = formatDateId(asOf);
  return period ? `Periode ${formatDateId(period.from)} sampai ${formatDateId(period.to)}, data per ${per}.` : `Data per ${per}.`;
}
