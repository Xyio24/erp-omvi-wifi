/**
 * Status antrean latar (BullMQ di Valkey) untuk menu Status Server: jumlah job menunggu / aktif / gagal, penjadwal
 * berulang beserta jadwal berikutnya & kapan terakhir berjalan, dan penilaian kesehatan (packages/core/src/ops.ts).
 * HANYA MEMBACA: tidak menambah, menghapus, atau menjalankan ulang job apa pun. Pesan galat job dipotong dan
 * hanya tampil untuk admin/NOC.
 */
import {
  ACS_ACTIONS_QUEUE,
  ALARM_ENGINE_QUEUE,
  assessQueue,
  BILLING_JOBS_QUEUE,
  describeSchedule,
  GATEWAY_JOBS_QUEUE,
  HOTSPOT_ACTIONS_QUEUE,
  NETWORK_ACTIONS_QUEUE,
  OLT_ACTIONS_QUEUE,
  type QueueHealth,
} from "@omvi/core";
import { sql } from "@omvi/db";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { db } from "../db";
import { env } from "../env";

/** Antrean yang dipantau (nama sama dengan yang dipakai worker). */
export const MONITORED_QUEUES: readonly { name: string; label: string }[] = [
  { name: "whatsapp-outbox", label: "Pesan WhatsApp (outbox)" },
  { name: NETWORK_ACTIONS_QUEUE, label: "Aksi router MikroTik" },
  { name: OLT_ACTIONS_QUEUE, label: "Aksi OLT" },
  { name: BILLING_JOBS_QUEUE, label: "Job harian penagihan" },
  { name: ALARM_ENGINE_QUEUE, label: "Mesin alarm NOC" },
  { name: HOTSPOT_ACTIONS_QUEUE, label: "Voucher hotspot" },
  { name: ACS_ACTIONS_QUEUE, label: "Perangkat ACS (TR-069)" },
  { name: GATEWAY_JOBS_QUEUE, label: "Pembayaran online" },
  { name: "inbox-retention", label: "Retensi Kotak Masuk WhatsApp" },
];

export interface QueueSchedulerStatus {
  id: string;
  job: string;
  schedule: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

export interface QueueStatus {
  name: string;
  label: string;
  health: QueueHealth;
  reasons: string[];
  counts: { waiting: number; active: number; delayed: number; failed: number };
  oldestWaitingAgeSec: number | null;
  lastCompleted: { at: string; job: string; durationMs: number | null } | null;
  lastFailed: { at: string; job: string; reason: string } | null;
  schedulers: QueueSchedulerStatus[];
}

export interface BillingRunStatus {
  job: string;
  businessDate: string;
  status: string;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface QueueStatusReport {
  /** false = Valkey tidak terjangkau: daftar antrean kosong. */
  available: boolean;
  error: string | null;
  checkedAt: string;
  prefix: string;
  queues: QueueStatus[];
  billingRuns: BillingRunStatus[];
}

const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
const clip = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").slice(0, n);

export interface QueueStatusReader {
  read(now?: Date): Promise<QueueStatusReport>;
  close(): Promise<void>;
}

export interface QueueStatusOptions {
  url: string;
  prefix: string;
  queues?: readonly { name: string; label: string }[];
  /** Batas waktu pembacaan seluruhnya (ms): Valkey yang lambat tidak boleh menahan halaman. */
  timeoutMs?: number;
}

async function readBillingRuns(): Promise<BillingRunStatus[]> {
  const { rows } = await db.execute<{ name: string; business_date: string; status: string; trigger: string; started_at: Date; finished_at: Date | null }>(sql`
    select distinct on (name) name, business_date::text, status, trigger, started_at, finished_at
    from job_runs order by name, started_at desc`);
  return rows.map((r) => ({
    job: r.name,
    businessDate: r.business_date,
    status: r.status,
    trigger: r.trigger,
    startedAt: new Date(r.started_at).toISOString(),
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
  }));
}

export function createQueueStatusReader(opts: QueueStatusOptions): QueueStatusReader {
  const defs = opts.queues ?? MONITORED_QUEUES;
  // Satu koneksi bersama; gagal cepat bila Valkey mati (tanpa antrean offline ioredis)
  const connection = new Redis(opts.url, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 2_000 });
  connection.on("error", () => {});
  const queues = new Map<string, Queue>();
  const queueOf = (name: string) => {
    let q = queues.get(name);
    if (!q) {
      q = new Queue(name, { connection, prefix: opts.prefix });
      q.on("error", () => {});
      queues.set(name, q);
    }
    return q;
  };

