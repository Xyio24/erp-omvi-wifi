/**
 * Antrean aksi voucher hotspot. SATU-SATUNYA cara modul lain meminta perubahan/pembacaan di router untuk
 * voucher: API membuat baris hotspot_action_runs ("queued") lalu memasukkan job {runId} ke antrean BullMQ
 * "hotspot-actions". apps/worker menjalankannya (dry-run sampai pemilik mematikan dry-run MikroTik DAN
 * mengaktifkan live pada router) dan mengisi hasilnya.
 *
 * Panggil enqueueHotspotRun SETELAH transaksi yang membuat baris run di-commit (worker membaca baris itu).
 * Di tes (NODE_ENV=test) job hanya dicatat di memori: tes tidak pernah menyentuh antrean Valkey development.
 */
import { HOTSPOT_ACTIONS_QUEUE, HOTSPOT_JOB_ATTEMPTS, type HotspotAction, type HotspotJobData } from "@omvi/core";
import { eq, hotspotActionRuns } from "@omvi/db";
import { Queue, type JobsOptions } from "bullmq";
import { db } from "../db";
import { env } from "../env";

/** Router tidak terjangkau dicoba ulang (kirim/tarik/baca idempoten: aman diulang). */
export function hotspotJobOptions(_action: HotspotAction): JobsOptions {
  return {
    attempts: HOTSPOT_JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: 10_000 },
    removeOnComplete: { age: 7 * 86_400, count: 2_000 },
    removeOnFail: { age: 30 * 86_400, count: 2_000 },
  };
}

/**
 * Masukkan job ke antrean. Mengembalikan true bila masuk. Tidak melempar error: kegagalan antrean (mis. Valkey
 * mati) dicatat di baris run sebagai "failed" supaya terlihat di riwayat.
 */
export async function enqueueHotspotRun(runId: string, action: HotspotAction): Promise<boolean> {
  try {
    await getTransport().add({ runId }, hotspotJobOptions(action));
    return true;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[hotspot] Gagal memasukkan aksi voucher ke antrean:", message);
    try {
      await db
        .update(hotspotActionRuns)
        .set({
          status: "failed",
          error: `Gagal memasukkan aksi ke antrean hotspot (router tidak diubah): ${message}`.slice(0, 1000),
          finishedAt: new Date(),
        })
        .where(eq(hotspotActionRuns.id, runId));
    } catch (inner) {
      console.error("[hotspot] Gagal mencatat kegagalan antrean:", inner instanceof Error ? inner.message : inner);
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Transport antrean (BullMQ di Valkey; memori untuk tes)
// ---------------------------------------------------------------------------

export interface HotspotJobTransport {
  add(data: HotspotJobData, options: JobsOptions): Promise<void>;
  close(): Promise<void>;
}

export function createBullmqHotspotTransport(opts: { url: string; prefix: string; queueName?: string; timeoutMs?: number }): HotspotJobTransport & { queue: Queue } {
  const queue = new Queue(opts.queueName ?? HOTSPOT_ACTIONS_QUEUE, {
    // Produsen: gagal cepat bila Valkey tidak terjangkau (tanpa antrean offline ioredis)
    connection: { url: opts.url, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 3_000 },
    prefix: opts.prefix,
  });
  queue.on("error", (e) => console.error("[hotspot] Koneksi antrean bermasalah:", e.message));
  const timeoutMs = opts.timeoutMs ?? 5_000;
  return {
    queue,
    async add(data, options) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Valkey tidak membalas dalam ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        await Promise.race([queue.add("hotspot-action", data, options), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => queue.close(),
  };
}

export interface MemoryHotspotTransport extends HotspotJobTransport {
  readonly jobs: { data: HotspotJobData; options: JobsOptions }[];
  /** Isi = add() berikutnya gagal dengan pesan ini. */
  failWith: string | null;
}

export function createMemoryHotspotTransport(): MemoryHotspotTransport {
  const transport: MemoryHotspotTransport = {
    jobs: [],
    failWith: null,
    async add(data, options) {
      if (transport.failWith) throw new Error(transport.failWith);
      transport.jobs.push({ data, options });
    },
    async close() {},
  };
  return transport;
}

let transport: HotspotJobTransport | null = null;

function getTransport(): HotspotJobTransport {
  transport ??= env.NODE_ENV === "test" ? createMemoryHotspotTransport() : createBullmqHotspotTransport({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
  return transport;
}

/** Ganti transport (tes). Mengembalikan transport sebelumnya. */
export function setHotspotJobTransport(next: HotspotJobTransport | null): HotspotJobTransport | null {
  const previous = transport;
  transport = next;
  return previous;
}

/** Transport saat ini bila memori (tes). */
export function memoryHotspotTransport(): MemoryHotspotTransport {
  const t = getTransport() as Partial<MemoryHotspotTransport>;
  if (!t.jobs) throw new Error("Transport antrean hotspot bukan memori");
  return t as MemoryHotspotTransport;
}

export async function closeHotspotJobTransport(): Promise<void> {
  const t = transport;
  transport = null;
  await t?.close();
}
