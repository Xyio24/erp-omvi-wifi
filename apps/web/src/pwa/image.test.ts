import { describe, expect, it } from "vitest";
import { jpegName, PHOTO_JPEG_QUALITY, PHOTO_MAX_SIDE, planResize, shouldUseCompressed } from "./image";

describe("pengecilan foto", () => {
  it("konstanta sesuai kebutuhan lapangan", () => {
    expect(PHOTO_MAX_SIDE).toBe(1600);
    expect(PHOTO_JPEG_QUALITY).toBe(0.8);
  });

  it("memperkecil sisi terpanjang ke 1600 px dengan rasio tetap", () => {
    expect(planResize(4000, 3000)).toEqual({ width: 1600, height: 1200, shrunk: true });
    expect(planResize(3000, 4000)).toEqual({ width: 1200, height: 1600, shrunk: true });
  });

  it("foto yang sudah kecil tidak diperbesar", () => {
    expect(planResize(800, 600)).toEqual({ width: 800, height: 600, shrunk: false });
    expect(planResize(1600, 1600)).toEqual({ width: 1600, height: 1600, shrunk: false });
  });

  it("ukuran tidak valid ditolak", () => {
    expect(planResize(0, 100)).toBeNull();
    expect(planResize(Number.NaN, 100)).toBeNull();
  });

  it("memakai hasil JPEG hanya bila diperkecil atau lebih kecil dari aslinya", () => {
    expect(shouldUseCompressed({ width: 1, height: 1, shrunk: true }, 900, 500)).toBe(true);
    expect(shouldUseCompressed({ width: 1, height: 1, shrunk: false }, 400, 500)).toBe(true);
    expect(shouldUseCompressed({ width: 1, height: 1, shrunk: false }, 600, 500)).toBe(false);
  });

  it("nama file menjadi .jpg", () => {
    expect(jpegName("IMG_001.HEIC")).toBe("IMG_001.jpg");
    expect(jpegName("foto.final.png")).toBe("foto.final.jpg");
    expect(jpegName("")).toBe("foto.jpg");
    expect(jpegName(".png")).toBe("foto.jpg");
  });
});
