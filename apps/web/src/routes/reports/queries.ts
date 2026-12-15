/** Query & URL ekspor untuk halaman Laporan (dipisah dari lib/queries.ts agar tidak bentrok dengan paket lain). */
import type { ReportColumn, ReportCell, ReportId, ReportKpi, ReportPeriod, ReportTableData } from "@omvi/core";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../../lib/api";

export interface ReportCatalogEntry {
  id: ReportId;
  title: string;
  description: string;
  filters: ("area" | "package")[];
  usesPeriod: boolean;
  tables: { key: string; title: string; paged: boolean }[];
}

export interface ReportCatalog {
  today: string;
  defaultPeriod: ReportPeriod;
  reports: ReportCatalogEntry[];
  options: { areas: { id: string; name: string }[]; packages: { id: string; name: string }[] };
}

export interface ReportParams {
  id: ReportId;
  from?: string | undefined;
  to?: string | undefined;
  asOf?: string | undefined;
  areaId?: string | undefined;
  packageId?: string | undefined;
  table?: string | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export interface ReportResponse {
  id: ReportId;
  title: string;
  description: string;
  generatedAt: string;
  timezone: string;
  period: ReportPeriod | null;
  asOf: string;
  filters: { areaId: string | null; packageId: string | null };
  kpis: ReportKpi[];
  tables: ReportTableData[];
}

export type { ReportCell, ReportColumn, ReportTableData };

function toQuery(p: Omit<ReportParams, "id"> & { format?: "csv" | "xlsx" }): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

export const reportCatalogQuery = queryOptions({
  queryKey: ["reports", "catalog"],
  queryFn: () => api<ReportCatalog>("/reports"),
  staleTime: 5 * 60_000,
});

export const reportQuery = (p: ReportParams) =>
  queryOptions({
    queryKey: ["reports", "report", p],
    queryFn: () => {
      const { id, ...rest } = p;
      return api<ReportResponse>(`/reports/${id}${toQuery(rest)}`);
    },
    staleTime: 30_000,
  });

/** Alamat ekspor (GET dengan cookie sesi; dipakai sebagai tautan unduh). */
export function reportExportUrl(p: Omit<ReportParams, "page" | "pageSize">, format: "csv" | "xlsx"): string {
  const { id, ...rest } = p;
  return `/api/reports/${id}/export${toQuery({ ...rest, format })}`;
}
