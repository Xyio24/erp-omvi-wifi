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
