/**
 * Pengaman stabilitas tes itu sendiri: pemulihan pengaturan antar berkas dan penunda tengah malam WIB.
 */
import { eq, restoreSettings, snapshotSettings } from "@omvi/db";
import { settings } from "@omvi/db/schema";
import { describe, expect, it } from "vitest";
import { msUntilWibMidnight, waitOutWibMidnight } from "../../../tools/clock-guard.mjs";
import { db } from "../src/db";

describe("pemulihan pengaturan antar berkas tes", () => {
  it("snapshot lalu restore mengembalikan nilai yang diubah dan menghapus kunci baru", async () => {
    const before = await snapshotSettings(db);
    const existing = before[0];
    expect(existing).toBeDefined();
    try {
      await db.update(settings).set({ value: { diubah: "oleh-tes" } }).where(eq(settings.key, existing!.key));
      await db.insert(settings).values({ key: "kunci_uji_isolasi", value: { x: 1 } });
      await restoreSettings(db, before);
      const after = await snapshotSettings(db);
      const byKey = (rows: typeof before) => Object.fromEntries(rows.map((r) => [r.key, r.value]));
      expect(byKey(after)).toEqual(byKey(before));
      expect(after.some((r) => r.key === "kunci_uji_isolasi")).toBe(false);
    } finally {
      await restoreSettings(db, before);
    }
  });
});

describe("penunda tengah malam WIB", () => {
  const wib = (iso: string) => Date.parse(`${iso}+07:00`);

  it("msUntilWibMidnight menghitung sisa waktu ke 00:00 WIB berikutnya", () => {
    expect(msUntilWibMidnight(wib("2026-12-15T23:55:00"))).toBe(5 * 60_000);
    expect(msUntilWibMidnight(wib("2026-12-15T00:00:00"))).toBe(86_400_000);
    expect(msUntilWibMidnight(wib("2026-12-31T23:59:59"))).toBe(1000);
  });

  it("menunggu sampai lewat tengah malam bila tersisa kurang dari jendela; tidak menunggu di luar jendela", async () => {
    const waits: number[] = [];
    const logs: string[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const waited = await waitOutWibMidnight({ windowMinutes: 10, now: () => wib("2026-12-15T23:55:00"), sleep, log: (m) => logs.push(m) });
    expect(waited).toBe(5 * 60_000 + 2000);
    expect(waits).toEqual([5 * 60_000 + 2000]);
    expect(logs[0]).toContain("tengah malam");
    expect(await waitOutWibMidnight({ windowMinutes: 10, now: () => wib("2026-12-15T12:00:00"), sleep, log: (m) => logs.push(m) })).toBe(0);
    expect(waits).toHaveLength(1);
  });

  it("OMVI_TEST_CLOCK_GUARD=off mematikan penundaan", async () => {
    const prev = process.env.OMVI_TEST_CLOCK_GUARD;
    process.env.OMVI_TEST_CLOCK_GUARD = "off";
    try {
      expect(await waitOutWibMidnight({ now: () => wib("2026-12-15T23:59:00"), sleep: async () => {} })).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.OMVI_TEST_CLOCK_GUARD;
      else process.env.OMVI_TEST_CLOCK_GUARD = prev;
    }
  });
});
