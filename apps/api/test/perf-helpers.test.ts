/** Pembantu performa: cache hasil singkat dan pembatas konkurensi tabel laporan. */
import { describe, expect, it, vi } from "vitest";
import { createTtlCache } from "../src/lib/ttl-cache";
import { mapLimit } from "../src/services/reports";

describe("createTtlCache", () => {
  it("permintaan bersamaan berbagi satu perhitungan, kunci berbeda dihitung sendiri", async () => {
    const cache = createTtlCache<number>(60_000);
    const compute = vi.fn(async () => 7);
    const [a, b] = await Promise.all([cache.get("x", compute), cache.get("x", compute)]);
    expect([a, b]).toEqual([7, 7]);
    expect(compute).toHaveBeenCalledTimes(1);
    await cache.get("y", compute);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("hasil kedaluwarsa dihitung ulang dan galat tidak disimpan", async () => {
    vi.useFakeTimers();
    try {
      const cache = createTtlCache<number>(1_000);
      const compute = vi.fn(async () => 1);
      await cache.get("k", compute);
      vi.advanceTimersByTime(1_500);
      await cache.get("k", compute);
      expect(compute).toHaveBeenCalledTimes(2);

      const flaky = vi.fn().mockRejectedValueOnce(new Error("gagal")).mockResolvedValue(5);
      await expect(cache.get("e", flaky)).rejects.toThrow("gagal");
      await expect(cache.get("e", flaky)).resolves.toBe(5);
      expect(flaky).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("TTL 0 mematikan cache; jumlah kunci dibatasi", async () => {
    const off = createTtlCache<number>(0);
    const compute = vi.fn(async () => 1);
    await off.get("a", compute);
    await off.get("a", compute);
    expect(compute).toHaveBeenCalledTimes(2);

    const small = createTtlCache<number>(60_000, 2);
    const c2 = vi.fn(async () => 1);
    for (const k of ["a", "b", "c"]) await small.get(k, c2);
    await small.get("a", c2); // "a" sudah terbuang
    expect(c2).toHaveBeenCalledTimes(4);
  });
});

describe("mapLimit", () => {
  it("hasil tetap berurutan dan konkurensi tidak melebihi batas", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([30, 5, 20, 1, 10], 2, async (ms) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, ms));
      running--;
      return ms * 2;
    });
    expect(out).toEqual([60, 10, 40, 2, 20]);
    expect(peak).toBe(2);
  });

  it("daftar kosong dan galat diteruskan", async () => {
    await expect(mapLimit([], 3, async () => 1)).resolves.toEqual([]);
    await expect(mapLimit([1, 2], 2, async (n) => { if (n === 2) throw new Error("x"); return n; })).rejects.toThrow("x");
  });
});
