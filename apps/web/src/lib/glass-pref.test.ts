import { describe, expect, it } from "vitest";
import { defaultGlassPref, isChromiumEngine, parseGlassPref, resolveGlassRenderer, type RendererEnv } from "./glass-pref";

const env = (over: Partial<RendererEnv> = {}): RendererEnv => ({
  pref: "penuh",
  engineSupported: true,
  backdropSupported: true,
  reducedTransparency: false,
  ceiling: "engine",
  ...over,
});

describe("Efek kaca: pilihan bawaan", () => {
  it("Ringan di PWA teknisi dan perangkat lemah, Penuh selain itu", () => {
    expect(defaultGlassPref({ path: "/teknisi" })).toBe("ringan");
    expect(defaultGlassPref({ path: "/teknisi/wo/1" })).toBe("ringan");
    expect(defaultGlassPref({ path: "/teknisian" })).toBe("penuh");
    expect(defaultGlassPref({ deviceMemory: 4, hardwareConcurrency: 8 })).toBe("ringan");
    expect(defaultGlassPref({ deviceMemory: 8, hardwareConcurrency: 4 })).toBe("ringan");
    expect(defaultGlassPref({ deviceMemory: 8, hardwareConcurrency: 8, path: "/" })).toBe("penuh");
    expect(defaultGlassPref({})).toBe("penuh");
  });

  it("nilai tersimpan yang rusak diabaikan", () => {
    expect(parseGlassPref("ringan")).toBe("ringan");
    expect(parseGlassPref("PENUH")).toBeNull();
    expect(parseGlassPref(null)).toBeNull();
  });
});

describe("Efek kaca: renderer", () => {
  it("Penuh di Chromium memakai mesin, di peramban lain blur CSS", () => {
    expect(resolveGlassRenderer(env())).toBe("engine");
    expect(resolveGlassRenderer(env({ engineSupported: false }))).toBe("css");
  });

  it("Ringan selalu CSS, Mati selalu padat", () => {
    expect(resolveGlassRenderer(env({ pref: "ringan" }))).toBe("css");
    expect(resolveGlassRenderer(env({ pref: "mati" }))).toBe("solid");
  });

  it("transparansi berkurang dan peramban tanpa backdrop-filter memaksa padat", () => {
    expect(resolveGlassRenderer(env({ reducedTransparency: true }))).toBe("solid");
    expect(resolveGlassRenderer(env({ backdropSupported: false }))).toBe("solid");
  });

  it("batas atas halaman publik: css, tidak pernah mesin", () => {
    expect(resolveGlassRenderer(env({ ceiling: "css" }))).toBe("css");
    expect(resolveGlassRenderer(env({ ceiling: "css", pref: "mati" }))).toBe("solid");
  });
});

describe("deteksi Chromium", () => {
  it("Chrome dan Edge ya, Safari dan Firefox tidak", () => {
    expect(isChromiumEngine({ userAgent: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36" })).toBe(true);
    expect(isChromiumEngine({ userAgent: "x", userAgentData: { brands: [{ brand: "Chromium" }] } })).toBe(true);
    expect(isChromiumEngine({ userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" })).toBe(false);
    expect(isChromiumEngine({ userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0" })).toBe(false);
    expect(isChromiumEngine(undefined)).toBe(false);
  });
});
