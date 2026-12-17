/**
 * Satu tabel laporan: judul h2, tautan unduh CSV (tetap <a href> dengan nama "CSV", spec 12), DataTable kit dengan
 * baris total di <tfoot>, dan pembagian halaman kit untuk tabel panjang. Tabel laporan sengaja tidak berubah
 * menjadi daftar 2 baris di HP: kolomnya banyak dan baris total harus tetap sejajar dengan kolomnya, jadi tabel
 * digeser horizontal di wadah region berlabel.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FileDown } from "lucide-react";
import { useId, useState } from "react";
import { buttonClass, DataTable, EmptyState, Pagination, Spinner, Td, type Column } from "../../components/ui";
import { formatReportCell, isNumericColumn } from "./format";
import { reportExportUrl, reportQuery, type ReportCell, type ReportParams, type ReportTableData } from "./queries";

export { formatReportCell } from "./format";

type Row = Record<string, ReportCell>;

function columnsOf(table: ReportTableData): Column<{ i: number; row: Row }>[] {
  return table.columns.map((c) => ({
    key: c.key,
    header: c.label,
    numeric: isNumericColumn(c),
    className: "whitespace-nowrap",
    cell: ({ row }) => formatReportCell(row[c.key], c),
  }));
}

/** Satu tabel; tabel berhalaman memuat halaman berikutnya sendiri lewat parameter `table` + `page`. */
export function ReportTableSection({ table, params, pageSize = 25 }: { table: ReportTableData; params: ReportParams; pageSize?: number }) {
  const headingId = useId();
  const [page, setPage] = useState(1);
  const paged = table.page !== undefined;
  const more = useQuery({
    ...reportQuery({ ...params, table: table.key, page, pageSize }),
    enabled: paged && page > 1,
    placeholderData: keepPreviousData,
  });
  const shown = paged && page > 1 ? (more.data?.tables[0] ?? table) : table;
  const csv = reportExportUrl({ ...params, table: table.key }, "csv");
  const rows = shown.rows.map((row, i) => ({ i, row }));
  const blank = !table.rows.length && !table.totals;

  return (
    <section aria-labelledby={headingId} className="space-y-3 break-inside-avoid-page">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={headingId} className="text-base font-semibold text-ink">
            {table.title}
          </h2>
          {table.description && <p className="mt-0.5 text-sm text-ink-muted">{table.description}</p>}
        </div>
        {/* Nama tautan tetap "CSV" (spec 12); judul tabel jadi keterangannya untuk pembaca layar */}
        <a href={csv} download aria-describedby={headingId} title="Unduh tabel ini sebagai CSV" className={buttonClass("outline", "sm", "print:hidden")}>
          <FileDown className="size-4" aria-hidden /> CSV
        </a>
      </div>
      {blank ? (
        <EmptyState title="Tidak ada data">{table.note ?? "Tidak ada data pada periode atau filter ini."}</EmptyState>
      ) : (
        <DataTable
          label={table.title}
          columns={columnsOf(shown)}
          rows={rows}
          rowKey={(r) => `${page}:${r.i}`}
          density="compact"
          error={more.isError ? more.error : undefined}
          onRetry={() => void more.refetch()}
          empty={<EmptyState title="Tidak ada baris di halaman ini" />}
          footer={
            table.totals ? (
              <tr>
                {table.columns.map((c, i) => (
                  <Td key={c.key} compact numeric={isNumericColumn(c)} className="whitespace-nowrap text-ink">
                    {i === 0 && (table.totals![c.key] === null || table.totals![c.key] === undefined || table.totals![c.key] === "") ? "Total" : formatReportCell(table.totals![c.key], c)}
                  </Td>
                ))}
              </tr>
            ) : undefined
          }
          pagination={
            paged && table.total > pageSize ? (
              <div className="flex items-center gap-2 print:hidden">
                <Pagination className="flex-1" page={page} pageSize={pageSize} total={table.total} onPageChange={setPage} />
                {more.isFetching && <Spinner label="Memuat halaman" className="size-4" />}
              </div>
            ) : undefined
          }
        />
      )}
      {table.note && table.rows.length > 0 && <p className="text-xs text-ink-muted">{table.note}</p>}
    </section>
  );
}
