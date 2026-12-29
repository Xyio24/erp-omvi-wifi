/**
 * Antrean laporan harian NOC. API HANYA memasukkan permintaan "Kirim laporan sekarang" ke antrean BullMQ
 * "noc-report" di Valkey; apps/worker yang menyusun angka dan membuat pesan di outbox.
 *
 * Di tes (NODE_ENV=test) job hanya dicatat di memori, tidak menyentuh Valkey development.
 */
import { NOC_REPORT_QUEUE, type NocReportJobData } from "@omvi/core";
import { Queue } from "bullmq";
import { env } from "../env";

export interface NocReportTransport {
  add(data: NocReportJobData): Promise<void>;
  close(): Promise<void>;
}

export function createBullmqNocReportTransport(opts: { url: string; prefix: string; queueName?: string; timeoutMs?: number }): NocReportTransport {
  const queue = new Queue(opts.queueName ?? NOC_REPORT_QUEUE, {
    // Produsen: gagal cepat bila Valkey tidak terjangkau (tanpa antrean offline ioredis)
    connection: { url: opts.url, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 3_000 },
    prefix: opts.prefix,
  });
  queue.on("error", (e) => console.error("[laporan-noc] Koneksi antrean bermasalah:", e.message));
  const timeoutMs = opts.timeoutMs ?? 5_000;
  return {
    async add(data) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Valkey tidak membalas dalam ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        await Promise.race([queue.add("manual-laporan-harian", data, { removeOnComplete: { count: 30 }, removeOnFail: { count: 100 } }), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => queue.close(),
  };
}

export interface MemoryNocReportTransport extends NocReportTransport {
  readonly jobs: NocReportJobData[];
  /** Isi = add() berikutnya gagal dengan pesan ini. */
  failWith: string | null;
}

export function createMemoryNocReportTransport(): MemoryNocReportTransport {
  const transport: MemoryNocReportTransport = {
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

let transport: NocReportTransport | null = null;

function getTransport(): NocReportTransport {
  transport ??=
    env.NODE_ENV === "test" ? createMemoryNocReportTransport() : createBullmqNocReportTransport({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
  return transport;
}

/** Ganti transport (tes). Mengembalikan transport sebelumnya. */
export function setNocReportTransport(next: NocReportTransport | null): NocReportTransport | null {
  const previous = transport;
  transport = next;
  return previous;
}

/** Masukkan job ke antrean. Melempar error bila antrean tidak terjangkau (pemanggil menjawab 503). */
export async function enqueueNocReport(data: NocReportJobData): Promise<void> {
  await getTransport().add(data);
}

export async function closeNocReportTransport(): Promise<void> {
  const t = transport;
  transport = null;
  await t?.close();
}
