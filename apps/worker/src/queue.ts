/**
 * Penjadwal BullMQ: job scheduler membuat job "tick" setiap WORKER_TICK_MS, diproses satu per satu
 * (concurrency 1). BullMQ hanya pemicu berkala; status pesan tetap di PostgreSQL (outbox).
 */
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const OUTBOX_QUEUE_NAME = "whatsapp-outbox";
export const OUTBOX_SCHEDULER_ID = "whatsapp-outbox-tick";

export interface OutboxRunnerOptions {
  connection: ConnectionOptions;
  /** Prefix kunci di Valkey. */
  prefix: string;
  /** Nama antrean (tes memakai nama unik). */
  queueName?: string;
  tickMs: number;
  tick: () => Promise<unknown>;
  onError?: (e: unknown) => void;
}

export interface OutboxRunner {
  queue: Queue;
  worker: Worker;
  close(): Promise<void>;
}

export async function startOutboxRunner(opts: OutboxRunnerOptions): Promise<OutboxRunner> {
  const name = opts.queueName ?? OUTBOX_QUEUE_NAME;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  await queue.upsertJobScheduler(
    OUTBOX_SCHEDULER_ID,
    { every: opts.tickMs },
    { name: "tick", opts: { removeOnComplete: { count: 3 }, removeOnFail: 50 } },
  );
  const worker = new Worker(name, async () => opts.tick(), { connection: opts.connection, prefix: opts.prefix, concurrency: 1 });
  worker.on("failed", (_job, err) => opts.onError?.(err));
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();

  return {
    queue,
    worker,
    async close() {
      // Tunggu tick yang sedang berjalan selesai (paling lama satu panggilan WAHA) lalu tutup koneksi.
      await worker.close();
      await queue.close();
    },
  };
}
