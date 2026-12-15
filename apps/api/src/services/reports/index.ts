/**
 * Pembangun laporan: menjalankan pemuat tabel milik sebuah laporan sesuai hak akses peran, lalu
 * membungkusnya sebagai ReportTableData (dipakai JSON, CSV dan XLSX dengan data yang sama).
 */
import {
  REPORT_CATALOG,
  REPORT_EXPORT_ROW_LIMIT,
  reportAccess,
  type ReportId,
  type ReportKpi,
  type ReportTableData,
} from "@omvi/core";
import { customersReport } from "./customers";
import { financeReport } from "./finance";
import { inventoryReport } from "./inventory";
import { operationsReport } from "./operations";
import { receivablesReport } from "./receivables";
import { revenueReport } from "./revenue";
import type { ReportCtx, ReportModule } from "./shared";

export type { ReportCtx } from "./shared";

export const REPORT_MODULES: Record<ReportId, ReportModule> = {
  revenue: revenueReport,
  receivables: receivablesReport,
  customers: customersReport,
  operations: operationsReport,
  finance: financeReport,
  inventory: inventoryReport,
};

export interface BuildOptions {
  /** Hanya tabel ini (kunci); kosong = semua tabel yang boleh dilihat peran. */
  tables?: string[] | undefined;
  /** Sertakan kartu ringkasan. */
  withSummary?: boolean;
  /** Ekspor: tabel panjang memuat semua baris sampai batas ekspor, bukan satu halaman. */
  exporting?: boolean;
}

export interface BuiltReport {
  kpis: ReportKpi[];
  tables: ReportTableData[];
}

export async function buildReport(id: ReportId, roles: readonly string[], ctx: ReportCtx, opts: BuildOptions = {}): Promise<BuiltReport> {
  const def = REPORT_CATALOG[id];
  const mod = REPORT_MODULES[id];
  const access = reportAccess(roles);
  const wanted = def.tables.filter((t) => access[t.section] && (!opts.tables || opts.tables.includes(t.key)));
  const page = ctx.paging.offset / ctx.paging.limit + 1;

  const tables: ReportTableData[] = [];
  // Berurutan: satu koneksi database per laporan, supaya satu laporan berat tidak menghabiskan pool
  for (const t of wanted) {
    const tableCtx: ReportCtx = opts.exporting && t.paged ? { ...ctx, paging: { limit: REPORT_EXPORT_ROW_LIMIT, offset: 0 } } : ctx;
    const body = await mod.tables[t.key]!(tableCtx);
    const total = body.total ?? body.rows.length;
    tables.push({
      key: t.key,
      title: t.title,
      description: body.description ?? null,
      section: t.section,
      columns: body.columns,
      rows: body.rows,
      totals: body.totals ?? null,
      total,
      ...(t.paged && !opts.exporting ? { page, pageSize: ctx.paging.limit } : {}),
      truncated: opts.exporting && t.paged ? total > body.rows.length : false,
      note: body.note ?? null,
    });
  }

  let kpis: ReportKpi[] = [];
  if (opts.withSummary) {
    const raw = await mod.summary(ctx);
    kpis = raw.flatMap((k) => {
      const section = k.section ?? def.summarySection;
      return access[section] ? [{ ...k, section }] : [];
    });
  }
  return { kpis, tables };
}
