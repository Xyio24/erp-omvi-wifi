/**
 * Pengaturan MapLibre bersama untuk peta jaringan & pemilih koordinat.
 * Hanya boleh diimpor dari modul yang dimuat terpisah (lazy) supaya MapLibre (~1 MB) tidak masuk bundle utama.
 * Bagian murni (escape popup, koleksi kosong) ada di map-shared.ts dan diekspor ulang dari sini.
 */
import { setWorkerUrl, type Map as MapLibreMap, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "./map.css";
import { prefersReducedMotion } from "./map-shared";

export { EMPTY_FC, esc, popupRow, popupTitle, prefersReducedMotion, type GeoJSONData } from "./map-shared";

// MapLibre 6 memuat worker dari file terpisah di samping bundle-nya. Vite tidak ikut menyalin file itu,
// sehingga tanpa baris ini semua layer GeoJSON (ODP, pelanggan, garis) gagal dirender ("Worker failed to load").
// Worker ini modul ES (.mjs): server statis wajib mengirim .mjs sebagai text/javascript.
setWorkerUrl(maplibreWorkerUrl);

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

/**
 * Ganti basemap lewat VITE_MAP_STYLE_URL (mis. style vector MapTiler/self-host). Cat penanda hanya divalidasi untuk
 * basemap OSM bawaan (daratan #F2EFE9) dan putih; basemap lain perlu dihitung ulang kontrasnya (docs/design-system.md).
 */
export const MAP_STYLE: string | StyleSpecification = import.meta.env.VITE_MAP_STYLE_URL || OSM_STYLE;

/** Pindahkan kamera ke titik: flyTo, atau jumpTo bila gerak dikurangi (rencana 2.7). */
export function moveCamera(map: MapLibreMap, center: [number, number], zoom: number) {
  if (prefersReducedMotion()) map.jumpTo({ center, zoom });
  else map.flyTo({ center, zoom, duration: 800 });
}
