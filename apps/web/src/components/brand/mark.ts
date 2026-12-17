/**
 * PROTOTYPE (owner A4, 17 Dec 2026): tanda logo sementara "OMVI NET", dibuat atas permintaan owner
 * ("gunakan logo prototype dulu. namun filenya bisa dipilih di bagian pengaturan"). Bisa diganti tanpa
 * kode lewat unggah logo perusahaan di Pengaturan; BrandLogo memakai logo unggahan bila ada.
 *
 * Bentuk: rantai serat (dua hop putih lalu simpul akhir biru cerah) di atas ubin tinta, menggemakan motif
 * "Jalur serat": aksen hanya di simpul akhir ("di sini"). Geometri di satu tempat ini dipakai komponen React
 * dan generator ikon statis (apps/web/tools/brand/render-icons.mjs), jadi favicon dan ikon PWA sama persis.
 * Berkas ini tanpa impor dan tanpa nilai warna: warna datang dari lib/palette.ts lewat markColors(), supaya
 * Node bisa memuatnya langsung (type stripping) dan heksadesimal tetap hanya di palette.ts.
 */

export const MARK_VIEWBOX = 32;

export const MARK = {
  tileRadius: 7,
  line: { d: "M8.5 23.5 23.5 8.5", width: 2.5 },
  hops: [
    { cx: 8.5, cy: 23.5, r: 2.25 },
    { cx: 16, cy: 16, r: 2.25 },
  ],
  end: { cx: 23.5, cy: 8.5, r: 4, ring: 2 },
} as const;

/** Teks merek prototipe (wordmark). */
export const WORDMARK = "OMVI NET";

export interface MarkColors {
  /** Ubin latar. */
  tile: string;
  /** Garis serat, hop, dan cincin simpul akhir. */
  line: string;
  /** Simpul akhir (aksen). */
  end: string;
}

/** Peta token palet ke warna tanda: ubin ink, garis surface (putih), simpul akhir primary. */
export function markColors(p: { ink: string; surface: string; primary: string }): MarkColors {
  return { tile: p.ink, line: p.surface, end: p.primary };
}

/**
 * SVG tanda sebagai string (untuk favicon dan render ikon). `scale` < 1 mengecilkan gambar di tengah ubin
 * penuh, untuk ikon maskable yang isinya harus di dalam zona aman 80%. `rounded: false` untuk ikon yang
 * sudutnya dipotong sistem operasi (maskable, apple-touch).
 */
export function markSvg(
  colors: MarkColors,
  { size = 32, scale = 1, rounded = true }: { size?: number; scale?: number; rounded?: boolean } = {},
): string {
  const v = MARK_VIEWBOX;
  const offset = (v - v * scale) / 2;
  const hops = MARK.hops.map((h) => `<circle cx="${h.cx}" cy="${h.cy}" r="${h.r}" fill="${colors.line}"/>`).join("");
  const end = `<circle cx="${MARK.end.cx}" cy="${MARK.end.cy}" r="${MARK.end.r}" fill="${colors.end}" stroke="${colors.line}" stroke-width="${MARK.end.ring}"/>`;
  const line = `<path d="${MARK.line.d}" stroke="${colors.line}" stroke-width="${MARK.line.width}" stroke-linecap="round" fill="none"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${v} ${v}">` +
    `<rect width="${v}" height="${v}" rx="${rounded ? MARK.tileRadius : 0}" fill="${colors.tile}"/>` +
    `<g transform="translate(${offset} ${offset}) scale(${scale})">${line}${hops}${end}</g></svg>`
  );
}
