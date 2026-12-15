/**
 * Laporan lanjutan (hanya baca) dan ekspor CSV/XLSX.
 *
 *   GET /api/reports                    katalog laporan yang boleh dibuka peran ini + pilihan filter
 *   GET /api/reports/:id                satu laporan (kartu ringkasan + tabel), tabel panjang dibagi halaman
 *   GET /api/reports/:id/export         berkas CSV (satu tabel) atau XLSX (satu atau semua tabel)
 *
 * Hak akses mengikuti DASHBOARD_SECTION_ROLES lewat reportAccess (@omvi/core): kasir tanpa laba/saldo kas/nilai
 * stok, NOC tanpa nominal uang, sales dan teknisi tanpa laporan. Setiap ekspor dicatat di audit log dalam
 * transaksi sendiri sebelum berkas dikirim. Periode = bulan penuh Asia/Jakarta (maksimal 36 bulan).
 */
import {
  REPORT_CATALOG,
  REPORT_DEFAULT_PAGE_SIZE,
  REPORT_MAX_PAGE_SIZE,
  ReportPeriodError,
  accessibleReports,
  accessibleTables,
  isReportId,
  reportFileName,
  reportTableCsv,
  reportTableMatrix,
  resolveAsOf,
  resolveReportPeriod,
  safeSheetName,
  type ReportId,
  type ReportTableData,
} from "@omvi/core";
import { asc } from "@omvi/db";
import { areas, packages } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { v } from "../lib/validate";
import { XLSX_CONTENT_TYPE, buildXlsx } from "../lib/xlsx";
import { buildReport, type ReportCtx } from "../services/reports";
import type { AuthedEnv } from "../types";

const monthParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Format bulan YYYY-MM");

const ReportQuery = z.object({
  from: monthParam.optional(),
  to: monthParam.optional(),
  asOf: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal YYYY-MM-DD")
    .optional(),
  areaId: z.uuid("ID area tidak valid").optional(),
  packageId: z.uuid("ID paket tidak valid").optional(),
  table: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9]*$/, "Nama tabel tidak valid")
    .max(40)
    .optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(REPORT_MAX_PAGE_SIZE).default(REPORT_DEFAULT_PAGE_SIZE),
});

const ExportQuery = ReportQuery.omit({ page: true, pageSize: true }).extend({
  format: z.enum(["csv", "xlsx"]),
});

const idParam = z.object({ id: z.string() });

/** Laporan yang ada dan boleh dibuka peran ini; kalau tidak: 404 (tidak dikenal) atau 403 (tanpa hak). */
function requireReport(roles: readonly string[], rawId: string): ReportId {
  if (!isReportId(rawId)) throw new HTTPException(404, { message: "Laporan tidak ditemukan" });
  if (accessibleTables(rawId, roles).length === 0) throw new HTTPException(403, { message: "Anda tidak punya akses ke laporan ini" });
  return rawId;
}

function makeCtx(id: ReportId, q: z.infer<typeof ReportQuery> | z.infer<typeof ExportQuery>, paging: { limit: number; offset: number }): ReportCtx {
  let period;
  let asOf;
  try {
    period = resolveReportPeriod({ from: q.from, to: q.to });
    asOf = resolveAsOf(q.asOf);
  } catch (e) {
    if (e instanceof ReportPeriodError) throw new HTTPException(400, { message: e.message });
    throw e;
  }
  const filters = REPORT_CATALOG[id].filters;
  return {
    period,
    asOf,
    now: new Date(),
    areaId: filters.includes("area") ? q.areaId : undefined,
    packageId: filters.includes("package") ? q.packageId : undefined,
    paging,
  };
}

/** Pastikan nama tabel yang diminta ada di laporan dan boleh dilihat peran ini. */
function requireTable(id: ReportId, roles: readonly string[], key: string | undefined): string[] | undefined {
  if (!key) return undefined;
  if (!REPORT_CATALOG[id].tables.some((t) => t.key === key)) throw new HTTPException(404, { message: "Tabel laporan tidak ditemukan" });
  if (!accessibleTables(id, roles).some((t) => t.key === key)) throw new HTTPException(403, { message: "Anda tidak punya akses ke tabel ini" });
  return [key];
}

const appliedFilters = (ctx: ReportCtx) => ({ areaId: ctx.areaId ?? null, packageId: ctx.packageId ?? null });

