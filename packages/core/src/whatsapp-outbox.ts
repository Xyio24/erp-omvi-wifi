/**
 * Aturan antrean WhatsApp (outbox) yang murni, tanpa I/O: jeda acak antar pesan, kuota harian
 * (dihitung per hari kalender Asia/Jakarta), backoff percobaan ulang, dan keputusan
 * "kirim / tunggu / tahan". Dipakai worker (apps/worker) dan API.
 */
import { addDays, BUSINESS_TIMEZONE, formatDateId, todayLocal, type LocalDate } from "./dates";

/** Status pesan di tabel message_outbox. */
export const OUTBOX_STATUSES = [
  "queued",
  "held",
  "sending",
  "sent",
  "failed",
  "manual_pending",
  "manual_done",
  "cancelled",
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** Percobaan kirim maksimum sebelum pesan ditandai gagal. */
export const OUTBOX_MAX_ATTEMPTS = 5;
/** Jeda percobaan ulang pertama; berikutnya berlipat dua (30 dtk, 1, 2, 4 mnt, ...). */
export const OUTBOX_RETRY_BASE_MS = 30_000;
export const OUTBOX_RETRY_MAX_MS = 30 * 60_000;

/** Status sesi WAHA yang berarti siap mengirim. */
export const WAHA_SESSION_READY = "WORKING";

/** Bagian pengaturan "whatsapp" yang dipakai penjadwal. */
export interface WhatsappSendSettings {
  autoEnabled: boolean;
  minDelaySec: number;
  maxDelaySec: number;
  dailyLimit: number;
}

// ---------------------------------------------------------------------------
// Jeda & kuota
// ---------------------------------------------------------------------------

/** Jeda acak (ms) sebelum pesan berikutnya, inklusif di antara minDelaySec..maxDelaySec. */
export function randomSendDelayMs(minSec: number, maxSec: number, random: () => number = Math.random): number {
  const lo = Math.round(Math.max(0, Math.min(minSec, maxSec)) * 1000);
  const hi = Math.round(Math.max(0, minSec, maxSec) * 1000);
  const r = Math.min(Math.max(random(), 0), 1 - 1e-12);
  return lo + Math.floor(r * (hi - lo + 1));
}

/** Sisa kuota kirim hari ini (tidak pernah negatif). */
export function remainingDailyQuota(dailyLimit: number, sentToday: number): number {
  return Math.max(0, Math.floor(dailyLimit) - Math.max(0, sentToday));
}

/** Selisih zona waktu terhadap UTC (menit, timur positif) pada instan tertentu. */
function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** Instan (UTC) saat tanggal lokal dimulai pukul 00:00 di zona tertentu. */
export function startOfLocalDay(day: LocalDate, timeZone: string = BUSINESS_TIMEZONE): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const midnightAsUtc = Date.UTC(y, m - 1, d);
  // Dua kali koreksi cukup juga untuk zona ber-DST (Indonesia tidak memakai DST).
  let ts = midnightAsUtc - zoneOffsetMinutes(new Date(midnightAsUtc), timeZone) * 60_000;
  ts = midnightAsUtc - zoneOffsetMinutes(new Date(ts), timeZone) * 60_000;
  return new Date(ts);
}

/** Rentang [start, end) hari kalender lokal yang memuat `now` (untuk menghitung kuota harian). */
export function localDayRange(now: Date, timeZone: string = BUSINESS_TIMEZONE): { day: LocalDate; start: Date; end: Date } {
  const day = todayLocal(now, timeZone);
  return { day, start: startOfLocalDay(day, timeZone), end: startOfLocalDay(addDays(day, 1), timeZone) };
}

// ---------------------------------------------------------------------------
// Percobaan ulang
// ---------------------------------------------------------------------------

/** Jeda sebelum mencoba lagi setelah percobaan ke-`attempt` gagal: 30 dtk, 1, 2, 4 mnt, ... maks 30 mnt. */
export function retryBackoffMs(attempt: number, baseMs = OUTBOX_RETRY_BASE_MS, maxMs = OUTBOX_RETRY_MAX_MS): number {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(maxMs, baseMs * 2 ** (n - 1));
}

/**
 * Jenis kegagalan kirim:
 * - retryable: permintaan pasti tidak diproses / error sementara -> boleh dicoba lagi.
 * - permanent: ditolak (mis. nomor tidak valid) -> mencoba lagi tidak menolong.
 * - uncertain: mungkin sudah terkirim (timeout setelah permintaan diterima) -> JANGAN dikirim ulang otomatis.
 */
export type SendFailureKind = "retryable" | "permanent" | "uncertain";

export type FailureDecision =
  | { status: "queued"; retryAt: Date }
  | { status: "failed"; reason: "max_attempts" | "permanent" | "uncertain" };

export function decideAfterFailure(input: {
  /** Jumlah percobaan yang sudah dilakukan, termasuk yang barusan gagal. */
  attempts: number;
  kind: SendFailureKind;
  now: Date;
  maxAttempts?: number;
  baseMs?: number;
  maxMs?: number;
}): FailureDecision {
  if (input.kind !== "retryable") return { status: "failed", reason: input.kind };
  if (input.attempts >= (input.maxAttempts ?? OUTBOX_MAX_ATTEMPTS)) return { status: "failed", reason: "max_attempts" };
  return { status: "queued", retryAt: new Date(input.now.getTime() + retryBackoffMs(input.attempts, input.baseMs, input.maxMs)) };
}

