/**
 * Keputusan pengecilan foto kamera (murni): sisi terpanjang maks. 1600 px, JPEG kualitas 0.8.
 * Bagian yang menyentuh canvas/DOM ada di capture.ts.
 */
import { scaleToFit } from "@omvi/core";

export const PHOTO_MAX_SIDE = 1600;
export const PHOTO_JPEG_QUALITY = 0.8;

export interface ResizePlan {
  width: number;
  height: number;
  /** true bila ukuran piksel diperkecil. */
  shrunk: boolean;
}

export function planResize(naturalWidth: number, naturalHeight: number, maxSide = PHOTO_MAX_SIDE): ResizePlan | null {
  if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || naturalWidth < 1 || naturalHeight < 1) return null;
  const { width, height } = scaleToFit(naturalWidth, naturalHeight, maxSide);
  return { width, height, shrunk: width < naturalWidth || height < naturalHeight };
}

/** Pakai hasil JPEG hanya bila foto diperkecil atau hasilnya tidak lebih besar dari aslinya. */
export function shouldUseCompressed(plan: ResizePlan, compressedBytes: number, originalBytes: number): boolean {
  return plan.shrunk || compressedBytes < originalBytes;
}

/** "IMG_001.HEIC" -> "IMG_001.jpg"; nama kosong -> "foto.jpg". */
export function jpegName(name: string): string {
  const base = name.replace(/\.[^./\\]*$/, "");
  return `${base || "foto"}.jpg`;
}
