/**
 * Penilaian kesehatan antrean latar (BullMQ) untuk halaman Status Server. Murni: angka dari Valkey masuk,
 * status + alasan (Indonesia) keluar. Pembacaan Valkey ada di apps/api/src/services/queue-status.ts.
 */

export type QueueHealth = "ok" | "warn" | "error";

/** Job menunggu lebih lama dari ini tanpa ada yang aktif = worker tidak memproses. */
export const QUEUE_STUCK_WAITING_MS = 10 * 60_000;
/** Penjadwal yang `next`-nya terlewat lebih dari max(2 x interval, ini) = worker tidak menembakkan jadwal. */
export const SCHEDULER_MIN_GRACE_MS = 2 * 60_000;
/** Penjadwal cron (harian): toleransi keterlambatan. */
export const SCHEDULER_CRON_GRACE_MS = 10 * 60_000;
/** Job gagal yang lebih baru dari ini dianggap masih perlu perhatian. */
export const QUEUE_RECENT_FAILURE_MS = 24 * 3_600_000;

export interface SchedulerInput {
  /** Interval tetap (ms) bila penjadwal "every"; null untuk cron. */
  everyMs: number | null;
  /** Jadwal berikutnya (epoch ms); null bila tidak diketahui. */
  nextRunAtMs: number | null;
}

export interface QueueHealthInput {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  /** Umur job tertua yang menunggu (ms), null bila tidak ada. */
  oldestWaitingAgeMs: number | null;
  /** Waktu job gagal terakhir (epoch ms), null bila tidak ada. */
  lastFailedAtMs: number | null;
  schedulers: readonly SchedulerInput[];
  nowMs: number;
}

export interface QueueAssessment {
  health: QueueHealth;
  reasons: string[];
}

function formatAge(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} menit`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} jam` : `${Math.round(h / 24)} hari`;
}

export function assessQueue(input: QueueHealthInput): QueueAssessment {
  const reasons: string[] = [];
  let health: QueueHealth = "ok";
  const raise = (level: "warn" | "error", reason: string) => {
    reasons.push(reason);
    if (level === "error" || health === "ok") health = level;
  };

  if (input.waiting > 0 && input.active === 0 && input.oldestWaitingAgeMs !== null && input.oldestWaitingAgeMs > QUEUE_STUCK_WAITING_MS) {
    raise("error", `${input.waiting} job menunggu sampai ${formatAge(input.oldestWaitingAgeMs)} tanpa diproses (worker mati atau macet?)`);
  }
  for (const s of input.schedulers) {
    if (s.nextRunAtMs === null) continue;
    const grace = s.everyMs === null ? SCHEDULER_CRON_GRACE_MS : Math.max(2 * s.everyMs, SCHEDULER_MIN_GRACE_MS);
    const late = input.nowMs - s.nextRunAtMs;
    if (late > grace) {
      raise("error", `penjadwal tertinggal ${formatAge(late)} dari jadwalnya (worker tidak berjalan?)`);
      break;
    }
  }
  if (input.failed > 0 && input.lastFailedAtMs !== null && input.nowMs - input.lastFailedAtMs <= QUEUE_RECENT_FAILURE_MS) {
    raise("warn", `${input.failed} job gagal tersimpan; yang terakhir ${formatAge(input.nowMs - input.lastFailedAtMs)} lalu`);
  }
  return { health, reasons };
}

/** Teks jadwal untuk tampilan: "tiap 3 detik", "tiap 5 menit", atau pola cron apa adanya. */
export function describeSchedule(s: { everyMs: number | null; pattern: string | null; tz: string | null }): string {
  if (s.everyMs !== null) {
    const sec = Math.round(s.everyMs / 1000);
    if (sec < 120) return `tiap ${sec} detik`;
    const min = Math.round(sec / 60);
    if (min < 120) return `tiap ${min} menit`;
    return `tiap ${Math.round(min / 60)} jam`;
  }
  if (s.pattern) return `cron ${s.pattern}${s.tz ? ` (${s.tz})` : ""}`;
  return "tidak diketahui";
}
