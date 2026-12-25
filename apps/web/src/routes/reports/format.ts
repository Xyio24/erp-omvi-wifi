/** Format sel laporan (murni, diuji di model.test.ts). */
import { formatRupiah } from "@omvi/core";
import type { ReportCell, ReportColumn } from "./queries";

const INT = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });
const DEC = new Intl.NumberFormat("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Nilai sel sesuai jenis kolom (Rp, %, desimal, tanggal); kosong = "–". */
export function formatReportCell(value: ReportCell | undefined, column: Pick<ReportColumn, "type">): string {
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

/** Kolom angka: rata kanan dan tabular. */
export const isNumericColumn = (c: Pick<ReportColumn, "type">) => c.type !== "text" && c.type !== "date";
