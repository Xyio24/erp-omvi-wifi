/** Tabel laporan generik: kolom, baris, baris total, pembagian halaman, dan tombol ekspor CSV. */
import { formatRupiah } from "@omvi/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, FileDown } from "lucide-react";
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, Spinner } from "../../components/ui";
import { cn } from "../../lib/utils";
import { reportExportUrl, reportQuery, type ReportCell, type ReportColumn, type ReportParams, type ReportTableData } from "./queries";

const INT = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });
const DEC = new Intl.NumberFormat("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Nilai sel sesuai jenis kolom (Rp, %, desimal, tanggal); kosong = "–". */
export function formatReportCell(value: ReportCell | undefined, column: ReportColumn): string {
  if (value === null || value === undefined || value === "") return "–";
  if (typeof value === "string") return column.type === "date" ? value.split("-").reverse().join("/") : value;
  switch (column.type) {
    case "money":
      return formatRupiah(value);
    case "percent":
      return `${DEC.format(value)}%`;
    case "decimal":
      return DEC.format(value);
    default:
      return INT.format(value);
  }
}

const isNumeric = (c: ReportColumn) => c.type !== "text" && c.type !== "date";

export function ReportTable({ table }: { table: ReportTableData }) {
  if (!table.rows.length && !table.totals) {
    return <EmptyState title="Tidak ada data">{table.note ?? "Tidak ada data pada periode atau filter ini."}</EmptyState>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-max text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            {table.columns.map((c) => (
              <th key={c.key} className={cn("whitespace-nowrap px-3 py-2", isNumeric(c) && "text-right")}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {table.rows.map((r, i) => (
            <tr key={i} className="hover:bg-slate-50">
              {table.columns.map((c) => (
                <td key={c.key} className={cn("whitespace-nowrap px-3 py-2 text-slate-800", isNumeric(c) && "text-right tabular-nums")}>
                  {formatReportCell(r[c.key], c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {table.totals && (
          <tfoot>
            <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold">
              {table.columns.map((c) => (
                <td key={c.key} className={cn("whitespace-nowrap px-3 py-2 text-slate-900", isNumeric(c) && "text-right tabular-nums")}>
                  {formatReportCell(table.totals![c.key], c)}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** Kartu satu tabel; tabel panjang memuat halaman berikutnya sendiri lewat parameter `table` + `page`. */
export function ReportTableCard({ table, params, pageSize = 25 }: { table: ReportTableData; params: ReportParams; pageSize?: number }) {
  const [page, setPage] = useState(1);
  const paged = table.page !== undefined;
  const more = useQuery({
    ...reportQuery({ ...params, table: table.key, page, pageSize }),
    enabled: paged && page > 1,
    placeholderData: keepPreviousData,
  });
  const shown = paged && page > 1 ? (more.data?.tables[0] ?? table) : table;
  const pages = Math.max(1, Math.ceil(table.total / pageSize));
  const csv = reportExportUrl({ ...params, table: table.key }, "csv");

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{table.title}</CardTitle>
          {table.description && <p className="mt-0.5 text-xs text-slate-500">{table.description}</p>}
        </div>
        <a href={csv} download className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline" title="Unduh tabel ini sebagai CSV">
          <FileDown className="size-4" aria-hidden /> CSV
        </a>
      </CardHeader>
      <CardContent className="px-0 py-2">
        {more.isError ? <ErrorBlock error={more.error} onRetry={() => void more.refetch()} /> : <ReportTable table={shown} />}
        {table.note && table.rows.length > 0 && <p className="px-5 pt-3 text-xs text-slate-500">{table.note}</p>}
        {paged && pages > 1 && (
          <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 pt-3 text-sm text-slate-600">
            <span>
              {table.total} baris · halaman {page} dari {pages}
              {more.isFetching && <Spinner className="ml-2 inline size-3.5" />}
            </span>
            <span className="flex gap-1">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Halaman sebelumnya">
                <ChevronLeft className="size-4" />
              </Button>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Halaman berikutnya">
                <ChevronRight className="size-4" />
              </Button>
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
