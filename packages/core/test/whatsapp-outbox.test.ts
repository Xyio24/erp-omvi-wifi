import { describe, expect, it } from "vitest";
import {
  decideAfterFailure,
  isObsoleteBillingMessage,
  isStaleOutbox,
  STALE_OUTBOX_MAX_AGE_MS,
  staleOutboxCutoff,
  evaluateSendGate,
  formatLocalDateTime,
  localDayRange,
  OUTBOX_MAX_ATTEMPTS,
  randomSendDelayMs,
  remainingDailyQuota,
  retryBackoffMs,
  startOfLocalDay,
  type SendGateInput,
} from "../src";

describe("jeda acak antar pesan", () => {
  it("selalu di antara minimum dan maksimum (inklusif)", () => {
    expect(randomSendDelayMs(5, 20, () => 0)).toBe(5000);
    expect(randomSendDelayMs(5, 20, () => 0.999_999_999_9)).toBe(20_000);
    const mid = randomSendDelayMs(5, 20, () => 0.5);
    expect(mid).toBeGreaterThanOrEqual(5000);
    expect(mid).toBeLessThanOrEqual(20_000);
    for (let i = 0; i < 200; i++) {
      const d = randomSendDelayMs(1, 3);
      expect(d).toBeGreaterThanOrEqual(1000);
      expect(d).toBeLessThanOrEqual(3000);
    }
  });

  it("menangani min > max, nol, dan nilai negatif", () => {
    expect(randomSendDelayMs(20, 5, () => 0)).toBe(5000);
    expect(randomSendDelayMs(0, 0, () => 0.7)).toBe(0);
    expect(randomSendDelayMs(-3, -1, () => 0.5)).toBe(0);
  });
});

describe("kuota harian (Asia/Jakarta)", () => {
  it("sisa kuota tidak pernah negatif", () => {
    expect(remainingDailyQuota(200, 0)).toBe(200);
    expect(remainingDailyQuota(200, 199)).toBe(1);
    expect(remainingDailyQuota(200, 200)).toBe(0);
    expect(remainingDailyQuota(200, 250)).toBe(0);
  });

  it("awal hari lokal = 17:00 UTC hari sebelumnya untuk WIB", () => {
    expect(startOfLocalDay("2026-12-14").toISOString()).toBe("2026-12-13T17:00:00.000Z");
    expect(startOfLocalDay("2026-12-14", "UTC").toISOString()).toBe("2026-12-14T00:00:00.000Z");
    // Zona ber-DST: 29 Mar 2026 tengah malam masih CET (+01:00)
    expect(startOfLocalDay("2026-03-29", "Europe/Berlin").toISOString()).toBe("2026-03-28T23:00:00.000Z");
  });

  it("rentang hari mengikuti jam WIB, bukan UTC", () => {
    const lateNight = localDayRange(new Date("2026-12-14T16:59:59Z")); // 23:59:59 WIB
    expect(lateNight.day).toBe("2026-12-14");
    const midnight = localDayRange(new Date("2026-12-14T17:00:00Z")); // 00:00 WIB 15 Des
    expect(midnight.day).toBe("2026-12-15");
    expect(midnight.start.toISOString()).toBe("2026-12-14T17:00:00.000Z");
    expect(midnight.end.toISOString()).toBe("2026-12-15T17:00:00.000Z");
  });

  it("format waktu lokal untuk keterangan", () => {
    expect(formatLocalDateTime(new Date("2026-12-14T17:00:00Z"))).toBe("15 Des 2026 00.00");
    expect(formatLocalDateTime(new Date("2026-12-14T02:05:00Z"))).toBe("14 Des 2026 09.05");
  });
});

describe("percobaan ulang", () => {
  it("backoff eksponensial dengan batas atas", () => {
    expect([1, 2, 3, 4].map((a) => retryBackoffMs(a))).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(retryBackoffMs(20)).toBe(30 * 60_000);
    expect(retryBackoffMs(0)).toBe(30_000);
  });

  it("dicoba ulang sampai batas, lalu gagal", () => {
    const now = new Date("2026-12-14T03:00:00Z");
    const first = decideAfterFailure({ attempts: 1, kind: "retryable", now });
    expect(first).toEqual({ status: "queued", retryAt: new Date("2026-12-14T03:00:30Z") });
    expect(decideAfterFailure({ attempts: OUTBOX_MAX_ATTEMPTS - 1, kind: "retryable", now }).status).toBe("queued");
    expect(decideAfterFailure({ attempts: OUTBOX_MAX_ATTEMPTS, kind: "retryable", now })).toEqual({ status: "failed", reason: "max_attempts" });
  });

  it("error permanen & status tidak pasti tidak pernah dikirim ulang otomatis", () => {
    const now = new Date();
    expect(decideAfterFailure({ attempts: 1, kind: "permanent", now })).toEqual({ status: "failed", reason: "permanent" });
    expect(decideAfterFailure({ attempts: 1, kind: "uncertain", now })).toEqual({ status: "failed", reason: "uncertain" });
  });
});

