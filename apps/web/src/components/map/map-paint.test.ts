import { describe, expect, it } from "vitest";
import { MAP_PAINT, PALETTE } from "../../lib/palette";
import { CABLE_CLASS_META } from "./cable-style";
import { MARKER_KEYS, MARKERS, markerSvg } from "./map-paint";
import { gpsErrorMessage } from "./map-shared";
import { hopsFromCode, popupHtml } from "./popups";

const PAINT = new Set<string>([...Object.values(PALETTE), ...Object.values(MAP_PAINT)].map((v) => v.toUpperCase()));
/** Sumber paket peta (tanpa berkas uji) sebagai teks, untuk memeriksa warna lama. */
const SOURCES = import.meta.glob(["./*.ts", "./*.tsx", "!./*.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("penanda peta (map-paint.ts)", () => {
  it("setiap warna penanda berasal dari palette.ts", () => {
    for (const key of MARKER_KEYS) {
      for (const part of MARKERS[key].parts) {
        if (part.fill) expect(PAINT.has(part.fill.toUpperCase()), `${key} fill ${part.fill}`).toBe(true);
        if (part.stroke) expect(PAINT.has(part.stroke.toUpperCase()), `${key} stroke ${part.stroke}`).toBe(true);
      }
    }
  });

  it("setiap penanda punya tepi putih (casing) sebagai lapisan paling bawah", () => {
    for (const key of MARKER_KEYS) expect(MARKERS[key].parts[0]!.fill, key).toBe(MAP_PAINT.casing);
  });

  it("isolir: abu tua dengan gembok putih (bukan warna saja)", () => {
    const fills = MARKERS["cust-isolated"].parts.map((p) => p.fill);
    expect(fills).toContain(MAP_PAINT.customerIsolated);
    // casing + lingkaran + minimal dua bagian gembok putih (badan dan sengkang)
    expect(MARKERS["cust-isolated"].parts.filter((p) => p.fill === MAP_PAINT.casing || p.stroke === MAP_PAINT.casing).length).toBeGreaterThanOrEqual(3);
  });

  it("ODP penuh dan hampir penuh bertepi tinta; penuh membawa strip putih", () => {
    for (const key of ["odp-low", "odp-full"] as const) expect(MARKERS[key].parts.map((p) => p.fill)).toContain(MAP_PAINT.label);
    const full = MARKERS["odp-full"].parts;
    expect(full.map((p) => p.fill)).toContain(MAP_PAINT.odpFull);
    expect(full[full.length - 1]!.fill).toBe(MAP_PAINT.casing);
  });

  it("menunggu pasang: kuning selalu diapit tinta (kuning saja kurang kontras di daratan OSM)", () => {
    const fills = MARKERS["cust-pending"].parts.map((p) => p.fill);
    expect(fills.filter((f) => f === MAP_PAINT.customerPendingOutline).length).toBe(2);
  });

  it("markerSvg menghasilkan SVG lengkap tanpa nilai kosong", () => {
    for (const key of MARKER_KEYS) {
      const svg = markerSvg(key);
      expect(svg.startsWith("<svg")).toBe(true);
      expect(svg).not.toMatch(/undefined|NaN/);
    }
  });

  it("golongan kabel dibedakan tebal dan pola, satu warna (bukan warna per golongan)", () => {
    const metas = Object.values(CABLE_CLASS_META);
    const keys = new Set(metas.map((m) => `${m.width}:${m.legend}`));
    expect(keys.size).toBe(metas.length);
    for (const m of metas) expect([MAP_PAINT.cable, MAP_PAINT.cableUnknown]).toContain(m.color);
  });

  it("tidak ada warna lama yang sudah dipensiunkan di paket peta", () => {
    const retired = /#(db2777|e11d48|f97316|2563eb|16a34a|0f172a|99f6e4)\b/i;
    expect(Object.keys(SOURCES).length).toBeGreaterThan(5);
    for (const [name, text] of Object.entries(SOURCES)) expect(text, name).not.toMatch(retired);
  });
});

describe("popup peta", () => {
  it("hopsFromCode: ODP lengkap sampai port, kode rusak tanpa hop tebakan", () => {
    expect(hopsFromCode("TSTM 1.3.7.1.3", 5)).toEqual([
      { label: "PON", value: "1.3.7" },
      { label: "RK 1:8", value: "TSTM 1.3.7.1" },
      { label: "ODP 1:8", value: "TSTM 1.3.7.1.3" },
      { label: "Port", value: "5" },
    ]);
    expect(hopsFromCode("bukan kode")).toEqual([]);
    expect(hopsFromCode(null)).toEqual([]);
  });

  it("nilai dari server di-escape (tidak ada HTML mentah)", () => {
    const html = popupHtml({ kind: "customer", id: "x", code: "<b>C-1</b>", name: '<img src=x onerror="1">', status: "active", odpCode: "TSTM 1.3.7.1.3", odpPort: 2 });
    expect(html).not.toContain("<b>C-1</b>");
    expect(html).not.toContain("<img");
    expect(html).toContain("Buka profil pelanggan");
  });

  it("pelanggan tanpa identitas (role tanpa hak baca) tidak mendapat tautan profil", () => {
    const html = popupHtml({ kind: "customer", id: "x", status: "isolated" });
    expect(html).toContain("Rumah pelanggan");
    expect(html).toContain("Isolir");
    expect(html).not.toContain("data-customer-id");
  });
});

describe("galat GPS", () => {
  it("memakai pesan Indonesia per kode, bukan pesan bawaan browser", () => {
    expect(gpsErrorMessage({ code: 1 })).toBe("Izin lokasi ditolak. Izinkan akses lokasi di browser, lalu coba lagi.");
    expect(gpsErrorMessage({ code: 2 })).toBe("Lokasi belum terbaca. Coba lagi di tempat terbuka.");
    expect(gpsErrorMessage({ code: 3 })).toBe("GPS terlalu lama merespons. Coba lagi di tempat terbuka.");
  });
});
