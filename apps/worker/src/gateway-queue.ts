/**
 * Penjadwal & pelari antrean "payment-gateway-jobs".
 *
 * - expire: tiap menit; poll: tiap 5 menit (hanya bekerja bila ada charge provider sungguhan yang menunggu lama
 *   dan kunci API tersimpan); reconcile: harian pukul 00:10 Asia/Jakarta untuk KEMARIN.
 * - Pengejaran: bila rekonsiliasi kemarin belum ada (worker mati saat jadwal), diantrekan saat sinkron berikutnya.
 *   Aman ganda: tabel payment_gateway_reconciliations punya satu baris terjadwal per tanggal.
 * - Concurrency 1: job berjalan satu per satu.
 */
import { addDays, BUSINESS_TIMEZONE, GATEWAY_JOBS_QUEUE, todayLocal, type GatewayJobData, type GatewayJobName } from "@omvi/core";
import { and, eq, type Db } from "@omvi/db";
import { paymentGatewayReconciliations } from "@omvi/db/schema";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const GATEWAY_SCHEDULER_IDS: Record<GatewayJobName, string> = {
  expire: "gateway-expire-minutely",
  poll: "gateway-poll-5min",
  reconcile: "gateway-reconcile-daily",
};

export const GATEWAY_RECONCILE_CRON = "10 0 * * *";

export interface GatewayRunnerOptions {
  connection: ConnectionOptions;
  prefix: string;
  queueName?: string;
  db: Db;
  process: (data: GatewayJobData) => Promise<unknown>;
  syncMs?: number;
  onError?: (e: unknown) => void;
  now?: () => Date;
}

export interface GatewayRunner {
  queue: Queue;
  worker: Worker;
  syncSchedulers(): Promise<void>;
  close(): Promise<void>;
}

const jobOpts = { removeOnComplete: { count: 20 }, removeOnFail: { count: 50 } };

export async function startGatewayRunner(opts: GatewayRunnerOptions): Promise<GatewayRunner> {
  const name = opts.queueName ?? GATEWAY_JOBS_QUEUE;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  const clock = opts.now ?? (() => new Date());
  let catchUpFor = "";

  const data = (job: GatewayJobName): GatewayJobData => ({ job, trigger: "schedule", requestedBy: null });

  async function syncSchedulers() {
    await queue.upsertJobScheduler(GATEWAY_SCHEDULER_IDS.expire, { every: 60_000 }, { name: "expire", data: data("expire"), opts: jobOpts });
    await queue.upsertJobScheduler(GATEWAY_SCHEDULER_IDS.poll, { every: 5 * 60_000 }, { name: "poll", data: data("poll"), opts: jobOpts });
    await queue.upsertJobScheduler(GATEWAY_SCHEDULER_IDS.reconcile, { pattern: GATEWAY_RECONCILE_CRON, tz: BUSINESS_TIMEZONE }, { name: "reconcile", data: data("reconcile"), opts: jobOpts });

    // Pengejaran rekonsiliasi kemarin (sekali per tanggal per proses; claim di database mencegah ganda)
    const now = clock();
    const yesterday = addDays(todayLocal(now), -1);
    if (catchUpFor !== yesterday) {
      const [row] = await opts.db
        .select({ id: paymentGatewayReconciliations.id })
        .from(paymentGatewayReconciliations)
        .where(and(eq(paymentGatewayReconciliations.businessDate, yesterday), eq(paymentGatewayReconciliations.trigger, "schedule")));
      if (!row) await queue.add("catchup-reconcile", { ...data("reconcile"), businessDate: yesterday, requestedAt: now.toISOString() }, jobOpts);
      catchUpFor = yesterday;
    }
  }

  await syncSchedulers();
  const timer = setInterval(() => {
    syncSchedulers().catch((e) => opts.onError?.(e));
  }, opts.syncMs ?? 5 * 60_000);
  timer.unref();

  const worker = new Worker(name, async (job) => opts.process(job.data as GatewayJobData), { connection: opts.connection, prefix: opts.prefix, concurrency: 1 });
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
