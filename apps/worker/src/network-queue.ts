/**
 * Worker BullMQ antrean "network-actions" (aksi MikroTik). Job dimasukkan apps/api
 * (services/network-actions.ts) dengan opsi percobaan ulang + backoff eksponensial; di sini job
 * diproses satu per satu (concurrency 1) supaya urutan aksi per pelanggan terjaga dan router tidak
 * dibanjiri koneksi. Jalankan satu instance worker saja.
 */
import { NETWORK_ACTIONS_QUEUE } from "@omvi/core";
import { Worker, type ConnectionOptions } from "bullmq";
import type { NetworkActionOutcome, NetworkAttempt } from "./network-actions";

export interface NetworkActionRunnerOptions {
  connection: ConnectionOptions;
  /** Prefix kunci di Valkey (sama dengan API). */
  prefix: string;
  /** Nama antrean (tes memakai nama unik). */
  queueName?: string;
  process: (data: unknown, attempt: NetworkAttempt) => Promise<NetworkActionOutcome>;
  /** Dipanggil setiap selesai satu percobaan (termasuk yang akan dicoba ulang). */
  onOutcome?: (data: unknown, outcome: NetworkActionOutcome) => void;
  onError?: (e: unknown) => void;
}

export interface NetworkActionRunner {
  worker: Worker;
  close(): Promise<void>;
}

/** Error untuk memicu percobaan ulang BullMQ (hasil belum dicatat). */
export class NetworkRetryError extends Error {
  override name = "NetworkRetryError";
}

export async function startNetworkActionRunner(opts: NetworkActionRunnerOptions): Promise<NetworkActionRunner> {
  const worker = new Worker(
    opts.queueName ?? NETWORK_ACTIONS_QUEUE,
    async (job) => {
      // attemptsMade = jumlah percobaan sebelumnya yang gagal
      const attempt: NetworkAttempt = { attempt: job.attemptsMade + 1, maxAttempts: Math.max(1, job.opts.attempts ?? 1) };
      const outcome = await opts.process(job.data, attempt);
      opts.onOutcome?.(job.data, outcome);
      if (outcome.retry) throw new NetworkRetryError(outcome.detail);
      return { result: outcome.result };
    },
    { connection: opts.connection, prefix: opts.prefix, concurrency: 1 },
  );
  worker.on("failed", (_job, err) => {
    if (!(err instanceof NetworkRetryError)) opts.onError?.(err);
  });
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();
  return {
    worker,
    // Tunggu aksi yang sedang berjalan selesai (paling lama satu koneksi router) lalu tutup koneksi
    close: () => worker.close(),
  };
}
