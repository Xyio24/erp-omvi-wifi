/**
 * Bagian murni paket peta (tanpa impor MapLibre saat berjalan): escape HTML popup, baris popup, dan koleksi
 * kosong. Dipisah dari maplibre.ts supaya modul cat/popup/legenda bisa diuji di Node tanpa memuat MapLibre.
 */
import type { GeoJSONSource } from "maplibre-gl";

/** Tipe data GeoJSON yang diterima MapLibre (tanpa bergantung pada @types/geojson global). */
export type GeoJSONData = Exclude<Parameters<GeoJSONSource["setData"]>[0], string>;

export const EMPTY_FC = { type: "FeatureCollection", features: [] } as unknown as GeoJSONData;

/** Escape teks untuk HTML popup (semua data dari server/pengguna wajib lewat sini). Kosong = "Belum diisi". */
export function esc(v: unknown): string {
  return String(v ?? "Belum diisi").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Baris "label: nilai" di popup; label dari kode, nilai di-escape. Popup berlatar putih, jadi ink-muted sah (4,83:1). */
export function popupRow(label: string, value: unknown): string {
  return `<div class="flex justify-between gap-4"><span class="text-ink-muted">${esc(label)}</span><span class="text-right font-medium text-ink">${esc(value)}</span></div>`;
}

/** Judul popup (h2 di dalam dialog popup; mono untuk kode jaringan). */
export function popupTitle(text: unknown, mono = false): string {
  return `<h2 class="pr-8 text-sm font-semibold text-ink ${mono ? "font-mono" : ""}">${esc(text)}</h2>`;
}

/** Pengguna meminta gerak dikurangi: kamera melompat, tidak terbang. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
