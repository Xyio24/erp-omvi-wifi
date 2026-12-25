import { describe, expect, it } from "vitest";
import { CHUNK_RELOAD_WINDOW_MS, isChunkLoadError, shouldReload } from "./chunk-reload";

describe("galat chunk lama setelah rilis", () => {
  it("mengenali pesan galat impor dinamis di berbagai peramban", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://contoh.test/assets/map-abc.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /assets/x.css"))).toBe(true);
    expect(isChunkLoadError(new Error("Gagal memuat data"))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });

  it("muat ulang hanya sekali dalam jendela waktu", () => {
    const now = 1_000_000;
    expect(shouldReload(null, now)).toBe(true);
    expect(shouldReload(now - 1_000, now)).toBe(false);
    expect(shouldReload(now - CHUNK_RELOAD_WINDOW_MS - 1, now)).toBe(true);
    expect(shouldReload(Number.NaN, now)).toBe(true);
    // jam mundur (mis. jam HP disetel ulang): jangan terkunci selamanya
    expect(shouldReload(now + 60_000, now)).toBe(true);
  });
});
