/**
 * Ukuran kertas cetak kuitansi (murni, diuji). Dipasang sebagai <style> di halaman cetak.
 *
 * Struk 58 mm: dulu "size: 58mm auto". Nilai itu TIDAK sah (size menerima satu atau dua panjang, atau kata kunci
 * saja), jadi Chrome membuang seluruh deklarasi dan memakai kertas bawaan printer (A4/Letter): PDF sebelum
 * redesain berukuran 210 x 297 mm dengan struk sempit di pojok kiri atas. Panjang tetap seperti "58mm 297mm"
 * membuat printer thermal menggulung kertas sepanjang A4. Karena itu tinggi halaman dihitung dari tinggi isi
 * struk yang diukur di layar, ditambah margin dan sedikit cadangan supaya tidak pecah menjadi dua halaman.
 */
export type ReceiptPaper = "a5" | "58mm";

/** Margin halaman struk thermal (mm), juga dipakai saat menghitung tinggi. */
export const THERMAL_MARGIN_MM = 2;
/** Cadangan tinggi (mm): pembulatan baris dan perbedaan kecil tata letak layar dan cetak. */
export const THERMAL_SLACK_MM = 6;
/** Tinggi sebelum isi terukur (render pertama); tidak pernah dipakai untuk mencetak karena pengukuran terjadi sebelum cat. */
export const THERMAL_FALLBACK_MM = 200;
/** Batas tinggi masuk akal satu struk (mm). */
const THERMAL_MIN_MM = 60;
const THERMAL_MAX_MM = 1000;

const PX_PER_MM = 96 / 25.4;

/** Tinggi kertas struk (mm, bilangan bulat) dari tinggi isi dalam piksel CSS. */
export function thermalPageHeightMm(contentHeightPx: number | null | undefined): number {
  if (!contentHeightPx || !Number.isFinite(contentHeightPx) || contentHeightPx <= 0) return THERMAL_FALLBACK_MM;
  const mm = Math.ceil(contentHeightPx / PX_PER_MM) + THERMAL_MARGIN_MM * 2 + THERMAL_SLACK_MM;
  return Math.min(THERMAL_MAX_MM, Math.max(THERMAL_MIN_MM, mm));
}

/** Aturan @page per ukuran kertas. Untuk 58 mm, berikan tinggi isi terukur (px) bila sudah ada. */
export function receiptPageCss(paper: ReceiptPaper, contentHeightPx?: number | null): string {
  if (paper === "a5") return "@page { size: A5 portrait; margin: 10mm; }";
  return `@page { size: 58mm ${thermalPageHeightMm(contentHeightPx)}mm; margin: ${THERMAL_MARGIN_MM}mm; }`;
}
