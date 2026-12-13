/**
 * Deteksi jenis file upload dari MAGIC BYTES (isi file), bukan dari nama file atau
 * Content-Type kiriman klien. Hanya jenis di UPLOAD_FILE_TYPES yang diterima;
 * SVG, HTML, GIF, dan format lain selalu ditolak.
 */

export const UPLOAD_FILE_TYPES = {
  "image/jpeg": { ext: "jpg", label: "JPG", image: true },
  "image/png": { ext: "png", label: "PNG", image: true },
  "image/webp": { ext: "webp", label: "WebP", image: true },
  "image/heic": { ext: "heic", label: "HEIC", image: true },
  "image/heif": { ext: "heif", label: "HEIF", image: true },
  "application/pdf": { ext: "pdf", label: "PDF", image: false },
} as const;

export type UploadMimeType = keyof typeof UPLOAD_FILE_TYPES;
export type UploadFileExt = (typeof UPLOAD_FILE_TYPES)[UploadMimeType]["ext"];

export interface DetectedFileType {
  mime: UploadMimeType;
  ext: UploadFileExt;
}

/** Jumlah byte awal yang cukup untuk detectFileType. */
export const FILE_SNIFF_BYTES = 64;

export function isUploadMimeType(mime: string | null | undefined): mime is UploadMimeType {
  return typeof mime === "string" && Object.hasOwn(UPLOAD_FILE_TYPES, mime);
}

/** Foto yang bisa ditampilkan sebagai gambar (bukan PDF). */
export function isImageMimeType(mime: string | null | undefined): boolean {
  return isUploadMimeType(mime) && UPLOAD_FILE_TYPES[mime].image;
}

/** Daftar jenis yang diterima untuk pesan error/hint, mis. "JPG, PNG, WebP, HEIC, HEIF, atau PDF". */
export function uploadTypesLabel(): string {
  const labels = Object.values(UPLOAD_FILE_TYPES).map((t) => t.label);
  return `${labels.slice(0, -1).join(", ")}, atau ${labels.at(-1)}`;
}

const result = (mime: UploadMimeType): DetectedFileType => ({ mime, ext: UPLOAD_FILE_TYPES[mime].ext });

function startsWith(b: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (b.length < offset + signature.length) return false;
  return signature.every((v, i) => b[offset + i] === v);
}

function ascii(b: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...b.subarray(start, end));
}

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
/** "%PDF-" harus di byte pertama (tanpa sampah di depannya). */
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];

/** Brand ISO-BMFF untuk foto HEIC (iPhone) & HEIF umum. AVIF sengaja tidak diterima. */
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);
const HEIF_BRANDS = new Set(["mif1", "msf1"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

/** Kembalikan jenis file bila termasuk daftar yang diizinkan, selain itu null. */
export function detectFileType(bytes: Uint8Array): DetectedFileType | null {
  if (startsWith(bytes, JPEG)) return result("image/jpeg");
  if (startsWith(bytes, PNG)) return result("image/png");
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return result("image/webp");
  if (startsWith(bytes, PDF)) return result("application/pdf");
  return detectHeif(bytes);
}

/** Box "ftyp": [ukuran 4 byte][ "ftyp" ][major brand][minor version][compatible brands ...]. */
function detectHeif(b: Uint8Array): DetectedFileType | null {
  if (b.length < 16 || ascii(b, 4, 8) !== "ftyp") return null;
  const boxSize = ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0;
  if (boxSize < 16 || boxSize % 4 !== 0) return null;
  const major = ascii(b, 8, 12);
  const compatible: string[] = [];
  for (let i = 16; i + 4 <= Math.min(boxSize, b.length); i += 4) compatible.push(ascii(b, i, i + 4));

  if (HEIC_BRANDS.has(major)) return result("image/heic");
  if (HEIF_BRANDS.has(major)) {
    if (compatible.some((x) => AVIF_BRANDS.has(x))) return null;
    return result(compatible.some((x) => HEIC_BRANDS.has(x)) ? "image/heic" : "image/heif");
  }
  return null;
}

/**
 * Ukuran baru agar sisi terpanjang <= maxSide (rasio tetap, tidak pernah diperbesar).
 * Dipakai untuk memperkecil foto kamera di browser sebelum upload.
 */
export function scaleToFit(width: number, height: number, maxSide: number): { width: number; height: number } {
  if (!(width > 0 && height > 0 && maxSide > 0)) throw new Error("Ukuran gambar tidak valid");
  const ratio = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}
