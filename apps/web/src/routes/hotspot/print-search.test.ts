import { describe, expect, it } from "vitest";
import { hasPrintTarget, parseHotspotPrintSearch } from "./print-search";

const UUID = "11111111-2222-3333-4444-555555555555";

describe("parseHotspotPrintSearch + hasPrintTarget", () => {
  it("tanpa parameter: tidak ada target cetak (halaman tidak boleh memanggil API)", () => {
    expect(hasPrintTarget(parseHotspotPrintSearch({}))).toBe(false);
  });

  it("parameter tidak valid dibuang sehingga tetap tanpa target", () => {
    expect(hasPrintTarget(parseHotspotPrintSearch({ batchId: "bukan-uuid", ids: "x,y", from: "1" }))).toBe(false);
  });

  it("batchId atau ids yang valid menjadi target", () => {
    expect(hasPrintTarget(parseHotspotPrintSearch({ batchId: UUID }))).toBe(true);
    expect(hasPrintTarget(parseHotspotPrintSearch({ ids: `${UUID},abc` }))).toBe(true);
  });
});
