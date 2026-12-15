import { describe, expect, it } from "vitest";
import { paginateCards, printCss } from "./print-layout";

describe("tata letak cetak voucher", () => {
  it("membagi kartu ke halaman A4 (3 x 8 = 24 kartu per halaman)", () => {
    const cards = Array.from({ length: 50 }, (_, i) => i + 1);
    const pages = paginateCards(cards);
    expect(pages.map((p) => p.cards.length)).toEqual([24, 24, 2]);
    expect(pages.map((p) => p.index)).toEqual([1, 2, 3]);
    expect(pages.flatMap((p) => p.cards)).toEqual(cards);
  });

  it("tanpa kartu tidak ada halaman; jumlah per halaman diatur; nilai tidak valid ditolak", () => {
    expect(paginateCards([])).toEqual([]);
    expect(paginateCards([1, 2, 3], 2).map((p) => p.cards)).toEqual([[1, 2], [3]]);
    expect(() => paginateCards([1], 0)).toThrow(RangeError);
  });

  it("CSS mengatur kertas A4 dan menyembunyikan kontrol saat dicetak", () => {
    const css = printCss();
    expect(css).toContain("@page { size: A4 portrait");
    expect(css).toContain("repeat(3, 1fr)");
    expect(css).toContain(".no-print { display: none !important; }");
    expect(printCss(2, 5)).toContain("repeat(2, 1fr)");
  });
});
