/**
 * Penjadwal & pelari antrean "alarm-engine": job berulang (job scheduler BullMQ) yang menjalankan satu siklus mesin
 * alarm setiap interval poll status ONU (pengaturan noc.onuStateIntervalSec, bawaan 60 detik).
 *
 * - Interval disinkronkan dengan pengaturan setiap syncMs (diubah di Pengaturan berlaku tanpa restart).
 * - Concurrency 1; dua worker bersamaan tetap aman karena siklus memegang advisory lock database (alarm-engine.ts).
 * - Mesin nonaktif (noc.enabled atau alarms.enabled mati) = scheduler tetap berjalan tetapi siklus langsung kembali
 *   tanpa menyentuh perangkat maupun tabel alarm.
 * - Tidak ada pengejaran (catch-up): siklus yang terlewat saat worker mati tidak perlu diputar ulang, siklus berikutnya
 *   membaca sampel terbaru (sampel basi tidak pernah menjadi alarm).
 */
import { ALARM_ENGINE_QUEUE, DEFAULT_NOC_SETTINGS } from "@omvi/core";
import { eq, type Db } from "@omvi/db";
import { settings as settingsTable } from "@omvi/db/schema";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const ALARM_SCHEDULER_ID = "alarm-engine-cycle";

export interface AlarmEngineRunnerOptions {
  connection: ConnectionOptions;
  prefix: string;
  queueName?: string;
  db: Db;
  process: () => Promise<unknown>;
  /** Sinkron interval dengan pengaturan (ms). */
  syncMs?: number;
  onError?: (e: unknown) => void;
}

export interface AlarmEngineRunner {
  queue: Queue;
  worker: Worker;
  /** Samakan interval scheduler dengan pengaturan sekarang. Mengembalikan interval (ms) yang berlaku. */
  syncScheduler(): Promise<number>;
  close(): Promise<void>;
}

/** Interval siklus (ms) dari pengaturan noc; nilai tidak valid jatuh ke bawaan. */
export async function readCycleIntervalMs(db: Db): Promise<number> {
  const [row] = await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, "noc"));
  const sec = (row?.value as { onuStateIntervalSec?: unknown } | undefined)?.onuStateIntervalSec;
  const valid = typeof sec === "number" && Number.isInteger(sec) && sec >= 30 && sec <= 3600 ? sec : DEFAULT_NOC_SETTINGS.onuStateIntervalSec;
  return valid * 1000;
}

export async function startAlarmEngineRunner(opts: AlarmEngineRunnerOptions): Promise<AlarmEngineRunner> {
  const name = opts.queueName ?? ALARM_ENGINE_QUEUE;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  let lastEvery = 0;

  async function syncScheduler(): Promise<number> {
    const every = await readCycleIntervalMs(opts.db);
    if (every !== lastEvery) {
      await queue.upsertJobScheduler(
        ALARM_SCHEDULER_ID,
        { every },
        { name: "cycle", data: {}, opts: { removeOnComplete: { count: 5 }, removeOnFail: { count: 20 } } },
      );
      lastEvery = every;
    }
    return every;
  }

  await syncScheduler();
  const timer = setInterval(() => {
    syncScheduler().catch((e) => opts.onError?.(e));
  }, opts.syncMs ?? 60_000);
  timer.unref();

  const worker = new Worker(name, async () => opts.process(), { connection: opts.connection, prefix: opts.prefix, concurrency: 1 });
  worker.on("failed", (_job, err) => opts.onError?.(err));
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();

  return {
    queue,
    worker,
    syncScheduler,
    async close() {
      clearInterval(timer);
      await worker.close();
      await queue.close();
    },
  };
}