export const reportRoutes = new Hono<AuthedEnv>()
  .get("/", async (c) => {
    const roles = c.get("user").roles;
    const reports = accessibleReports(roles).map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      filters: r.filters,
      usesPeriod: r.usesPeriod,
      tables: accessibleTables(r.id, roles).map((t) => ({ key: t.key, title: t.title, paged: t.paged ?? false })),
    }));
    // Pilihan filter hanya dimuat bila ada laporan yang boleh dibuka (peran tanpa laporan menerima daftar kosong)
    const [areaRows, packageRows] = reports.length
      ? await Promise.all([db.select({ id: areas.id, name: areas.name }).from(areas).orderBy(asc(areas.name)), db.select({ id: packages.id, name: packages.name }).from(packages).orderBy(asc(packages.sortOrder), asc(packages.name))])
      : [[], []];
    const today = resolveAsOf(undefined);
    return c.json({ today, defaultPeriod: resolveReportPeriod({}), reports, options: { areas: areaRows, packages: packageRows } });
  })

  .get("/:id", v("param", idParam), v("query", ReportQuery), async (c) => {
    const user = c.get("user");
    const id = requireReport(user.roles, c.req.valid("param").id);
    const q = c.req.valid("query");
    const only = requireTable(id, user.roles, q.table);
    const ctx = makeCtx(id, q, { limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
    const built = await buildReport(id, user.roles, ctx, { tables: only, withSummary: !only });
    const def = REPORT_CATALOG[id];
    return c.json({
      id,
      title: def.title,
      description: def.description,
      generatedAt: ctx.now.toISOString(),
      timezone: "Asia/Jakarta",
      period: def.usesPeriod ? ctx.period : null,
      asOf: ctx.asOf,
      filters: appliedFilters(ctx),
      kpis: built.kpis,
      tables: built.tables,
    });
  })

  .get("/:id/export", v("param", idParam), v("query", ExportQuery), async (c) => {
    const user = c.get("user");
    const id = requireReport(user.roles, c.req.valid("param").id);
    const q = c.req.valid("query");
    const only = requireTable(id, user.roles, q.table);
    if (q.format === "csv" && !only) throw new HTTPException(400, { message: "Ekspor CSV memerlukan parameter table (satu tabel per berkas)" });
    const ctx = makeCtx(id, q, { limit: 1, offset: 0 });
    const built = await buildReport(id, user.roles, ctx, { tables: only, exporting: true });
    if (!built.tables.length) throw new HTTPException(403, { message: "Anda tidak punya akses ke tabel laporan ini" });

    const from = ctx.period.fromMonth;
    const to = ctx.period.toMonth;
    const fileName = reportFileName({ report: id, table: only?.[0], from: REPORT_CATALOG[id].usesPeriod ? from : ctx.asOf, to: REPORT_CATALOG[id].usesPeriod ? to : ctx.asOf, ext: q.format });
    const truncated = built.tables.filter((t) => t.truncated).map((t) => t.key);

    // Audit dulu: ekspor yang tidak tercatat tidak boleh keluar
    await db.transaction(async (tx) => {
      await audit(c, tx, {
        action: "report.export",
        entityType: "report",
        entityId: id,
        after: {
          format: q.format,
          tables: built.tables.map((t) => ({ key: t.key, rows: t.rows.length, total: t.total })),
          period: REPORT_CATALOG[id].usesPeriod ? { from, to } : null,
          asOf: ctx.asOf,
          filters: appliedFilters(ctx),
          truncated,
        },
      });
    });

    const headers: Record<string, string> = {
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(truncated.length ? { "X-Report-Truncated": truncated.join(",") } : {}),
    };

    if (q.format === "csv") {
      const table = built.tables[0]!;
      return new Response(reportTableCsv(table), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
    }

    const used = new Set<string>();
    const sheets = built.tables.map((t: ReportTableData) => {
      const name = safeSheetName(t.title, used);
      used.add(name);
      const matrix = reportTableMatrix({ columns: t.columns, rows: t.rows, totals: null });
      const notes = [t.description, t.note, t.truncated ? `Tabel dipotong: ${t.rows.length} dari ${t.total} baris.` : null].filter((n): n is string => !!n);
      return {
        name,
        columns: t.columns.map((col) => ({ label: col.label, type: col.type })),
        rows: matrix.slice(1),
        totals: t.totals ? t.columns.map((col) => t.totals![col.key] ?? null) : null,
        notes,
      };
    });
    const body = buildXlsx(sheets);
    return new Response(new Blob([body as Uint8Array<ArrayBuffer>]), { headers: { ...headers, "Content-Type": XLSX_CONTENT_TYPE, "Content-Length": String(body.byteLength) } });
  });
