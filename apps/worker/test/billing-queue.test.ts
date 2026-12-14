/**
 * Penjadwal job harian penagihan terhadap Valkey lokal (REDIS_URL): jadwal harian zona Asia/Jakarta
 * dibuat dari pengaturan, disinkronkan saat jam diubah / penjadwal dimatikan, dan job "Jalankan
 * sekarang" yang masuk antrean diproses. Prefix & nama antrean unik per tes, semua kunci dihapus
 * sesudahnya (Valkey dipakai bersama). Di CI tes ini wajib jalan; di lokal dilewati bila Valkey mati.
 */
import { randomUUID } from "node:crypto";
import { BILLING_JOBS_QUEUE, BUSINESS_TIMEZONE, type BillingJobData } from "@omvi/core";
import { and, createDb, eq } from "@omvi/db";
import { jobRuns, settings } from "@omvi/db/schema";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BILLING_SCHEDULER_IDS, findMissedScheduledJobs, startBillingJobsRunner } from "../src/billing-queue";
import { redisConnection } from "../src/redis";

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

async function redisReachable(): Promise<boolean> {
  const probe = new Redis(REDIS_URL, { lazyConnect: true, connectTimeout: 1500, maxRetriesPerRequest: 0, retryStrategy: () => null });
  probe.on("error", () => {});
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const reachable = await redisReachable();
if (!reachable && process.env.CI) throw new Error(`Valkey tidak bisa dihubungi di CI (${new URL(REDIS_URL).host})`);

const { db, pool } = createDb({ max: 3, applicationName: "omvi-worker-billing-queue-test" });
let redis: Redis;

async function putSetting(key: string, value: unknown) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
const setSchedule = (enabled: boolean, isolationRunAt: string, sendAt: string) =>
  Promise.all([
    putSetting("billing_jobs", { enabled, isolationRunAt, dismantleCandidateMonths: 3 }),
    putSetting("reminders", { offsetsDays: [2, 1], sendAt }),
  ]);

beforeAll(() => {
  if (reachable) redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
});
afterAll(async () => {
  await setSchedule(true, "00:10", "09:00");
  redis?.disconnect();
  await pool.end();
});

async function deleteKeys(pattern: string): Promise<string[]> {
  const found: string[] = [];
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 200);
    cursor = next;
    found.push(...keys);
  } while (cursor !== "0");
  if (found.length) await redis.del(...found);
  return found;
}

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Waktu tunggu habis");
}

