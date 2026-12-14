/**
 * Penjadwal & pelari antrean "billing-jobs" (job harian penagihan).
 *
 * - Job scheduler BullMQ (zona Asia/Jakarta): isolir + batas masa isolir pada billing_jobs.isolationRunAt,
 *   reminder pada reminders.sendAt. Jadwal disinkronkan dengan pengaturan setiap syncMs (jam diubah di
 *   Pengaturan berlaku tanpa restart; penjadwal dimatikan = jadwal dihapus).
 * - Antrean yang sama menerima "Jalankan sekarang" dari API. Concurrency 1: job berjalan satu per satu.
 * - Dedupe satu-kali-per-tanggal ada di database (job_runs), bukan di Valkey: worker yang restart atau
 *   worker kedua tidak menjalankannya dua kali.
 */
import { BILLING_JOBS_QUEUE, BUSINESS_TIMEZONE, dailyCron, type BillingJobData, type BillingJobName } from "@omvi/core";
import type { Db } from "@omvi/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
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

  async function syncSchedulers() {
    const s = await readBillingSettings(opts.db);
    const signature = s.billingJobs.enabled ? `${s.billingJobs.isolationRunAt}|${s.reminders.sendAt}` : "off";
    if (signature === lastSignature) return;
    if (!s.billingJobs.enabled) {
      for (const id of Object.values(BILLING_SCHEDULER_IDS)) await queue.removeJobScheduler(id);
    } else {
      await schedule("isolation", s.billingJobs.isolationRunAt);
      await schedule("deadline", s.billingJobs.isolationRunAt);
      await schedule("reminders", s.reminders.sendAt);
    }
    lastSignature = signature;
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
