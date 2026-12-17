/**
 * Dekoder barcode murni JS untuk browser tanpa BarcodeDetector (iPhone Safari): Code 128, QR, dan DataMatrix
 * (label ONT). Memakai @zxing/library, tanpa WebAssembly, eval, maupun new Function, jadi jalan di bawah CSP produksi
 * (script-src 'self'). Pustaka dimuat malas (dynamic import) hanya saat pemindai teknisi dibuka.
 */
import type * as Zxing from "@zxing/library";

/** Bingkai piksel RGBA (urutan seperti ImageData dari canvas). */
export interface RgbaFrame {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface FrameDecoder {
  /** Teks barcode pertama yang terbaca di bingkai, atau null bila tidak ada. */
  decode(frame: RgbaFrame): string | null;
}

/** RGBA -> keabuan 8 bit (bobot hijau lebih besar, sama seperti zxing). */
export function rgbaToLuminance(frame: RgbaFrame): Uint8ClampedArray {
  const { data, width, height } = frame;
  if (data.length < width * height * 4) throw new RangeError("Data bingkai lebih pendek dari width x height x 4");
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = (data[p]! * 77 + data[p + 1]! * 150 + data[p + 2]! * 29) >> 8;
  }
  return out;
}

/** Skala bingkai video ke lebar maksimum (dekoding JS lambat pada gambar besar). */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxSide || longest === 0) return { width, height };
  const k = maxSide / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Adaptor zxing -> FrameDecoder. Modul disuntik supaya mudah diuji dan dimuat malas. */
export function createZxingDecoder(z: typeof Zxing): FrameDecoder {
  const reader = new z.MultiFormatReader();
  const hints = new Map<Zxing.DecodeHintType, unknown>();
  hints.set(z.DecodeHintType.POSSIBLE_FORMATS, [z.BarcodeFormat.CODE_128, z.BarcodeFormat.QR_CODE, z.BarcodeFormat.DATA_MATRIX]);
  hints.set(z.DecodeHintType.TRY_HARDER, true);
  reader.setHints(hints);

  return {
    decode(frame) {
      const source = new z.RGBLuminanceSource(rgbaToLuminance(frame), frame.width, frame.height);
      try {
        return reader.decode(new z.BinaryBitmap(new z.HybridBinarizer(source))).getText();
      } catch (e) {
        // Tidak ada barcode / checksum gagal di bingkai ini: wajar, coba bingkai berikutnya
        if (e instanceof z.NotFoundException || e instanceof z.ChecksumException || e instanceof z.FormatException) return null;
        throw e;
      } finally {
        reader.reset();
      }
    },
  };
}

/** Muat zxing (chunk terpisah) dan buat dekoder. Hanya dipanggil oleh pemindai teknisi. */
export async function loadFrameDecoder(): Promise<FrameDecoder> {
  return createZxingDecoder(await import("@zxing/library"));
}
