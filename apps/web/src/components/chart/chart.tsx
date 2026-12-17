/**
 * Grafik umum. Modul ECharts (±300 KB) dimuat malas supaya halaman lain tetap ringan; selama memuat tampil
 * kerangka setinggi grafik (tanpa lompatan tata letak). Aksesibilitas: nama grafik (role="img"), ringkasan
 * tersembunyi untuk pembaca layar (terbaru, terendah, tertinggi, pelanggaran ambang; lihat summarizeSeries),
 * dan tombol "Tabel" yang benar-benar menampilkan data yang sama sebagai tabel.
 */
import { lazy, Suspense, useId, useState } from "react";
import { Button } from "../ui/button";
import { Table, TableScroll, Td, Th, THead, Tr } from "../ui/table";
import type { ChartOption } from "./chart-impl";

const ChartImpl = lazy(() => import("./chart-impl"));

export type { ChartOption };

export interface ChartTableData {
  /** Judul kolom; kolom pertama biasanya waktu/kategori. */
  columns: readonly string[];
  /** Isi baris sudah diformat (Rupiah, dBm, Mbps); angka rata kanan. */
  rows: readonly (readonly (string | number)[])[];
}

export interface ChartProps {
  option: ChartOption;
  height?: number;
  ariaLabel: string;
  /** Ringkasan untuk pembaca layar; dibuat dengan summarizeSeries. */
  summary?: string;
  /** Data yang sama sebagai tabel: memunculkan tombol "Tabel". */
  table?: ChartTableData;
}

export function Chart({ option, height = 260, ariaLabel, summary, table }: ChartProps) {
  const [showTable, setShowTable] = useState(false);
  const summaryId = useId();
  return (
    <div className="min-w-0">
      {table && (
        <div className="mb-1 flex justify-end">
          <Button size="sm" variant="ghost" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}>
            Tabel
          </Button>
        </div>
      )}
      {showTable && table ? (
        <TableScroll label={`${ariaLabel} (tabel)`} className="max-h-80 overflow-y-auto">
          <Table>
            <THead sticky>
              <tr>
                {table.columns.map((c, i) => (
                  <Th key={i} numeric={i > 0}>
                    {c}
                  </Th>
                ))}
              </tr>
            </THead>
            <tbody>
              {table.rows.map((r, ri) => (
                <Tr key={ri}>
                  {r.map((cell, ci) => (
                    <Td key={ci} numeric={ci > 0} compact>
                      {cell}
                    </Td>
                  ))}
                </Tr>
              ))}
            </tbody>
          </Table>
        </TableScroll>
      ) : (
        <Suspense fallback={<div className="animate-pulse rounded-control bg-surface-raised" style={{ height }} aria-busy="true" aria-label="Memuat grafik" />}>
          <ChartImpl option={option} height={height} ariaLabel={ariaLabel} describedBy={summary ? summaryId : undefined} description={summary} />
        </Suspense>
      )}
      {summary && (
        <p id={summaryId} className="sr-only">
          {summary}
        </p>
      )}
    </div>
  );
}
