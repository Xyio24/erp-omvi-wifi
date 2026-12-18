/**
 * Daftarkan gambar penanda (map-paint.ts) dan label teks ke MapLibre. Digambar saat berjalan di kanvas, lalu
 * ImageData-nya diserahkan ke map.addImage: tidak ada URL gambar, jadi CSP produksi tidak berubah dan peta tidak
 * bergantung pada glyph/sprite server luar (basemap OSM raster tidak punya glyph untuk teks).
 */
import type { Map as MapLibreMap } from "maplibre-gl";
import { PALETTE } from "../../lib/palette";
import { MARKER_KEYS, MARKERS, ODP_LABEL_COUNT, OLT_LABEL, type MarkerKey } from "./map-paint";

/** Resolusi gambar: 2x supaya tajam di layar HP. */
const RATIO = 2;
const FONT = '600 12px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

function canvas2d(w: number, h: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = Math.ceil(w * RATIO);
  c.height = Math.ceil(h * RATIO);
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.scale(RATIO, RATIO);
  return ctx;
}

function markerImage(key: MarkerKey): ImageData | null {
  const spec = MARKERS[key];
  const ctx = canvas2d(spec.box, spec.box);
  if (!ctx || typeof Path2D === "undefined") return null;
  for (const p of spec.parts) {
    const path = new Path2D(p.d);
    if (p.fill) {
      ctx.fillStyle = p.fill;
      ctx.fill(path);
    }
    if (p.stroke) {
      ctx.strokeStyle = p.stroke;
      ctx.lineWidth = p.strokeWidth ?? 1;
      ctx.lineCap = "round";
      ctx.stroke(path);
    }
  }
  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
}

/** Label teks tinta 12px dengan halo putih 2px (15,46:1 di daratan OSM). */
function textImage(text: string): ImageData | null {
  const probe = canvas2d(1, 1);
  if (!probe) return null;
  probe.font = FONT;
  const w = Math.ceil(probe.measureText(text).width) + 8;
  const h = 18;
  const ctx = canvas2d(w, h);
  if (!ctx) return null;
  ctx.font = FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 4; // 2px di tiap sisi huruf
  ctx.strokeStyle = PALETTE.surface;
  ctx.strokeText(text, w / 2, h / 2);
  ctx.fillStyle = PALETTE.ink;
  ctx.fillText(text, w / 2, h / 2);
  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
}

/**
 * Pasang semua gambar yang belum ada di gaya peta. Aman dipanggil berulang. Mengembalikan false bila kanvas tidak
 * tersedia (lingkungan uji tanpa DOM): layer simbol lalu tidak tampil, peta tetap berjalan.
 */
export function registerMapImages(map: MapLibreMap): boolean {
  let ok = true;
  const add = (name: string, img: ImageData | null) => {
    if (map.hasImage(name)) return;
    if (!img) {
      ok = false;
      return;
    }
    map.addImage(name, img, { pixelRatio: RATIO });
  };
  for (const key of MARKER_KEYS) add(key, markerImage(key));
  for (let n = 0; n < ODP_LABEL_COUNT; n++) add(`odp-free-${n}`, textImage(n === 0 ? "penuh" : `${n} kosong`));
  add(OLT_LABEL, textImage("OLT"));
  return ok;
}
