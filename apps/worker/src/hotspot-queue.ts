/**
 * Worker BullMQ antrean "hotspot-actions" (voucher hotspot). Job diproses satu per satu (concurrency 1) supaya
 * hanya ada satu sesi tulis ke router pada satu waktu. Dua jenis job: {runId} (kirim/tarik/baca pemakaian dari
 * apps/api) dan job berkala "usage-tick" (pembacaan pemakaian terjadwal; jarak diatur di pengaturan hotspot).
 * Jalankan satu instance worker saja.
 */
import { HOTSPOT_ACTIONS_QUEUE, HOTSPOT_USAGE_TICK_JOB } from "@omvi/core";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type { HotspotActionOutcome, HotspotAttempt } from "./hotspot-actions";

export const HOTSPOT_USAGE_SCHEDULER_ID = "hotspot-usage-tick";
/** Pemicu setiap menit; jarak sebenarnya per router mengikuti pengaturan hotspot.usageIntervalMinutes. */
export const HOTSPOT_TICK_EVERY_MS = 60_000;

export interface HotspotActionRunnerOptions {
  connection: ConnectionOptions;
  /** Prefix kunci di Valkey (sama dengan API). */
  prefix: string;
  /** Nama antrean (tes memakai nama unik). */
  queueName?: string;
  tickEveryMs?: number;
  process: (data: unknown, attempt: HotspotAttempt) => Promise<HotspotActionOutcome>;
  tick: () => Promise<HotspotActionOutcome[]>;
  onOutcome?: (data: unknown, outcome: HotspotActionOutcome) => void;
  onError?: (e: unknown) => void;
}

export interface HotspotActionRunner {
  worker: Worker;
  queue: Queue;
  close(): Promise<void>;
}

/** Error untuk memicu percobaan ulang BullMQ (hasil belum dicatat). */
export class HotspotRetryError extends Error {
  override name = "HotspotRetryError";
}

export async function startHotspotActionRunner(opts: HotspotActionRunnerOptions): Promise<HotspotActionRunner> {
  const name = opts.queueName ?? HOTSPOT_ACTIONS_QUEUE;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  await queue.upsertJobScheduler(
    HOTSPOT_USAGE_SCHEDULER_ID,
    { every: opts.tickEveryMs ?? HOTSPOT_TICK_EVERY_MS },
    { name: HOTSPOT_USAGE_TICK_JOB, opts: { removeOnComplete: { count: 3 }, removeOnFail: 20 } },
  );
  const worker = new Worker(
    name,
    async (job) => {
      if (job.name === HOTSPOT_USAGE_TICK_JOB) {
        for (const outcome of await opts.tick()) opts.onOutcome?.({ runId: outcome.runId }, outcome);
        return { tick: true };
      }
      // attemptsMade = jumlah percobaan sebelumnya yang gagal
      const attempt: HotspotAttempt = { attempt: job.attemptsMade + 1, maxAttempts: Math.max(1, job.opts.attempts ?? 1) };
      const outcome = await opts.process(job.data, attempt);
      opts.onOutcome?.(job.data, outcome);
      if (outcome.retry) throw new HotspotRetryError(outcome.detail);
      return { status: outcome.status };
    },
    { connection: opts.connection, prefix: opts.prefix, concurrency: 1 },
  );
  worker.on("failed", (_job, err) => {
    if (!(err instanceof HotspotRetryError)) opts.onError?.(err);
  });
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();
  return {
    worker,
    queue,
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
