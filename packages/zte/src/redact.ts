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

/**
 * Lapisan kedua penyamaran: kata kunci rahasia di CLI ZTE ("... password XXX", "... key XXX", "psk XXX")
 * ditutup walau nilainya tidak ada di daftar rahasia. Dipakai untuk semua perintah/output yang disimpan.
 */
export function maskCliSecrets(text: string): string {
  return text.replace(/(?<![\w-])(password|passwd|pw|key|psk)(\s+|\s*[:=]\s*)(?!\*{8}(?:\s|$))\S+/gi, (_m, word: string, sep: string) => `${word}${sep}${MASK}`);
}

/** Samarkan nilai rahasia yang diketahui + kata kunci rahasia CLI. */
export function redactCliText(text: string, secrets: Iterable<string>): string {
  return maskCliSecrets(redactSecrets(text, secrets));
}
