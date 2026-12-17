import { describe, expect, it } from "vitest";
import type { JobStatus, QueueStatusReport, RebootStatus, SystemStatus } from "../lib/types";
import { jobStatusMeta, rebootStatusMeta, systemVerdict, VERDICT_LABEL } from "./system-verdict";

const job = (p: Partial<JobStatus> = {}): JobStatus => ({
  available: true,
  state: "ok",
  warning: null,
  startedAt: "2026-12-17T19:00:00.000Z",
  finishedAt: "2026-12-17T19:05:00.000Z",
  lastSuccessAt: "2026-12-17T19:05:00.000Z",
  snapshotId: "abc123",
  durationSec: 300,
  dumpBytes: 1024,
  tables: 10,
  storageFiles: 3,
  envIncluded: true,
  keep: null,
  error: null,
  ...p,
});

const reboot = (p: Partial<RebootStatus> = {}): RebootStatus => ({
  available: true,
  stale: false,
  state: "none",
  requestId: null,
  requestedAt: null,
  kernelRunning: null,
  packages: [],
  approvedBy: null,
  approvedAt: null,
  windowStart: null,
  windowMinutes: null,
  blockedBy: null,
  ...p,
});

const status = (p: Partial<SystemStatus> = {}): SystemStatus => ({ configured: true, canApprove: true, backup: job(), restoreTest: job(), reboot: reboot(), ...p });

const queues = (health: "ok" | "warn" | "error", available = true): QueueStatusReport => ({
  available,
  error: null,
  checkedAt: "2026-12-18T01:00:00.000Z",
  prefix: "omvi-test",
  billingRuns: [],
  queues: [
    {
      name: "wa",
      label: "Pesan WhatsApp",
      health,
      reasons: [],
      counts: { waiting: 0, active: 0, delayed: 0, failed: 0 },
      oldestWaitingAgeSec: null,
      lastCompleted: null,
      lastFailed: null,
      schedulers: [],
    },
  ],
});

describe("putusan Status Server", () => {
  it("sehat: satu kalimat tanpa masalah", () => {
    const v = systemVerdict(status(), queues("ok"));
    expect(v.family).toBe("success");
    expect(v.label).toBe(VERDICT_LABEL.success);
    expect(v.sentence).toBe("Backup malam dan uji restore terakhir berhasil, tidak ada reboot tertunda, dan antrean job normal.");
  });

  it("tanpa akses antrean: antrean tidak disebut", () => {
    expect(systemVerdict(status()).sentence).toBe("Backup malam dan uji restore terakhir berhasil dan tidak ada reboot tertunda.");
  });

  it("masalah terberat disebut lebih dulu", () => {
    const v = systemVerdict(status({ backup: job({ warning: "overdue" }), restoreTest: job({ state: "failed" }) }), queues("warn"));
    expect(v.family).toBe("danger");
    expect(v.label).toBe("Bermasalah");
    expect(v.sentence).toBe("Uji restore terakhir gagal; backup malam terlambat; antrean Pesan WhatsApp perlu dicek.");
  });

  it("reboot menunggu persetujuan = perlu dicek", () => {
    const v = systemVerdict(status({ reboot: reboot({ state: "pending" }) }));
    expect(v.family).toBe("warning");
    expect(v.sentence).toContain("Reboot setelah update kernel menunggu persetujuan");
  });

  it("Valkey tidak terjangkau = bermasalah", () => {
    expect(systemVerdict(status(), queues("ok", false)).family).toBe("danger");
  });

  it("folder status belum dipasang = belum terpasang", () => {
    expect(systemVerdict(status({ configured: false })).label).toBe("Belum terpasang");
  });
});

describe("peta status kartu", () => {
  it("job", () => {
    expect(jobStatusMeta(job({ available: false, state: null }))).toEqual({ label: "Belum ada data", family: "neutral" });
    expect(jobStatusMeta(job({ state: "running", warning: "stuck" })).family).toBe("danger");
    expect(jobStatusMeta(job({ warning: "overdue" })).label).toBe("Terlambat");
    expect(jobStatusMeta(job()).label).toBe("Berhasil");
  });

  it("reboot", () => {
    const labels = { none: "Tidak ada", pending: "Menunggu", approved: "Disetujui", rebooting: "Reboot" };
    expect(rebootStatusMeta(reboot({ available: false }), labels).label).toBe("Pemantau belum terpasang");
    expect(rebootStatusMeta(reboot({ state: "pending" }), labels)).toEqual({ label: "Menunggu", family: "warning" });
  });
});
