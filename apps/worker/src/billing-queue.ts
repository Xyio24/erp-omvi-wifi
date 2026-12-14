/**
 * Penjadwal & pelari antrean "billing-jobs" (job harian penagihan).
 *
 * - Job scheduler BullMQ (zona Asia/Jakarta): isolir + batas masa isolir pada billing_jobs.isolationRunAt,
 *   reminder pada reminders.sendAt. Jadwal disinkronkan dengan pengaturan setiap syncMs (jam diubah di
 *   Pengaturan berlaku tanpa restart; penjadwal dimatikan = jadwal dihapus).
 * - Antrean yang sama menerima "Jalankan sekarang" dari API. Concurrency 1: job berjalan satu per satu.
 * - Dedupe satu-kali-per-tanggal ada di database (job_runs), bukan di Valkey: worker yang restart atau
 *   worker kedua tidak menjalankannya dua kali.
 * - Pengejaran (catch-up): BullMQ tidak memutar ulang tick yang terlewat saat worker mati. Saat start dan
 *   di setiap sinkron, job yang jam jadwalnya hari ini sudah lewat tetapi belum punya run terjadwal
 *   (atau run-nya gagal > jeda coba ulang) langsung diantrekan. Aman ganda: claim() di database menjamin
 *   paling banyak satu eksekusi per (job, tanggal).
 */
import { BILLING_JOBS_QUEUE, BILLING_JOB_NAMES, BUSINESS_TIMEZONE, dailyCron, todayLocal, type BillingJobData, type BillingJobName } from "@omvi/core";
import { and, eq, type Db } from "@omvi/db";
import { jobRuns } from "@omvi/db/schema";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { STALE_RUNNING_MS } from "./billing-jobs";
import { readBillingSettings } from "./billing-settings";

export const BILLING_SCHEDULER_IDS: Record<BillingJobName, string> = {
  isolation: "billing-isolation-daily",
  reminders: "billing-reminders-daily",
  deadline: "billing-deadline-daily",
};

export interface BillingJobsRunnerOptions {
  connection: ConnectionOptions;
  prefix: string;
  queueName?: string;
  db: Db;
  process: (data: unknown) => Promise<unknown>;
  /** Sinkron jadwal dengan pengaturan (ms). */
  syncMs?: number;
  onError?: (e: unknown) => void;
  /** Kejar job terjadwal yang terlewat (bawaan true). */
  catchUp?: boolean;
  /** Jeda minimal sebelum run terjadwal yang gagal dicoba lagi oleh pengejaran (ms, bawaan 10 menit). */
  retryFailedAfterMs?: number;
  now?: () => Date;
}

export const CATCH_UP_RETRY_FAILED_MS = 10 * 60_000;

