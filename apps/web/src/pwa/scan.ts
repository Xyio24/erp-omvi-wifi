/** Pemindaian SN ONT dari barcode/QR pada label perangkat (murni). */

/** SN GPON: 4 huruf kode vendor + 8 heksadesimal (aturan sama dengan gponSnSchema di @omvi/core). */
const SN_PATTERN = /(?<![A-Z0-9])[A-Z]{4}[0-9A-F]{8}(?![A-Z0-9])/;

/**
 * Ambil SN GPON dari isi barcode. Label ZTE kadang memuat teks lain ("SN:ZTEGC1234567 MAC:...").
 * Mengembalikan null bila tidak ada pola SN.
 */
export function extractGponSn(raw: string): string | null {
  const text = raw.toUpperCase();
  const m = SN_PATTERN.exec(text);
  return m ? m[0] : null;
}

interface BarcodeDetectorLike {
  new (opts?: { formats?: string[] }): unknown;
  getSupportedFormats?: () => Promise<string[]>;
}

/** BarcodeDetector tersedia (Chrome Android) — bila tidak, teknisi mengetik SN manual. */
export function supportsBarcodeScan(g: { BarcodeDetector?: BarcodeDetectorLike } = globalThis as never): boolean {
  return typeof g.BarcodeDetector === "function";
}
