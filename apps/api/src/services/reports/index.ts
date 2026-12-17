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

/** Jumlah tabel satu laporan yang dihitung bersamaan (pool koneksi API 10). */
export const REPORT_TABLE_CONCURRENCY = 2;

/** Jalankan fn untuk tiap item dengan paling banyak `limit` bersamaan; hasil tetap berurutan seperti masukan. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function buildReport(id: ReportId, roles: readonly string[], ctx: ReportCtx, opts: BuildOptions = {}): Promise<BuiltReport> {
  const def = REPORT_CATALOG[id];
  const mod = REPORT_MODULES[id];
  const access = reportAccess(roles);
  const wanted = def.tables.filter((t) => access[t.section] && (!opts.tables || opts.tables.includes(t.key)));
  const page = ctx.paging.offset / ctx.paging.limit + 1;

  // Paling banyak REPORT_TABLE_CONCURRENCY tabel sekaligus (urutan hasil tetap): satu laporan hanya memakai sebagian
  // kecil pool koneksi, tetapi laporan dengan banyak tabel tidak lagi menjumlahkan waktu semua tabelnya
  const tables = await mapLimit(wanted, REPORT_TABLE_CONCURRENCY, async (t): Promise<ReportTableData> => {
    const tableCtx: ReportCtx = opts.exporting && t.paged ? { ...ctx, paging: { limit: REPORT_EXPORT_ROW_LIMIT, offset: 0 } } : ctx;
    const body = await mod.tables[t.key]!(tableCtx);
    const total = body.total ?? body.rows.length;
    return {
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
    };
  });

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
