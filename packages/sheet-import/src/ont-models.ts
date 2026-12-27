/** Pencocokan teks model modem di sheet ("Versi Modem", "Model ONT") dengan tabel ont_models. */

export interface OntModelRef {
  name: string;
  prefix: string;
}

/** Huruf kecil tanpa spasi & tanda baca: "ZTE F609 - V3" -> "ztef609v3". */
export function modelKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Model yang cocok: nama persis (abaikan spasi/tanda baca), prefix kode aset ("F609V3"),
 * atau akhiran nama yang unik ("HG8145V5" -> "HUAWEI HG8145V5"). Ambigu atau tidak dikenal -> null.
 */
export function matchOntModel<T extends OntModelRef>(raw: string | null | undefined, models: readonly T[]): T | null {
  if (!raw) return null;
  const key = modelKey(raw);
  if (!key) return null;
  const exact = models.filter((m) => modelKey(m.name) === key || modelKey(m.prefix) === key);
  if (exact.length) return exact.length === 1 ? exact[0]! : null;
  if (key.length < 5) return null;
  const bySuffix = models.filter((m) => modelKey(m.name).endsWith(key));
  return bySuffix.length === 1 ? bySuffix[0]! : null;
}

/** Merek yang tidak dipakai OMVI (hanya ZTE); pilihan modemnya tidak perlu dilaporkan. */
export function isUnusedBrand(raw: string | null | undefined): boolean {
  return Boolean(raw) && /fiber\s*-?\s*home|\bfh\s?[-\d]|^hg6\d{3}/i.test(raw!.trim());
}

/**
 * Teks yang tampak seperti serial number, bukan nama model ("ZTEGD1DA11A0", "FHTT12345678"):
 * satu kata tanpa spasi, minimal 10 karakter, campuran huruf dan angka. Pilihan model berisi spasi
 * ("ZTE F670L - 5G") atau pendek ("HG8145V5") tidak dianggap serial.
 */
export function looksLikeSerialNumber(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const s = raw.trim();
  return /^[A-Za-z0-9]{10,}$/.test(s) && /[A-Za-z]/.test(s) && /\d/.test(s);
}