/** Jam:menit sekarang di zona bisnis, "HH:MM". */
function localClock(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: BUSINESS_TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("hour")}:${get("minute")}`;
}

/** Job yang jam jadwalnya hari ini sudah lewat tetapi belum selesai (tanpa run terjadwal, atau gagal cukup lama). */
export async function findMissedScheduledJobs(
  db: Db,
  times: Record<BillingJobName, string>,
  now: Date,
  retryFailedAfterMs = CATCH_UP_RETRY_FAILED_MS,
): Promise<BillingJobName[]> {
  const today = todayLocal(now);
  const clock = localClock(now);
  const missed: BillingJobName[] = [];
  for (const job of BILLING_JOB_NAMES) {
    if (clock < times[job]) continue; // jam jadwal hari ini belum tiba (HH:MM seragam, urutan teks = urutan waktu)
    const [run] = await db
      .select({ status: jobRuns.status, startedAt: jobRuns.startedAt, finishedAt: jobRuns.finishedAt })
      .from(jobRuns)
      .where(and(eq(jobRuns.name, job), eq(jobRuns.businessDate, today), eq(jobRuns.trigger, "schedule")));
    if (!run) missed.push(job);
    else if (run.status === "failed" && (!run.finishedAt || now.getTime() - run.finishedAt.getTime() >= retryFailedAfterMs)) missed.push(job);
    else if (run.status === "running" && now.getTime() - run.startedAt.getTime() >= STALE_RUNNING_MS) missed.push(job); // ditinggal worker yang mati
    // success = selesai; running baru = sedang berjalan. claim() yang memutuskan ambil alih.
  }
  return missed;
}

export interface BillingJobsRunner {
  queue: Queue;
  worker: Worker;
  /** Samakan jadwal dengan pengaturan sekarang (dipanggil saat start dan berkala). */
  syncSchedulers(): Promise<void>;
  close(): Promise<void>;
}

export async function startBillingJobsRunner(opts: BillingJobsRunnerOptions): Promise<BillingJobsRunner> {
  const name = opts.queueName ?? BILLING_JOBS_QUEUE;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  let lastSignature = "";
  const clock = opts.now ?? (() => new Date());
  const catchUpEnabled = opts.catchUp ?? true;
  const retryFailedAfterMs = opts.retryFailedAfterMs ?? CATCH_UP_RETRY_FAILED_MS;
  /** Pengejaran terakhir per job+tanggal (cegah menumpuk job yang sama di antrean tiap sinkron). */
  const lastCatchUp = new Map<string, number>();

  const schedule = (job: BillingJobName, time: string) =>
    queue.upsertJobScheduler(
      BILLING_SCHEDULER_IDS[job],
      { pattern: dailyCron(time), tz: BUSINESS_TIMEZONE },
      {
        name: job,
        data: { job, trigger: "schedule", requestedBy: null, requestedAt: new Date().toISOString() } satisfies BillingJobData,
        opts: { removeOnComplete: { count: 30 }, removeOnFail: { count: 100 } },
      },
    );

  /** Antrekan job terjadwal yang terlewat hari ini (worker mati / deploy saat jam jadwal). */
  async function catchUp(s: Awaited<ReturnType<typeof readBillingSettings>>) {
    const now = clock();
    const times = { isolation: s.billingJobs.isolationRunAt, deadline: s.billingJobs.isolationRunAt, reminders: s.reminders.sendAt };
    const today = todayLocal(now);
    for (const job of await findMissedScheduledJobs(opts.db, times, now, retryFailedAfterMs)) {
      const key = `${job}|${today}`;
      const last = lastCatchUp.get(key);
      if (last !== undefined && now.getTime() - last < retryFailedAfterMs) continue;
      lastCatchUp.set(key, now.getTime());
      await queue.add(`catchup-${job}`, { job, trigger: "schedule", requestedBy: null, requestedAt: now.toISOString() } satisfies BillingJobData, {
        removeOnComplete: { count: 30 },
        removeOnFail: { count: 100 },
      });
    }
    for (const key of lastCatchUp.keys()) if (!key.endsWith(`|${today}`)) lastCatchUp.delete(key);
  }

  async function syncSchedulers() {
    const s = await readBillingSettings(opts.db);
    const signature = s.billingJobs.enabled ? `${s.billingJobs.isolationRunAt}|${s.reminders.sendAt}` : "off";
    if (signature !== lastSignature) {
      if (!s.billingJobs.enabled) {
        for (const id of Object.values(BILLING_SCHEDULER_IDS)) await queue.removeJobScheduler(id);
      } else {
        await schedule("isolation", s.billingJobs.isolationRunAt);
        await schedule("deadline", s.billingJobs.isolationRunAt);
        await schedule("reminders", s.reminders.sendAt);
      }
      lastSignature = signature;
    }
    if (catchUpEnabled && s.billingJobs.enabled) await catchUp(s);
  }

  await syncSchedulers();
  const timer = setInterval(() => {
    syncSchedulers().catch((e) => opts.onError?.(e));
  }, opts.syncMs ?? 60_000);
  timer.unref();

  const worker = new Worker(name, async (job) => opts.process(job.data), { connection: opts.connection, prefix: opts.prefix, concurrency: 1 });
  worker.on("failed", (_job, err) => opts.onError?.(err));
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();

  return {
    queue,
    worker,
    syncSchedulers,
    async close() {
      clearInterval(timer);
      await worker.close();
      await queue.close();
    },
  };
}
