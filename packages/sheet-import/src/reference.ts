/** Titik referensi untuk membaca Plus Code pendek & memeriksa koordinat yang janggal. */
import { DEFAULT_REFERENCE, parseCoordinate, type LatLng } from "@omvi/core";
import { text } from "./values";
import type { Cell } from "./workbook";

export interface Reference {
  point: LatLng;
  source: string;
}

/**
 * Titik referensi: konfigurasi (bernama `label`, bawaan "VITE_MAP_CENTER" untuk CLI), atau rata-rata koordinat
 * desimal di data itu sendiri, atau titik bawaan.
 */
export function chooseReference(configured: LatLng | null, rawCoords: Cell[], label = "VITE_MAP_CENTER"): Reference {
  if (configured) return { point: configured, source: label };
  const points = rawCoords
    .map((c) => parseCoordinate(text(c)))
    .filter((p): p is NonNullable<typeof p> => p !== null && p.source === "decimal" && p.inIndonesia);
  if (points.length) {
    const lat = points.reduce((s, p) => s + p.lat, 0) / points.length;
    const lng = points.reduce((s, p) => s + p.lng, 0) / points.length;
    return { point: { lat, lng }, source: `rata-rata ${points.length} koordinat desimal di data` };
  }
  return { point: DEFAULT_REFERENCE, source: "titik bawaan" };
}
