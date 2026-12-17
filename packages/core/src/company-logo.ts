/**
 * Logo perusahaan untuk kuitansi (keputusan owner #54). Hanya PNG/JPEG/WebP (SVG ditolak: bisa memuat skrip),
 * maksimal 512 KB. Jenis file ditentukan dari magic bytes (detectFileType), bukan nama/Content-Type klien.
 */
import type { UploadMimeType } from "./file-type";

export const COMPANY_LOGO_MAX_BYTES = 512 * 1024;
export const COMPANY_LOGO_MIME_TYPES: readonly UploadMimeType[] = ["image/png", "image/jpeg", "image/webp"];
export const COMPANY_LOGO_TYPES_LABEL = "PNG, JPEG, atau WebP";
/** Panjang maksimal alamat perusahaan di pengaturan dan kuitansi. */
export const COMPANY_ADDRESS_MAX = 300;
/** Kunci baris settings yang menyimpan metadata logo (tidak masuk SETTING_SCHEMAS dan tidak dikirim ke browser). */
export const COMPANY_LOGO_SETTING_KEY = "company_logo";

export function isCompanyLogoMime(mime: string | null | undefined): mime is UploadMimeType {
  return typeof mime === "string" && (COMPANY_LOGO_MIME_TYPES as readonly string[]).includes(mime);
}
