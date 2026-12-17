/**
 * Mode password PPPoE (keputusan pemilik #40a, 17 Des 2026): SATU password bersama untuk semua
 * pelanggan, termasuk pemasangan baru. Menggantikan keputusan #3 (password unik per layanan).
 *
 * Risiko yang sudah diterima pemilik: username PPPoE = ID pelanggan sehingga mudah ditebak, dan
 * pelanggan yang diisolir bisa memakai ID tetangga. Mitigasi: "only-one=yes" di semua profil PPP
 * MikroTik (docs/mikrotik.md).
 *
 * Aturan murni tanpa I/O. Password bersama disimpan terenkripsi di baris pengaturan tersembunyi
 * PPPOE_SHARED_KEY dan TIDAK PERNAH dikirim ke browser (hanya penanda "sudah diisi").
 */
import { z } from "zod";

export const PPPOE_MODES = ["shared", "unique"] as const;
export type PppoeMode = (typeof PPPOE_MODES)[number];

export const PPPOE_MODE_LABELS: Record<PppoeMode, string> = {
  shared: "Satu password bersama untuk semua pelanggan",
  unique: "Password unik per layanan (dibuat sistem)",
};

/** Pengaturan "pppoe" (tidak rahasia, ikut GET /settings). */
export interface PppoeSettings {
  mode: PppoeMode;
}

export const DEFAULT_PPPOE_SETTINGS: PppoeSettings = { mode: "shared" };

export const pppoeSettingsSchema = z.object({
  mode: z.enum(PPPOE_MODES).default(DEFAULT_PPPOE_SETTINGS.mode),
});

/** Kunci baris pengaturan rahasia (tidak ada di SETTING_SCHEMAS dan tidak dikirim lewat GET /settings). */
export const PPPOE_SHARED_KEY = "pppoe_shared";
export const PPPOE_HIDDEN_SETTING_KEYS: readonly string[] = [PPPOE_SHARED_KEY];

/** Panjang & karakter sama dengan password manual per layanan: aman untuk RouterOS dan CLI ZTE. */
export const PPPOE_SHARED_PASSWORD_MIN = 4;
export const PPPOE_SHARED_PASSWORD_MAX = 64;
/** Karakter yang tidak boleh ada di CLI ZTE (lihat @omvi/zte): tanda tanya, kutip, backslash, pipa, backtick. */
const ZTE_FORBIDDEN = /[?"'\\|`]/;

export function pppoeSharedPasswordIssue(password: string): string | null {
  if (password.length < PPPOE_SHARED_PASSWORD_MIN) return `Password PPPoE bersama minimal ${PPPOE_SHARED_PASSWORD_MIN} karakter`;
  if (password.length > PPPOE_SHARED_PASSWORD_MAX) return `Password PPPoE bersama maksimal ${PPPOE_SHARED_PASSWORD_MAX} karakter`;
  if (!/^[\x21-\x7E]+$/.test(password)) return "Password PPPoE bersama hanya karakter ASCII tanpa spasi";
  if (ZTE_FORBIDDEN.test(password)) return "Password PPPoE bersama tidak boleh memuat ? \" ' \\ | atau `";
  return null;
}

/** Isi berkas rahasia di PPPOE_SHARED_KEY (password terenkripsi AES-256-GCM). */
export interface PppoeSharedRecord {
  passwordEnc: string | null;
  updatedAt?: string | null;
}

export const PPPOE_SHARED_MISSING_MESSAGE =
  "Password PPPoE bersama belum diisi. Isi dulu di Pengaturan > Password PPPoE sebelum layanan diaktifkan atau secret router disinkronkan";

export const PPPOE_SHARED_REGENERATE_MESSAGE =
  "Mode password PPPoE bersama aktif: semua pelanggan memakai satu password yang sama, jadi password layanan tidak dibuat ulang. Ubah password bersama di Pengaturan > Password PPPoE (owner/super admin)";

export const PPPOE_SHARED_ROTATE_MESSAGE =
  "Mode password PPPoE bersama aktif: rotasi password per layanan (ONU + router) dinonaktifkan. Ubah password bersama di Pengaturan > Password PPPoE (owner/super admin)";

/** Apakah regenerate / rotasi password per layanan diizinkan pada mode ini. */
export function perServicePasswordChangeAllowed(mode: PppoeMode): boolean {
  return mode === "unique";
}

/**
 * Mode bersama: rotasi yang sudah terbuka tetap boleh diulang bila ONU sudah (onu_done) atau mungkin
 * (onu_unsure) memakai password baru, supaya ONU dan router bisa diselaraskan kembali. Rotasi yang ONU-nya
 * belum tersentuh (pending/failed) tidak diulang; batalkan saja.
 */
export function sharedModeRetryAllowed(status: string): boolean {
  return status === "onu_done" || status === "onu_unsure";
}

/** Fakta kesiapan: berapa layanan berbeda dari password bersama. */
export interface PppoeSharedFacts {
  mode: PppoeMode;
  hasSharedPassword: boolean;
  /** Layanan aktif/isolir/ditangguhkan yang password tersimpannya berbeda dari password bersama. */
  mismatchCount: number;
  /** Layanan aktif/isolir/ditangguhkan tanpa password tersimpan. */
  withoutPasswordCount: number;
}