describe("gerbang kirim", () => {
  const now = new Date("2026-12-14T03:00:00Z"); // 10:00 WIB
  const base: SendGateInput = {
    now,
    settings: { autoEnabled: true, minDelaySec: 5, maxDelaySec: 20, dailyLimit: 200 },
    wahaConfigured: true,
    sentToday: 10,
    nextSendAt: null,
  };

  it("kirim bila semua syarat terpenuhi", () => {
    expect(evaluateSendGate(base)).toEqual({ action: "send", remainingQuota: 190 });
    expect(evaluateSendGate({ ...base, session: { reachable: true, status: "WORKING" } })).toEqual({ action: "send", remainingQuota: 190 });
  });

  it("ditahan bila kirim otomatis mati atau WAHA belum dikonfigurasi", () => {
    const off = evaluateSendGate({ ...base, settings: { ...base.settings, autoEnabled: false } });
    expect(off).toMatchObject({ action: "hold", reason: "auto_disabled" });
    expect(off.action === "hold" && off.message).toContain("dimatikan");

    const noWaha = evaluateSendGate({ ...base, wahaConfigured: false, wahaProblem: "WAHA_URL belum diisi" });
    expect(noWaha).toMatchObject({ action: "hold", reason: "waha_not_configured" });
    expect(noWaha.action === "hold" && noWaha.message).toContain("WAHA_URL belum diisi");
  });

  it("batas harian: ditahan sampai tengah malam WIB", () => {
    const g = evaluateSendGate({ ...base, sentToday: 200 });
    expect(g).toMatchObject({ action: "hold", reason: "daily_limit" });
    if (g.action !== "hold") throw new Error("harus ditahan");
    expect(g.resumeAt?.toISOString()).toBe("2026-12-14T17:00:00.000Z");
    expect(g.message).toBe("Batas harian 200 pesan tercapai; dilanjutkan 15 Des 2026 00.00 WIB");
  });

  it("sesi WAHA tidak terjangkau / belum login -> ditahan", () => {
    const down = evaluateSendGate({ ...base, session: { reachable: false, error: "koneksi ditolak" } });
    expect(down).toMatchObject({ action: "hold", reason: "waha_unreachable" });
    const qr = evaluateSendGate({ ...base, session: { reachable: true, status: "SCAN_QR_CODE" } });
    expect(qr).toMatchObject({ action: "hold", reason: "session_not_ready" });
    expect(qr.action === "hold" && qr.message).toContain("scan QR");
    const stopped = evaluateSendGate({ ...base, session: { reachable: true, status: "STOPPED" } });
    expect(stopped.action === "hold" && stopped.message).toContain("STOPPED");
  });

  it("menunggu jeda acak sebelum pesan berikutnya", () => {
    const until = new Date(now.getTime() + 7000);
    expect(evaluateSendGate({ ...base, nextSendAt: until })).toEqual({ action: "wait", until });
    expect(evaluateSendGate({ ...base, nextSendAt: now })).toMatchObject({ action: "send" });
  });

  it("pengaturan dievaluasi sebelum sesi (hemat panggilan ke WAHA)", () => {
    const g = evaluateSendGate({
      ...base,
      settings: { ...base.settings, autoEnabled: false },
      session: { reachable: false, error: "x" },
    });
    expect(g).toMatchObject({ reason: "auto_disabled" });
  });
});

describe("pesan basi", () => {
  const now = new Date("2026-12-20T03:00:00Z");

  it("basi bila jadwal kirimnya lebih dari 24 jam lalu", () => {
    expect(staleOutboxCutoff(now).getTime()).toBe(now.getTime() - STALE_OUTBOX_MAX_AGE_MS);
    expect(isStaleOutbox(new Date("2026-12-19T02:59:59Z"), now)).toBe(true);
    expect(isStaleOutbox(new Date("2026-12-19T03:00:00Z"), now)).toBe(false);
    expect(isStaleOutbox(new Date("2026-12-20T02:00:00Z"), now)).toBe(false);
  });

  it("reminder tidak berlaku bila layanan sudah dibayar melewati jatuh tempo pesan", () => {
    const msg = { templateKey: "REMINDER_H2", reminderDueDate: "2026-12-17" };
    expect(isObsoleteBillingMessage(msg, { status: "active", nextDueDate: "2027-01-16" })).toBe(true);
    expect(isObsoleteBillingMessage(msg, { status: "active", nextDueDate: "2026-12-17" })).toBe(false);
    expect(isObsoleteBillingMessage(msg, { status: "isolated", nextDueDate: "2026-12-17" })).toBe(false);
    expect(isObsoleteBillingMessage({ templateKey: "REMINDER_H0", reminderDueDate: null }, { status: "active", nextDueDate: "2027-01-16" })).toBe(false);
  });

  it("ISOLIR tidak berlaku bila layanan tidak lagi terisolir; template lain tidak disentuh", () => {
    const msg = { templateKey: "ISOLIR", reminderDueDate: null };
    expect(isObsoleteBillingMessage(msg, { status: "active", nextDueDate: "2027-01-16" })).toBe(true);
    expect(isObsoleteBillingMessage(msg, { status: "isolated", nextDueDate: "2026-12-01" })).toBe(false);
    expect(isObsoleteBillingMessage({ templateKey: "AKTIVASI", reminderDueDate: null }, { status: "active", nextDueDate: null })).toBe(false);
  });
});
