/** Aturan data pelanggan (di luar format ID, lihat customer-id/). */

/**
 * NIK (Nomor Induk Kependudukan) = 16 digit. Spasi, titik, dan minus dari input diabaikan.
 * Kembalikan null bila kosong; lempar Error bila formatnya salah.
 */
export function normalizeNik(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const digits = input.replace(/[\s.-]/g, "");
  if (!digits) return null;
  if (!/^\d{16}$/.test(digits)) throw new Error("NIK harus 16 digit angka");
  return digits;
}

/** Penanda strategi untuk ID yang diisi manual oleh owner/super admin. */
export const MANUAL_CUSTOMER_ID_STRATEGY = "manual";

/**
 * ID pelanggan manual: tanpa spasi karena juga dipakai sebagai username PPPoE & deskripsi ONU.
 * Huruf, angka, titik, garis bawah, minus; diawali huruf/angka; maksimal 32 karakter.
 */
export const MANUAL_CUSTOMER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export function isValidManualCustomerId(code: string): boolean {
  return MANUAL_CUSTOMER_ID_PATTERN.test(code);
}

/** Escape wildcard LIKE/ILIKE (%, _, \) agar input pencarian dicari apa adanya. */
export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Bagian angka dari input pencarian yang tampak seperti nomor HP, dinormalkan ke awalan 62
 * (kolom phone disimpan sebagai 628xxxx). "0812-0000" -> "628120000". Null bila bukan nomor.
 */
export function phoneSearchDigits(input: string): string | null {
  const s = input.trim();
  if (!/^\+?[\d\s().-]+$/.test(s)) return null;
  let digits = s.replace(/\D/g, "");
  if (digits.length < 4) return null;
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  return digits;
}
