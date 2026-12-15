/**
 * Tata letak cetak kartu voucher (murni, bisa dites): kartu dibagi ke halaman A4 berisi kolom x baris.
 * Cetak lewat window.print() di browser; tidak ada PDF dari server.
 */
import { VOUCHER_CARD_GRID } from "@omvi/core";

export interface PrintPage<T> {
  index: number;
  cards: T[];
}

/** Bagi kartu ke halaman; kartu terakhir halaman tidak penuh dibiarkan (grid tetap rapi). */
export function paginateCards<T>(cards: readonly T[], perPage: number = VOUCHER_CARD_GRID.columns * VOUCHER_CARD_GRID.rows): PrintPage<T>[] {
  if (perPage < 1) throw new RangeError("Jumlah kartu per halaman harus >= 1");
  const pages: PrintPage<T>[] = [];
  for (let i = 0; i < cards.length; i += perPage) pages.push({ index: pages.length + 1, cards: cards.slice(i, i + perPage) });
  return pages;
}

/** CSS @page + grid; dipasang sebagai <style> di halaman cetak. */
export function printCss(columns: number = VOUCHER_CARD_GRID.columns, rows: number = VOUCHER_CARD_GRID.rows): string {
  return [
    "@page { size: A4 portrait; margin: 8mm; }",
    "@media print { html, body { background: #fff !important; } .no-print { display: none !important; } .sheet { box-shadow: none !important; margin: 0 !important; } }",
    `.sheet { display: grid; grid-template-columns: repeat(${columns}, 1fr); grid-auto-rows: calc((297mm - 16mm - 2mm) / ${rows}); gap: 2mm; width: 194mm; margin: 0 auto 8mm; break-after: page; page-break-after: always; }`,
    ".sheet:last-child { break-after: auto; page-break-after: auto; }",
    ".voucher-card { break-inside: avoid; }",
  ].join("\n");
}
