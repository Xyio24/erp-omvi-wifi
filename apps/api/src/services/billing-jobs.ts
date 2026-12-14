/**
 * Antrean job harian penagihan. API HANYA memasukkan permintaan "Jalankan sekarang" ke antrean
 * BullMQ "billing-jobs" di Valkey; apps/worker yang mengeksekusi (job terjadwal juga di worker).
 * Hasil muncul di tabel job_runs (menu Penagihan › Riwayat job).
 *
 * Di tes (NODE_ENV=test) job hanya dicatat di memori, tidak menyentuh Valkey development.
 */
import { BILLING_JOBS_QUEUE, type BillingJobData } from "@omvi/core";
import { Queue } from "bullmq";
import { env } from "../env";

export interface BillingJobTransport {
  add(data: BillingJobData): Promise<void>;
  close(): Promise<void>;
}

export function createBullmqBillingTransport(opts: { url: string; prefix: string; queueName?: string; timeoutMs?: number }): BillingJobTransport {
  const queue = new Queue(opts.queueName ?? BILLING_JOBS_QUEUE, {
    // Produsen: gagal cepat bila Valkey tidak terjangkau (tanpa antrean offline ioredis)
    connection: { url: opts.url, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 3_000 },
    prefix: opts.prefix,
  });
  queue.on("error", (e) => console.error("[penagihan] Koneksi antrean bermasalah:", e.message));
  const timeoutMs = opts.timeoutMs ?? 5_000;
  return {
    async add(data) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Valkey tidak membalas dalam ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        await Promise.race([
          queue.add(`manual-${data.job}`, data, { removeOnComplete: { count: 30 }, removeOnFail: { count: 100 } }),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => queue.close(),
  };
}

export interface MemoryBillingTransport extends BillingJobTransport {
  readonly jobs: BillingJobData[];
  /** Isi = add() berikutnya gagal dengan pesan ini. */
  failWith: string | null;
}

export function createMemoryBillingTransport(): MemoryBillingTransport {
  const transport: MemoryBillingTransport = {
    jobs: [],
    failWith: null,
    async add(data) {
      if (transport.failWith) throw new Error(transport.failWith);
      transport.jobs.push(data);
    },
    async close() {},
  };
  return transport;
}

let transport: BillingJobTransport | null = null;

function getTransport(): BillingJobTransport {
  transport ??=
    env.NODE_ENV === "test" ? createMemoryBillingTransport() : createBullmqBillingTransport({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
  return transport;
}

/** Ganti transport (tes). Mengembalikan transport sebelumnya. */
export function setBillingJobTransport(next: BillingJobTransport | null): BillingJobTransport | null {
  const previous = transport;
  transport = next;
  return previous;
}

/** Masukkan job ke antrean. Melempar error bila antrean tidak terjangkau (pemanggil menjawab 503). */
export async function enqueueBillingJob(data: BillingJobData): Promise<void> {
  await getTransport().add(data);
}

export async function closeBillingJobTransport(): Promise<void> {
  const t = transport;
  transport = null;
  await t?.close();
}
