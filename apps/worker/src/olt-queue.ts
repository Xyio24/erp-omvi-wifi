/**
 * Worker BullMQ antrean "olt-actions" (aksi OLT ZTE). Job diproses satu per satu (concurrency 1) supaya hanya
 * ada satu sesi CLI ke OLT pada satu waktu. Percobaan ulang hanya untuk aksi baca (opsi job diatur apps/api).
 * Jalankan satu instance worker saja.
 */
import { NETWORK_ACTIONS_QUEUE, NETWORK_JOB_RETRY_OPTIONS, OLT_ACTIONS_QUEUE, type NetworkJobData } from "@omvi/core";
import { Queue, Worker, type ConnectionOptions, type JobsOptions } from "bullmq";
import type { OltActionOutcome, OltAttempt } from "./olt-actions";

export interface OltActionRunnerOptions {
  connection: ConnectionOptions;
  /** Prefix kunci di Valkey (sama dengan API). */
  prefix: string;
  /** Nama antrean (tes memakai nama unik). */
  queueName?: string;
  process: (data: unknown, attempt: OltAttempt) => Promise<OltActionOutcome>;
  onOutcome?: (data: unknown, outcome: OltActionOutcome) => void;
  onError?: (e: unknown) => void;
}

export interface OltActionRunner {
  worker: Worker;
  close(): Promise<void>;
}

/** Error untuk memicu percobaan ulang BullMQ (hasil belum dicatat). */
export class OltRetryError extends Error {
  override name = "OltRetryError";
}

export async function startOltActionRunner(opts: OltActionRunnerOptions): Promise<OltActionRunner> {
  const worker = new Worker(
    opts.queueName ?? OLT_ACTIONS_QUEUE,
    async (job) => {
      const attempt: OltAttempt = { attempt: job.attemptsMade + 1, maxAttempts: Math.max(1, job.opts.attempts ?? 1) };
      const outcome = await opts.process(job.data, attempt);
      opts.onOutcome?.(job.data, outcome);
      if (outcome.retry) throw new OltRetryError(outcome.detail);
      return { status: outcome.status };
    },
    { connection: opts.connection, prefix: opts.prefix, concurrency: 1 },
  );
  worker.on("failed", (_job, err) => {
    if (!(err instanceof OltRetryError)) opts.onError?.(err);
  });
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();
  return { worker, close: () => worker.close() };
}

/** Opsi percobaan ulang yang sama dengan API dan job penagihan (@omvi/core). */
const NETWORK_JOB_OPTIONS: JobsOptions = NETWORK_JOB_RETRY_OPTIONS;

export interface NetworkJobProducer {
  add(data: NetworkJobData): Promise<void>;
  close(): Promise<void>;
}

/** Produsen antrean jaringan untuk langkah router pada rotasi PPPoE (setelah ONU terverifikasi). */
export function createNetworkJobProducer(opts: { connection: ConnectionOptions; prefix: string; queueName?: string }): NetworkJobProducer {
  const queue = new Queue(opts.queueName ?? NETWORK_ACTIONS_QUEUE, { connection: opts.connection, prefix: opts.prefix });
  queue.on("error", (e) => console.error("[olt] Koneksi antrean jaringan bermasalah:", e.message));
  return {
    async add(data) {
      await queue.add(data.action, data, NETWORK_JOB_OPTIONS);
    },
    close: () => queue.close(),
  };
}