// ---------------------------------------------------------------------------
// Gerbang kirim: tahan / tunggu / kirim
// ---------------------------------------------------------------------------

export type HoldReason = "auto_disabled" | "waha_not_configured" | "daily_limit" | "waha_unreachable" | "session_not_ready";

export type SessionCheck = { reachable: true; status: string } | { reachable: false; error: string };

export interface SendGateInput {
  now: Date;
  settings: WhatsappSendSettings;
  /** WAHA_URL & WAHA_API_KEY sudah diisi di server. */
  wahaConfigured: boolean;
  /** Keterangan bila WAHA belum dikonfigurasi. */
  wahaProblem?: string;
  /** Pesan WAHA yang sudah terkirim hari ini (hari kalender Asia/Jakarta). */
  sentToday: number;
  /** Paling cepat boleh mengirim lagi (jeda acak setelah pesan sebelumnya). */
  nextSendAt: Date | null;
  /** Hasil cek sesi WAHA. Tidak diisi = belum dicek; gerbang lain dievaluasi lebih dulu supaya hemat panggilan ke WAHA. */
  session?: SessionCheck;
  timeZone?: string;
}

export type SendGate =
  | { action: "hold"; reason: HoldReason; message: string; resumeAt?: Date }
  | { action: "wait"; until: Date }
  | { action: "send"; remainingQuota: number };

/** "15 Des 2026 00.00" (jam Asia/Jakarta). */
export function formatLocalDateTime(at: Date, timeZone: string = BUSINESS_TIMEZONE): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const hh = parts.find((p) => p.type === "hour")?.value ?? "00";
  const mm = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${formatDateId(todayLocal(at, timeZone))} ${hh}.${mm}`;
}

/** Keterangan status "Ditahan" yang ditampilkan di log pesan. */
export function holdReasonMessage(
  reason: HoldReason,
  ctx: { dailyLimit?: number; resumeAt?: Date; sessionStatus?: string; error?: string; wahaProblem?: string } = {},
): string {
  switch (reason) {
    case "auto_disabled":
      return "Kirim otomatis dimatikan di Pengaturan › WhatsApp";
    case "waha_not_configured":
      return `WAHA belum dikonfigurasi${ctx.wahaProblem ? `: ${ctx.wahaProblem}` : " (WAHA_URL / WAHA_API_KEY)"}`;
    case "daily_limit": {
      const limit = ctx.dailyLimit === undefined ? "" : `${ctx.dailyLimit} `;
      const resume = ctx.resumeAt ? `${formatLocalDateTime(ctx.resumeAt)} WIB` : "besok";
      return `Batas harian ${limit}pesan tercapai; dilanjutkan ${resume}`;
    }
    case "waha_unreachable":
      // Pesan error dari klien WAHA sudah menjelaskan sebabnya (mati, API key ditolak, sesi tidak ada).
      return ctx.error ? `WAHA belum bisa dipakai: ${ctx.error}` : "WAHA tidak bisa dihubungi";
    case "session_not_ready":
      return ctx.sessionStatus === "SCAN_QR_CODE"
        ? "Sesi WhatsApp belum login: scan QR di dashboard WAHA"
        : `Sesi WhatsApp belum siap (status ${ctx.sessionStatus ?? "tidak diketahui"})`;
  }
}

function hold(reason: HoldReason, ctx: Parameters<typeof holdReasonMessage>[1] = {}): SendGate {
  return { action: "hold", reason, message: holdReasonMessage(reason, ctx), ...(ctx.resumeAt ? { resumeAt: ctx.resumeAt } : {}) };
}

/**
 * Tentukan apa yang boleh dilakukan worker sekarang. Urutan: pengaturan & konfigurasi dulu
 * (tanpa jaringan), lalu kuota harian, sesi WAHA, dan terakhir jeda antar pesan.
 */
export function evaluateSendGate(input: SendGateInput): SendGate {
  const { settings, now } = input;
  if (!settings.autoEnabled) return hold("auto_disabled");
  if (!input.wahaConfigured) return hold("waha_not_configured", { wahaProblem: input.wahaProblem });

  const remaining = remainingDailyQuota(settings.dailyLimit, input.sentToday);
  if (remaining <= 0) {
    return hold("daily_limit", { dailyLimit: settings.dailyLimit, resumeAt: localDayRange(now, input.timeZone).end });
  }

  if (input.session) {
    if (!input.session.reachable) return hold("waha_unreachable", { error: input.session.error });
    if (input.session.status !== WAHA_SESSION_READY) return hold("session_not_ready", { sessionStatus: input.session.status });
  }

  if (input.nextSendAt && input.nextSendAt.getTime() > now.getTime()) return { action: "wait", until: input.nextSendAt };
  return { action: "send", remainingQuota: remaining };
}
