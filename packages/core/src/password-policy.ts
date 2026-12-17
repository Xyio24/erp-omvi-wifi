/**
 * Kebijakan password akun login staf (murni, tanpa Node API). Dipakai API saat membuat akun,
 * mengganti password, dan oleh formulir di web (pesan yang sama).
 *
 * Aturan sengaja ringkas dan bisa dipenuhi staf non-teknis: panjang (bukan campuran simbol) yang utama.
 * Nilai bawaan dibahas di docs/keamanan.md (minimal 8 karakter sejak keputusan owner #128; sebelumnya 10).
 */

export const PASSWORD_MIN_LENGTH = 8;
/** Batas atas: hash scrypt memproses seluruh masukan, jadi masukan sangat panjang = beban CPU. */
export const PASSWORD_MAX_LENGTH = 128;

/** Password yang paling sering dipakai (huruf kecil, 8 karakter ke atas, termasuk variasi umum yang pendek). */
const COMMON = new Set([
  // Variasi pendek (8-9 karakter) yang masuk jangkauan sejak batas minimal turun ke 8
  "password",
  "password1",
  "passw0rd1",
  "12345678",
  "123456789",
  "87654321",
  "12341234",
  "qwerty123",
  "qwertyui",
  "asdfghjk",
  "zxcvbnm12",
  "1q2w3e4r",
  "abcd1234",
  "abc123456",
  "iloveyou",
  "welcome1",
  "admin123",
  "admin1234",
  "rahasia1",
  "sandi123",
  "indonesia",
  "omvi1234",
  "omviwifi",
  "wifi1234",
  "password12",
  "password123",
  "password1234",
  "passw0rd123",
  "1234567890",
  "12345678910",
  "123456789012",
  "0123456789",
  "qwertyuiop",
  "qwerty12345",
  "qwerty123456",
  "asdfghjkl1",
  "asdfghjklqwe",
  "1q2w3e4r5t",
  "abcdefghij",
  "abc1234567",
  "iloveyou12",
  "admin12345",
  "admin123456",
  "administrator",
  "welcome123",
  "welcome1234",
  "rahasia123",
  "rahasia1234",
  "sandi12345",
  "katasandi",
  "katasandi1",
  "katasandi123",
  "indonesia123",
  "indonesia1234",
  "omvi123456",
  "omvi1234567",
  "omviwifi123",
  "wifi123456",
]);

export interface PasswordContext {
  email?: string | undefined;
  name?: string | undefined;
}

/** Daftar alasan password ditolak (kosong = lolos). */
export function passwordPolicyIssues(password: string, context: PasswordContext = {}): string[] {
  const issues: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) issues.push(`Password minimal ${PASSWORD_MIN_LENGTH} karakter`);
  if (password.length > PASSWORD_MAX_LENGTH) issues.push(`Password maksimal ${PASSWORD_MAX_LENGTH} karakter`);
  if (issues.length) return issues;

  const lower = password.toLowerCase();
  if (new Set(lower).size < 4) issues.push("Password terlalu sederhana (terlalu sedikit karakter berbeda)");
  if (COMMON.has(lower)) issues.push("Password terlalu umum, pilih yang lain");
  if (/^(?:0123456789|1234567890|12345678|abcdefgh|abcdefghij|qwertyui|qwertyuiop)/.test(lower) && lower.length <= 12) issues.push("Password berupa urutan yang mudah ditebak");

  const local = context.email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) issues.push("Password tidak boleh memuat bagian depan email");
  const name = context.name?.trim().toLowerCase().replace(/\s+/g, "");
  if (name && name.length >= 4 && lower.includes(name)) issues.push("Password tidak boleh memuat nama pegawai");
  return issues;
}

/** Pesan tunggal untuk respons error (alasan pertama), atau null bila lolos. */
export function passwordPolicyMessage(password: string, context: PasswordContext = {}): string | null {
  return passwordPolicyIssues(password, context)[0] ?? null;
}
