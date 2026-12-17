import { describe, expect, it } from "vitest";
import { formatPageTitle, pickTitle, TITLE_PRIORITY_FALLBACK, TITLE_PRIORITY_PAGE } from "./page-title";

describe("judul tab peramban", () => {
  it("format judul", () => {
    expect(formatPageTitle("Pelanggan")).toBe("Pelanggan · OMVI ERP");
    expect(formatPageTitle("  ")).toBe("OMVI ERP");
  });

  it("judul halaman mengalahkan judul cadangan kerangka, apa pun urutan pemasangannya", () => {
    // Efek React: anak (PageHeader) dipasang lebih dulu, induk (kerangka) sesudahnya
    expect(
      pickTitle([
        { id: 1, title: "Profil Pelanggan Contoh · OMVI ERP", priority: TITLE_PRIORITY_PAGE },
        { id: 2, title: "Pelanggan · OMVI ERP", priority: TITLE_PRIORITY_FALLBACK },
      ]),
    ).toBe("Profil Pelanggan Contoh · OMVI ERP");
  });

  it("di antara prioritas yang sama, yang paling baru menang; tumpukan kosong = null", () => {
    expect(
      pickTitle([
        { id: 3, title: "A", priority: 1 },
        { id: 7, title: "B", priority: 1 },
      ]),
    ).toBe("B");
    expect(pickTitle([])).toBeNull();
  });
});
