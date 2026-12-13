/**
 * Kode aset ONT gaya sheet STOCK BARANG: PREFIX-NNN (F609V3-008, HGV5-001).
 * Counter "Last Number" per model disimpan di tabel ont_models dan dinaikkan secara transaksional.
 */
export function formatAssetCode(prefix: string, sequence: number, pad = 3): string {
  if (!/^[A-Z0-9]+$/i.test(prefix)) throw new Error(`Prefix aset tidak valid: ${prefix}`);
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error(`Nomor urut aset tidak valid: ${sequence}`);
  return `${prefix.toUpperCase()}-${String(sequence).padStart(pad, "0")}`;
}

export function parseAssetCode(code: string): { prefix: string; sequence: number } | null {
  const m = /^([A-Z0-9]+)-(\d+)$/i.exec(code.trim());
  if (!m) return null;
  return { prefix: m[1]!.toUpperCase(), sequence: Number(m[2]) };
}

/** Bersihkan GPON SN dari input manual ("SN:ZTEGC0E7D839" -> "ZTEGC0E7D839"). */
export function normalizeGponSn(input: string): string {
  return input
    .trim()
    .replace(/^SN\s*[:=]\s*/i, "")
    .replace(/\s+/g, "")
    .toUpperCase();
}
