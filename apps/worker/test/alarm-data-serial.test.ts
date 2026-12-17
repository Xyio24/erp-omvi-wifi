/**
 * Pemuat data mesin alarm berjalan di dalam SATU transaksi (satu koneksi). Query serentak pada satu koneksi
 * dilarang di pg 9 dan hanya diantrekan di pg 8 (peringatan "client is already executing a query"); tes ini
 * memastikan pemuat tidak pernah menjalankan dua query bersamaan lewat handle yang sama.
 */
import { describe, expect, it } from "vitest";
import { loadMonitoredDevices, loadOnuInputs, loadTopology } from "../src/alarm-data";

function serialProbe() {
  let inFlight = 0;
  let peak = 0;
  let calls = 0;
  const db = {
    async execute() {
      inFlight++;
      calls++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { rows: [] };
    },
  };
  return { db: db as never, stats: () => ({ peak, calls }) };
}

describe("pemuat data alarm: query berurutan pada satu koneksi", () => {
  it("loadTopology", async () => {
    const p = serialProbe();
    await loadTopology(p.db);
    expect(p.stats()).toEqual({ peak: 1, calls: 5 });
  });

  it("loadOnuInputs", async () => {
    const p = serialProbe();
    await loadOnuInputs(p.db, new Date(), 600_000, 900_000);
    expect(p.stats()).toEqual({ peak: 1, calls: 3 });
  });

  it("loadMonitoredDevices", async () => {
    const p = serialProbe();
    await loadMonitoredDevices(p.db);
    expect(p.stats()).toEqual({ peak: 1, calls: 2 });
  });
});
