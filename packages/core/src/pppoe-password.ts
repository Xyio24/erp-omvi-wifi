/**
 * Password PPPoE buatan sistem (unik per layanan).
 *
 * - Acak kriptografis (Web Crypto: tersedia di Node dan browser) dengan rejection sampling,
 *   jadi tidak ada bias modulo.
 * - Alfabet tanpa karakter yang mudah tertukar (0/O, 1/l/I) dan HANYA huruf & angka, sehingga
 *   aman dipakai di RouterOS (tanpa tanda kutip/$/\) maupun CLI ZTE (lihat PASSWORD_FORBIDDEN
 *   di @omvi/zte) tanpa perlu escape.
 * - Selalu memuat huruf besar, huruf kecil, dan angka.
 */

const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // tanpa I, O
const LOWER = "abcdefghijkmnpqrstuvwxyz"; // tanpa l, o
const DIGITS = "23456789"; // tanpa 0, 1

export const PPPOE_PASSWORD_ALPHABET = UPPER + LOWER + DIGITS;
export const PPPOE_PASSWORD_DEFAULT_LENGTH = 12;
export const PPPOE_PASSWORD_MIN_LENGTH = 10;
export const PPPOE_PASSWORD_MAX_LENGTH = 12;

/** Sumber byte acak; bisa diganti di tes. */
export type RandomBytes = (length: number) => Uint8Array;

const webCryptoBytes: RandomBytes = (length) => {
  const buf = new Uint8Array(length);
  globalThis.crypto.getRandomValues(buf);
  return buf;
};

/** Satu indeks acak seragam di [0, max) lewat rejection sampling. */
function randomIndex(max: number, random: RandomBytes): number {
  const limit = 256 - (256 % max);
  for (;;) {
    for (const b of random(32)) {
      if (b < limit) return b % max;
    }
  }
}

function pick(chars: string, random: RandomBytes): string {
  return chars[randomIndex(chars.length, random)]!;
}

/**
 * Buat password PPPoE acak. Panjang 10-12 karakter (bawaan 12).
 * @throws RangeError bila panjang di luar 10-12.
 */
export function generatePppoePassword(length = PPPOE_PASSWORD_DEFAULT_LENGTH, random: RandomBytes = webCryptoBytes): string {
  if (!Number.isInteger(length) || length < PPPOE_PASSWORD_MIN_LENGTH || length > PPPOE_PASSWORD_MAX_LENGTH) {
    throw new RangeError(`Panjang password PPPoE harus ${PPPOE_PASSWORD_MIN_LENGTH}-${PPPOE_PASSWORD_MAX_LENGTH} karakter`);
  }
  // Satu karakter dari tiap golongan dijamin ada, sisanya dari seluruh alfabet; lalu diacak (Fisher-Yates).
  const chars = [pick(UPPER, random), pick(LOWER, random), pick(DIGITS, random)];
  while (chars.length < length) chars.push(pick(PPPOE_PASSWORD_ALPHABET, random));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1, random);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join("");
}

/** Apakah password berbentuk hasil generatePppoePassword (untuk tes & pemeriksaan sanitasi). */
export function looksGeneratedPppoePassword(password: string): boolean {
  return (
    password.length >= PPPOE_PASSWORD_MIN_LENGTH &&
    password.length <= PPPOE_PASSWORD_MAX_LENGTH &&
    [...password].every((ch) => PPPOE_PASSWORD_ALPHABET.includes(ch))
  );
}
