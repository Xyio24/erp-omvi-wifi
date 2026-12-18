import { describe, expect, it } from "vitest";
import { parseMapSearch, searchMapFeatures } from "./map-search";

const pt = (lng: number, lat: number) => ({ type: "Point", coordinates: [lng, lat] });
const fc = {
  features: [
    { geometry: pt(106.8271, -6.1754), properties: { kind: "odp", id: "o1", code: "TSTM 1.3.7.1.3" } },
    { geometry: pt(106.8272, -6.1755), properties: { kind: "odp", id: "o2", code: "TSTM 1.3.7.1.4" } },
    { geometry: pt(106.8273, -6.1756), properties: { kind: "rk", id: "r1", code: "TSTM 1.3.7.1" } },
    { geometry: pt(106.8274, -6.1757), properties: { kind: "olt", id: "t1", name: "OLT Contoh" } },
    { geometry: pt(106.8275, -6.1758), properties: { kind: "customer", id: "c1", code: "C-0001", name: "Pelanggan Contoh" } },
    // Pelanggan tanpa identitas (role tanpa hak baca pelanggan) dan fitur non-titik: tidak bisa dicari
    { geometry: pt(106.8276, -6.1759), properties: { kind: "customer", id: "c2", status: "active" } },
    { geometry: { type: "LineString", coordinates: [] }, properties: { kind: "link", id: "l1", code: "TSTM 1.3.7.1" } },
  ],
};

describe("searchMapFeatures", () => {
  it("minimal 2 huruf", () => {
    expect(searchMapFeatures(fc, "t")).toEqual([]);
    expect(searchMapFeatures(undefined, "tstm")).toEqual([]);
  });

  it("kode persis lebih dulu, lalu awalan; infrastruktur sebelum pelanggan", () => {
    const hits = searchMapFeatures(fc, "tstm 1.3.7.1");
    expect(hits[0]).toMatchObject({ kind: "rk", label: "RK TSTM 1.3.7.1", center: [106.8273, -6.1756] });
    expect(hits.slice(1).map((h) => h.id)).toEqual(["o1", "o2"]);
  });

  it("tanpa beda huruf besar/kecil dan spasi ganda", () => {
    expect(searchMapFeatures(fc, "  TSTM   1.3.7.1.3 ")[0]).toMatchObject({ id: "o1", label: "ODP TSTM 1.3.7.1.3" });
  });

  it("pelanggan dicari dari kode atau nama; nama jadi teks kedua", () => {
    expect(searchMapFeatures(fc, "contoh").map((h) => h.id)).toEqual(["t1", "c1"]);
    expect(searchMapFeatures(fc, "c-00")[0]).toMatchObject({ id: "c1", label: "C-0001", detail: "Pelanggan Contoh" });
  });

  it("batas jumlah hasil", () => {
    expect(searchMapFeatures(fc, "tstm", 2)).toHaveLength(2);
  });

  it("parseMapSearch tetap menolak koordinat tidak valid", () => {
    expect(parseMapSearch({ lat: "x", lng: 106.8 }).lat).toBeUndefined();
  });
});