  async function readOne(def: { name: string; label: string }, nowMs: number): Promise<QueueStatus> {
    const q = queueOf(def.name);
    const [counts, schedulers, completed, failed, waiting] = await Promise.all([
      q.getJobCounts("waiting", "active", "delayed", "failed"),
      q.getJobSchedulers(0, 20, true),
      q.getJobs(["completed"], 0, 29, false),
      q.getJobs(["failed"], 0, 0, false),
      q.getJobs(["waiting"], 0, 0, true),
    ]);
    const lastCompletedJob = completed.reduce<(typeof completed)[number] | undefined>((best, j) => ((j.finishedOn ?? 0) > (best?.finishedOn ?? 0) ? j : best), undefined);
    const lastFailedJob = failed[0];
    const oldestWaiting = waiting[0];
    const oldestWaitingAgeMs = oldestWaiting ? Math.max(0, nowMs - oldestWaiting.timestamp) : null;
    const lastFailedAt = lastFailedJob?.finishedOn ?? lastFailedJob?.processedOn ?? null;

    const schedulerStatus = schedulers.map((s): QueueSchedulerStatus & { everyMs: number | null } => {
      const everyMs = typeof s.every === "number" ? s.every : null;
      const lastRun = completed.filter((j) => j.name === s.name).reduce((m, j) => Math.max(m, j.finishedOn ?? 0), 0);
      return {
        id: s.key,
        job: s.name,
        schedule: describeSchedule({ everyMs, pattern: s.pattern ?? null, tz: s.tz ?? null }),
        nextRunAt: iso(s.next ?? null),
        lastRunAt: iso(lastRun || null),
        everyMs,
      };
    });
    const counted = {
      waiting: counts.waiting ?? 0,
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
    };
    const assessment = assessQueue({
      ...counted,
      oldestWaitingAgeMs,
      lastFailedAtMs: lastFailedAt,
      schedulers: schedulerStatus.map((s) => ({ everyMs: s.everyMs, nextRunAtMs: s.nextRunAt ? Date.parse(s.nextRunAt) : null })),
      nowMs,
    });
    return {
      name: def.name,
      label: def.label,
      health: assessment.health,
      reasons: assessment.reasons,
      counts: counted,
      oldestWaitingAgeSec: oldestWaitingAgeMs === null ? null : Math.round(oldestWaitingAgeMs / 1000),
      lastCompleted: lastCompletedJob?.finishedOn
        ? { at: new Date(lastCompletedJob.finishedOn).toISOString(), job: lastCompletedJob.name, durationMs: lastCompletedJob.processedOn ? lastCompletedJob.finishedOn - lastCompletedJob.processedOn : null }
        : null,
      lastFailed: lastFailedJob && lastFailedAt ? { at: new Date(lastFailedAt).toISOString(), job: lastFailedJob.name, reason: clip(lastFailedJob.failedReason, 200) } : null,
      schedulers: schedulerStatus.map(({ everyMs: _ignored, ...rest }) => rest),
    };
  }

  return {
    async read(now = new Date()) {
      const checkedAt = now.toISOString();
      const billingRuns = await readBillingRuns().catch(() => []);
      const timeoutMs = opts.timeoutMs ?? 5_000;
      let timer: NodeJS.Timeout | undefined;
      try {
        const result = await Promise.race([
          Promise.all(defs.map((d) => readOne(d, now.getTime()))),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Valkey tidak membalas dalam ${timeoutMs} ms`)), timeoutMs);
          }),
        ]);
        return { available: true, error: null, checkedAt, prefix: opts.prefix, queues: result, billingRuns };
      } catch (e) {
        return { available: false, error: clip(e instanceof Error ? e.message : String(e), 200), checkedAt, prefix: opts.prefix, queues: [], billingRuns };
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      await Promise.allSettled([...queues.values()].map((q) => q.close()));
      connection.disconnect();
    },
  };
}

let reader: QueueStatusReader | null = null;

/** Pembaca bersama untuk route (dibuat saat dipakai pertama kali). */
export function getQueueStatusReader(): QueueStatusReader {
  reader ??= createQueueStatusReader({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
  return reader;
}

/** Ganti pembaca (tes). Mengembalikan pembaca sebelumnya. */
export function setQueueStatusReader(next: QueueStatusReader | null): QueueStatusReader | null {
  const previous = reader;
  reader = next;
  return previous;
}
