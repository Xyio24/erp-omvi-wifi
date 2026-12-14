/**
 * Pengaturan MapLibre bersama untuk peta jaringan & pemilih koordinat.
 * Hanya boleh diimpor dari modul yang dimuat terpisah (lazy) supaya MapLibre (~1 MB) tidak masuk bundle utama.
 */
import { setWorkerUrl, type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

// MapLibre 6 memuat worker dari file terpisah di samping bundle-nya. Vite tidak ikut menyalin file itu,
// sehingga tanpa baris ini semua layer GeoJSON (ODP, pelanggan, garis) gagal dirender ("Worker failed to load").
setWorkerUrl(maplibreWorkerUrl);

/** Tipe data GeoJSON yang diterima MapLibre (tanpa bergantung pada @types/geojson global). */
export type GeoJSONData = Exclude<Parameters<GeoJSONSource["setData"]>[0], string>;

export const EMPTY_FC = { type: "FeatureCollection", features: [] } as unknown as GeoJSONData;

const OSM_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    },
  },
  layers: [{ id: "osm", type: "raster", source: "osm" }],
};

/** Ganti basemap lewat VITE_MAP_STYLE_URL (mis. style vector MapTiler/self-host). */
export const MAP_STYLE: string | StyleSpecification = import.meta.env.VITE_MAP_STYLE_URL || OSM_STYLE;

/** Escape teks untuk HTML popup (semua data dari server/pengguna wajib lewat sini). */
export function esc(v: unknown): string {
  return String(v ?? "–").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Baris "label: nilai" di popup; label dari kode, nilai di-escape. */
export function popupRow(label: string, value: unknown): string {
  return `<div class="flex justify-between gap-4"><span class="text-slate-500">${esc(label)}</span><span class="font-medium text-right">${esc(value)}</span></div>`;
}

export const ODP_COLORS = { full: "#dc2626", low: "#d97706", ok: "#16a34a" };
export const NODE_COLORS = { olt: "#0f172a", rk: "#0f766e" };
