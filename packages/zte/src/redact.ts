/** Penanda nilai rahasia di pratinjau, log, dan pesan error. */
export const MASK = "********";

/**
 * Ganti setiap kemunculan nilai rahasia dengan MASK. Nilai terpanjang diproses dulu supaya
 * rahasia yang saling mengandung tetap tertutup penuh. Nilai kosong diabaikan.
 */
export function redactSecrets(text: string, secrets: Iterable<string>): string {
  const list = [...new Set(secrets)].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of list) out = out.split(secret).join(MASK);
  return out;
}
