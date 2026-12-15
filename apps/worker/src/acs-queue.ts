/**
 * Pelari antrean BullMQ "acs-actions" (aksi GenieACS dari API) dan penjadwal sinkron berkala perangkat ACS.
 *
 * - Concurrency 1: tugas ke ACS berjalan satu per satu.
 * - Penjadwal "acs-sync" (job scheduler BullMQ) menembakkan {tick} setiap refreshMinutes selama integrasi menyala.
 *   Pengaturan dicek tiap syncMs: dinyalakan/dimatikan atau interval diubah di Pengaturan berlaku tanpa restart
 *   (mati = jadwal dihapus).
 * - Percobaan ulang tidak dipakai: pembacaan diulang oleh jadwal berikutnya, aksi tulis tidak boleh diulang buta.
 */
import { ACS_ACTIONS_QUEUE, parseGenieacsSettings } from "@omvi/core";
import { eq, type Db } from "@omvi/db";
import { settings as settingsTable } from "@omvi/db/schema";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type { AcsActionOutcome } from "./acs-actions";

export const ACS_SYNC_SCHEDULER_ID = "acs-sync";

export interface AcsActionRunnerOptions {
  connection: ConnectionOptions;
  /** Prefix kunci di Valkey (sama dengan API). */
  prefix: string;
  /** Nama antrean (tes memakai nama unik). */
  queueName?: string;
  db: Db;
  process: (data: unknown) => Promise<AcsActionOutcome>;
  onOutcome?: (data: unknown, outcome: AcsActionOutcome) => void;
  onError?: (e: unknown) => void;
  /** Sinkron jadwal dengan pengaturan (ms, bawaan 60 detik). */
  syncMs?: number;
}

export interface AcsActionRunner {
  queue: Queue;
  worker: Worker;
  /** Samakan jadwal sinkron dengan pengaturan sekarang (dipanggil saat start dan berkala). */
  syncScheduler(): Promise<void>;
  close(): Promise<void>;
}

export async function startAcsActionRunner(opts: AcsActionRunnerOptions): Promise<AcsActionRunner> {
  const name = opts.queueName ?? ACS_ACTIONS_QUEUE;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  queue.on("error", (e) => opts.onError?.(e));
  let lastSignature = "";

  async function syncScheduler() {
    const [row] = await opts.db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, "genieacs"));
    const s = parseGenieacsSettings(row?.value);
    const signature = s.enabled && s.nbiUrl ? `on|${s.refreshMinutes}` : "off";
    if (signature === lastSignature) return;
    if (signature === "off") await queue.removeJobScheduler(ACS_SYNC_SCHEDULER_ID);
    else {
      await queue.upsertJobScheduler(
        ACS_SYNC_SCHEDULER_ID,
        { every: s.refreshMinutes * 60_000 },
        { name: "acs-sync", data: { tick: true }, opts: { attempts: 1, removeOnComplete: { count: 20 }, removeOnFail: { count: 50 } } },
      );
    }
    lastSignature = signature;
  }

  await syncScheduler();
  const timer = setInterval(() => {
    syncScheduler().catch((e) => opts.onError?.(e));
  }, opts.syncMs ?? 60_000);
  timer.unref();

  const worker = new Worker(
    name,
    async (job) => {
      const outcome = await opts.process(job.data);
      opts.onOutcome?.(job.data, outcome);
      return { status: outcome.status };
    },
    { connection: opts.connection, prefix: opts.prefix, concurrency: 1 },
  );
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
