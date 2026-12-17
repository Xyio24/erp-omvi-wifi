import * as z from "@zxing/library";
import { describe, expect, it } from "vitest";
import { createZxingDecoder, fitWithin, rgbaToLuminance, type RgbaFrame } from "./scan-decoder";

const SN = "ZTEG00000001"; // SN fiktif

/** Matriks modul Code 128 (subset B) satu baris; pola bar/spasi memakai tabel standar milik pustaka. */
function code128Row(text: string): boolean[] {
  const patterns = (z.Code128Reader as unknown as { CODE_PATTERNS: number[][] }).CODE_PATTERNS;
  const codes = [104, ...[...text].map((ch) => ch.charCodeAt(0) - 32)];
  const checksum = codes.reduce((sum, c, i) => sum + (i === 0 ? c : c * i), 0) % 103;
  codes.push(checksum, 106); // 106 = stop
  const row: boolean[] = [];
  for (const code of codes) {
    patterns[code]!.forEach((w, i) => {
      for (let k = 0; k < w; k++) row.push(i % 2 === 0); // lebar bergantian: bar, spasi, bar, ...
    });
  }
  return row;
}

/** Render barcode menjadi bingkai RGBA hitam-putih dengan zona tenang. */
function renderFrame(format: z.BarcodeFormat, text: string, opts: { scale?: number; margin?: number; width?: number; height?: number } = {}): RgbaFrame {
  const { scale = 4, margin = 24 } = opts;
  const is1d = format === z.BarcodeFormat.CODE_128;
  const row = is1d ? code128Row(text) : null;
  const writer = format === z.BarcodeFormat.DATA_MATRIX ? new z.DataMatrixWriter() : new z.MultiFormatWriter();
  const matrix = row ? null : writer.encode(text, format, 0, 0, new Map());
  const mw = row ? row.length : matrix!.getWidth();
  const mh = row ? 1 : matrix!.getHeight();
  const bodyW = mw * scale;
  const bodyH = row ? 60 * 2 : mh * scale;
  const width = Math.max(opts.width ?? 0, bodyW + margin * 2);
  const height = Math.max(opts.height ?? 0, bodyH + margin * 2);
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const offX = Math.floor((width - bodyW) / 2);
  const offY = Math.floor((height - bodyH) / 2);
  for (let y = 0; y < bodyH; y++) {
    for (let x = 0; x < bodyW; x++) {
      const mx = Math.floor(x / scale);
      const dark = row ? row[mx]! : matrix!.get(mx, Math.floor(y / scale));
      if (!dark) continue;
      const p = ((offY + y) * width + offX + x) * 4;
      data[p] = data[p + 1] = data[p + 2] = 0;
    }
  }
  return { data, width, height };
}

describe("rgbaToLuminance", () => {
  it("hitam 0, putih 255, abu-abu di antaranya", () => {
    const frame: RgbaFrame = { data: new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 255]), width: 3, height: 1 };
    const lum = rgbaToLuminance(frame);
    expect(lum[0]).toBe(0);
    expect(lum[1]).toBeGreaterThanOrEqual(254);
    expect(lum[2]).toBeGreaterThan(120);
    expect(lum[2]).toBeLessThan(135);
  });
  it("menolak data yang lebih pendek dari ukuran bingkai", () => {
    expect(() => rgbaToLuminance({ data: new Uint8ClampedArray(8), width: 2, height: 2 })).toThrow(RangeError);
  });
});

describe("fitWithin", () => {
  it("tidak mengubah bingkai yang sudah kecil", () => {
    expect(fitWithin(640, 480, 960)).toEqual({ width: 640, height: 480 });
  });
  it("memperkecil dengan menjaga rasio", () => {
    expect(fitWithin(1920, 1080, 960)).toEqual({ width: 960, height: 540 });
    expect(fitWithin(1080, 1920, 960)).toEqual({ width: 540, height: 960 });
  });
});

describe("createZxingDecoder (Code 128, QR, DataMatrix)", () => {
  const decoder = createZxingDecoder(z);

  it("membaca Code 128", () => {
    expect(decoder.decode(renderFrame(z.BarcodeFormat.CODE_128, SN, { scale: 3 }))).toBe(SN);
  });
  it("membaca QR", () => {
    expect(decoder.decode(renderFrame(z.BarcodeFormat.QR_CODE, `SN:${SN}`, { scale: 5 }))).toBe(`SN:${SN}`);
  });
  it("membaca DataMatrix", () => {
    expect(decoder.decode(renderFrame(z.BarcodeFormat.DATA_MATRIX, SN, { scale: 8 }))).toBe(SN);
  });
  it("membaca barcode di bingkai yang lebih besar dengan latar putih", () => {
    expect(decoder.decode(renderFrame(z.BarcodeFormat.CODE_128, SN, { scale: 3, width: 640, height: 480 }))).toBe(SN);
  });
  it("mengembalikan null bila bingkai kosong, dan pembaca tetap bisa dipakai lagi", () => {
    const blank: RgbaFrame = { data: new Uint8ClampedArray(320 * 240 * 4).fill(255), width: 320, height: 240 };
    expect(decoder.decode(blank)).toBeNull();
    expect(decoder.decode(renderFrame(z.BarcodeFormat.QR_CODE, SN, { scale: 5 }))).toBe(SN);
  });
});