describe.skipIf(!reachable)("penjadwal job harian di Valkey", () => {
  it("membuat jadwal harian Asia/Jakarta dari pengaturan, mengikuti perubahan jam, dan menghapusnya saat dimatikan", async () => {
    await setSchedule(true, "00:10", "09:00");
    const prefix = "omvi-uji";
    const queueName = `${BILLING_JOBS_QUEUE}-uji-${randomUUID()}`;
    const processed: BillingJobData[] = [];
    const errors: unknown[] = [];
    const runner = await startBillingJobsRunner({
      connection: redisConnection(REDIS_URL),
      prefix,
      queueName,
      db,
      syncMs: 60_000,
      catchUp: false,
      process: async (data) => {
        processed.push(data as BillingJobData);
      },
      onError: (e) => errors.push(e),
    });
    try {
      const schedulers = await runner.queue.getJobSchedulers();
      const byId = new Map(schedulers.map((s) => [s.key, s]));
      expect([...byId.keys()].sort()).toEqual(Object.values(BILLING_SCHEDULER_IDS).sort());
      expect(byId.get(BILLING_SCHEDULER_IDS.isolation)).toMatchObject({ pattern: "10 0 * * *", tz: BUSINESS_TIMEZONE });
      expect(byId.get(BILLING_SCHEDULER_IDS.deadline)).toMatchObject({ pattern: "10 0 * * *", tz: BUSINESS_TIMEZONE });
      expect(byId.get(BILLING_SCHEDULER_IDS.reminders)).toMatchObject({ pattern: "0 9 * * *", tz: BUSINESS_TIMEZONE });

      // Jam diubah di Pengaturan -> jadwal ikut berubah tanpa restart
      await setSchedule(true, "01:30", "08:15");
      await runner.syncSchedulers();
      const changed = new Map((await runner.queue.getJobSchedulers()).map((s) => [s.key, s]));
      expect(changed.get(BILLING_SCHEDULER_IDS.isolation)?.pattern).toBe("30 1 * * *");
      expect(changed.get(BILLING_SCHEDULER_IDS.reminders)?.pattern).toBe("15 8 * * *");
      expect((await runner.queue.getJobSchedulers()).length).toBe(3);

      // Penjadwal dimatikan -> semua jadwal dihapus
      await setSchedule(false, "01:30", "08:15");
      await runner.syncSchedulers();
      expect(await runner.queue.getJobSchedulers()).toEqual([]);

      // "Jalankan sekarang" dari API masuk antrean yang sama dan diproses worker
      await runner.queue.add("manual-all", { job: "all", trigger: "manual", requestedBy: null } satisfies BillingJobData);
      await waitFor(() => processed.length === 1, 15_000);
      expect(processed[0]).toMatchObject({ job: "all", trigger: "manual" });
      expect(errors).toEqual([]);
    } finally {
      await runner.close();
      for (const id of Object.values(BILLING_SCHEDULER_IDS)) await runner.queue.removeJobScheduler(id).catch(() => {});
      await deleteKeys(`${prefix}:${queueName}:*`);
    }
    expect(await deleteKeys(`${prefix}:${queueName}:*`)).toEqual([]);
  });

  it("mengejar job terjadwal yang terlewat (worker mati saat jam jadwal), sekali per job dan tidak untuk yang sudah selesai", async () => {
    await setSchedule(true, "00:10", "09:00");
    // 4 Mar 2031 10:00 WIB: jam isolir (00:10) dan reminder (09:00) sudah lewat
    const NOW = new Date("2031-03-04T03:00:00Z");
    const DAY = "2031-03-04";
    await db.delete(jobRuns).where(eq(jobRuns.businessDate, DAY));
    // reminders sudah selesai hari itu; isolation gagal baru saja (belum waktunya dicoba lagi)
    await db.insert(jobRuns).values([
      { name: "reminders", businessDate: DAY, trigger: "schedule", status: "success", startedAt: NOW, finishedAt: NOW },
      { name: "isolation", businessDate: DAY, trigger: "schedule", status: "failed", startedAt: NOW, finishedAt: new Date(NOW.getTime() - 60_000) },
    ]);
    const prefix = "omvi-uji";
    const queueName = `${BILLING_JOBS_QUEUE}-uji-${randomUUID()}`;
    const processed: BillingJobData[] = [];
    const runner = await startBillingJobsRunner({
      connection: redisConnection(REDIS_URL),
      prefix,
      queueName,
      db,
      syncMs: 60_000,
      now: () => NOW,
      process: async (data) => {
        processed.push(data as BillingJobData);
      },
    });
    try {
      // Gagal hanya 1 menit lalu (< jeda 10 menit): tidak dicoba; deadline belum punya run: dikejar
      await waitFor(() => processed.length === 1, 15_000);
      expect(processed[0]).toMatchObject({ job: "deadline", trigger: "schedule" });
      // Sinkron berikutnya tidak menumpuk job yang sama
      await runner.syncSchedulers();
      await new Promise((r) => setTimeout(r, 300));
      expect(processed).toHaveLength(1);
    } finally {
      await runner.close();
      for (const id of Object.values(BILLING_SCHEDULER_IDS)) await runner.queue.removeJobScheduler(id).catch(() => {});
      await deleteKeys(`${prefix}:${queueName}:*`);
      await db.delete(jobRuns).where(eq(jobRuns.businessDate, DAY));
    }
  });
});

describe("findMissedScheduledJobs", () => {
  const times = { isolation: "00:10", deadline: "00:10", reminders: "09:00" };
  const DAY = "2031-03-05";
  afterAll(() => db.delete(jobRuns).where(eq(jobRuns.businessDate, DAY)));

  it("sebelum jam jadwal tidak ada yang terlewat; sesudahnya semua tanpa run; run gagal lama dan run berjalan basi ikut", async () => {
    await db.delete(jobRuns).where(eq(jobRuns.businessDate, DAY));
    const at = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+07:00`);
    expect(await findMissedScheduledJobs(db, times, at("00:05"))).toEqual([]);
    expect(await findMissedScheduledJobs(db, times, at("08:59"))).toEqual(["isolation", "deadline"]);
    expect((await findMissedScheduledJobs(db, times, at("09:00"))).sort()).toEqual(["deadline", "isolation", "reminders"]);

    const t = at("09:30");
    await db.insert(jobRuns).values([
      { name: "isolation", businessDate: DAY, trigger: "schedule", status: "failed", startedAt: at("09:00"), finishedAt: at("09:01") },
      { name: "deadline", businessDate: DAY, trigger: "schedule", status: "running", startedAt: at("08:00") },
      { name: "reminders", businessDate: DAY, trigger: "schedule", status: "running", startedAt: at("09:25") },
    ]);
    expect((await findMissedScheduledJobs(db, times, t)).sort()).toEqual(["deadline", "isolation"]);
    // run manual tidak dihitung sebagai run terjadwal
    await db.delete(jobRuns).where(and(eq(jobRuns.businessDate, DAY), eq(jobRuns.name, "reminders")));
    await db.insert(jobRuns).values({ name: "reminders", businessDate: DAY, trigger: "manual", status: "success", startedAt: at("09:10"), finishedAt: at("09:11") });
    expect((await findMissedScheduledJobs(db, times, t)).sort()).toEqual(["deadline", "isolation", "reminders"]);
  });
});
