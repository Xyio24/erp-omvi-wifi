import { describe, expect, it } from "vitest";
import { assessQueue, describeSchedule, QUEUE_RECENT_FAILURE_MS, QUEUE_STUCK_WAITING_MS, type QueueHealthInput } from "../src/ops";

const NOW = Date.parse("2026-12-15T10:00:00Z");
const base: QueueHealthInput = {
  waiting: 0,
  active: 0,
  delayed: 0,
  failed: 0,
  oldestWaitingAgeMs: null,
  lastFailedAtMs: null,
  schedulers: [],
  nowMs: NOW,
};

describe("assessQueue", () => {
  it("antrean kosong dan sehat = ok", () => {
    expect(assessQueue(base)).toEqual({ health: "ok", reasons: [] });
  });

  it("job menunggu lama tanpa yang aktif = error; bila ada yang aktif tetap ok", () => {
    const stuck = assessQueue({ ...base, waiting: 3, oldestWaitingAgeMs: QUEUE_STUCK_WAITING_MS + 1 });
    expect(stuck.health).toBe("error");
    expect(stuck.reasons[0]).toContain("3 job menunggu");
    expect(assessQueue({ ...base, waiting: 3, active: 1, oldestWaitingAgeMs: QUEUE_STUCK_WAITING_MS + 1 }).health).toBe("ok");
    expect(assessQueue({ ...base, waiting: 3, oldestWaitingAgeMs: 30_000 }).health).toBe("ok");
  });

  it("penjadwal interval tertinggal lebih dari 2 interval = error", () => {
    const every = 5 * 60_000;
    expect(assessQueue({ ...base, schedulers: [{ everyMs: every, nextRunAtMs: NOW - every }] }).health).toBe("ok");
    const late = assessQueue({ ...base, schedulers: [{ everyMs: every, nextRunAtMs: NOW - 2 * every - 1 }] });
    expect(late.health).toBe("error");
    expect(late.reasons[0]).toContain("penjadwal tertinggal");
  });

  it("penjadwal 3 detik diberi toleransi minimal 2 menit; cron 10 menit", () => {
    expect(assessQueue({ ...base, schedulers: [{ everyMs: 3000, nextRunAtMs: NOW - 90_000 }] }).health).toBe("ok");
    expect(assessQueue({ ...base, schedulers: [{ everyMs: 3000, nextRunAtMs: NOW - 130_000 }] }).health).toBe("error");
    expect(assessQueue({ ...base, schedulers: [{ everyMs: null, nextRunAtMs: NOW - 9 * 60_000 }] }).health).toBe("ok");
    expect(assessQueue({ ...base, schedulers: [{ everyMs: null, nextRunAtMs: NOW - 11 * 60_000 }] }).health).toBe("error");
    // jadwal di masa depan & tidak diketahui tidak pernah error
    expect(assessQueue({ ...base, schedulers: [{ everyMs: null, nextRunAtMs: NOW + 3_600_000 }, { everyMs: 1000, nextRunAtMs: null }] }).health).toBe("ok");
  });

  it("job gagal baru = warn; gagal lama tidak lagi dihitung; error mengalahkan warn", () => {
    expect(assessQueue({ ...base, failed: 2, lastFailedAtMs: NOW - 3_600_000 }).health).toBe("warn");
    expect(assessQueue({ ...base, failed: 2, lastFailedAtMs: NOW - QUEUE_RECENT_FAILURE_MS - 1 }).health).toBe("ok");
    const both = assessQueue({ ...base, failed: 1, lastFailedAtMs: NOW - 1000, waiting: 1, oldestWaitingAgeMs: QUEUE_STUCK_WAITING_MS + 1 });
    expect(both.health).toBe("error");
    expect(both.reasons).toHaveLength(2);
  });
});

describe("describeSchedule", () => {
  it("menulis interval dan cron dalam bahasa Indonesia", () => {
    expect(describeSchedule({ everyMs: 3000, pattern: null, tz: null })).toBe("tiap 3 detik");
    expect(describeSchedule({ everyMs: 300_000, pattern: null, tz: null })).toBe("tiap 5 menit");
    expect(describeSchedule({ everyMs: 3 * 3_600_000, pattern: null, tz: null })).toBe("tiap 3 jam");
    expect(describeSchedule({ everyMs: null, pattern: "5 0 * * *", tz: "Asia/Jakarta" })).toBe("cron 5 0 * * * (Asia/Jakarta)");
    expect(describeSchedule({ everyMs: null, pattern: null, tz: null })).toBe("tidak diketahui");
  });
});
