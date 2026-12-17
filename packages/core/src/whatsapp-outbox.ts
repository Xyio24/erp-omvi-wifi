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
export type OutboxChannel = "waha" | "manual";

/** Label status untuk log pesan di UI. */
export const OUTBOX_STATUS_LABELS: Record<OutboxStatus, string> = {
  queued: "Antre",
  held: "Ditahan",
  sending: "Sedang dikirim",
  sent: "Terkirim",
  failed: "Gagal",
  manual_pending: "Menunggu kirim manual",
  manual_done: "Terkirim manual",
  cancelled: "Dibatalkan",
};

/** Percobaan kirim maksimum sebelum pesan ditandai gagal. */
export const OUTBOX_MAX_ATTEMPTS = 5;
/** Jeda percobaan ulang pertama; berikutnya berlipat dua (30 dtk, 1, 2, 4 mnt, ...). */
export const OUTBOX_RETRY_BASE_MS = 30_000;
export const OUTBOX_RETRY_MAX_MS = 30 * 60_000;

/**
 * Pesan WAHA yang sudah menunggu lebih dari ini (sejak jadwal kirimnya) dianggap basi: isinya (mis.
 * reminder, pemberitahuan isolir) kemungkinan sudah tidak berlaku. Worker tidak pernah mengirimnya
 * otomatis; admin memutuskan kirim manual atau batalkan (keputusan owner #78/#85).
 */
export const STALE_OUTBOX_MAX_AGE_MS = 24 * 60 * 60_000;
/** Alasan tahan untuk pesan basi yang tidak dikirim otomatis oleh worker. */
export const STALE_OUTBOX_HOLD_REASON =
  "Ditahan lebih dari 24 jam: tidak dikirim otomatis karena isinya mungkin sudah tidak berlaku. Kirim manual atau batalkan.";
/** Alasan pembatalan otomatis pesan basi saat kirim otomatis dinyalakan (dicatat di pesan & audit). */
export const STALE_AUTO_ON_CANCEL_REASON = "basi saat kirim otomatis dinyalakan";

/** Batas waktu: pesan dengan jadwal kirim sebelum ini dianggap basi. */
export function staleOutboxCutoff(now: Date): Date {
  return new Date(now.getTime() - STALE_OUTBOX_MAX_AGE_MS);
}

/** Apakah pesan dengan jadwal kirim `scheduledAt` sudah basi pada saat `now`. */
export function isStaleOutbox(scheduledAt: Date, now: Date): boolean {
  return scheduledAt.getTime() < staleOutboxCutoff(now).getTime();
}

/**
 * Pesan reminder/isolir tidak berlaku lagi: reminder bila layanan sudah dibayar melewati jatuh tempo
 * pesan, ISOLIR bila layanan tidak lagi berstatus terisolir. `reminderDueDate` = jatuh tempo yang
 * tertulis di kunci dedupe reminder (reminder:<layanan>:<tanggal>:h<n>), null bila bukan reminder.
 */
export function isObsoleteBillingMessage(
  msg: { templateKey: string | null; reminderDueDate: string | null },
  subscription: { status: string; nextDueDate: string | null },
): boolean {
  if (msg.templateKey === "ISOLIR") return subscription.status !== "isolated";
  if (msg.templateKey?.startsWith("REMINDER_H") && msg.reminderDueDate && subscription.nextDueDate) {
    return subscription.nextDueDate > msg.reminderDueDate;
  }
  return false;
}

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

// ---------------------------------------------------------------------------
// Pesan baru & aksi manusia (dipakai API dan UI)
// ---------------------------------------------------------------------------

export interface InitialOutboxInput {
  /** auto = antre dikirim worker via WAHA, manual = dikirim manusia lewat wa.me / salin teks. */
  mode: "auto" | "manual";
  autoEnabled: boolean;
  wahaConfigured: boolean;
  wahaProblem?: string;
}

/**
 * Status awal pesan baru. Pesan otomatis langsung "held" (dengan alasan) bila kirim otomatis
 * dimatikan atau WAHA belum dikonfigurasi, supaya UI langsung menunjukkan kenapa pesan belum
 * terkirim; worker melepasnya ke "queued" begitu syaratnya terpenuhi.
 */
export function initialOutboxState(input: InitialOutboxInput): { channel: OutboxChannel; status: OutboxStatus; holdReason: string | null } {
  if (input.mode === "manual") return { channel: "manual", status: "manual_pending", holdReason: null };
  if (!input.autoEnabled) return { channel: "waha", status: "held", holdReason: holdReasonMessage("auto_disabled") };
  if (!input.wahaConfigured) {
    return { channel: "waha", status: "held", holdReason: holdReasonMessage("waha_not_configured", { wahaProblem: input.wahaProblem }) };
  }
  return { channel: "waha", status: "queued", holdReason: null };
}

export type OutboxAction = "retry" | "cancel" | "markSent";

/**
 * Aksi yang boleh dilakukan pada pesan:
 * - retry: pesan WAHA yang gagal / dibatalkan diantrekan lagi (percobaan dihitung ulang dari nol);
 * - cancel: pesan yang belum terkirim (antre, ditahan, menunggu kirim manual, gagal);
 * - markSent: pesan sudah dikirim manusia (manual, atau pesan WAHA yang akhirnya dikirim manual).
 * Pesan "sending" tidak bisa diubah: worker sedang memanggil WAHA.
 */
export function outboxActionAllowed(action: OutboxAction, msg: { status: OutboxStatus; channel: OutboxChannel }): boolean {
  switch (action) {
    case "retry":
      return msg.channel === "waha" && (msg.status === "failed" || msg.status === "cancelled");
    case "cancel":
      return msg.status === "queued" || msg.status === "held" || msg.status === "manual_pending" || msg.status === "failed";
    case "markSent":
      return msg.status === "manual_pending" || msg.status === "queued" || msg.status === "held" || msg.status === "failed";
  }
}

/** Status asal yang diizinkan untuk sebuah aksi di kanal mana pun (untuk klausa WHERE yang atomik). */
export function outboxActionStatuses(action: OutboxAction): OutboxStatus[] {
  return OUTBOX_STATUSES.filter(
    (status) => outboxActionAllowed(action, { status, channel: "waha" }) || outboxActionAllowed(action, { status, channel: "manual" }),
  );
}

/** Ack WAHA: -1 gagal, 0 pending, 1 terkirim ke server, 2 diterima perangkat, 3 dibaca, 4 diputar. */
export const ACK_LABELS: Record<number, string> = {
  [-1]: "Gagal di WhatsApp",
  0: "Menunggu",
  1: "Terkirim ke server",
  2: "Diterima",
  3: "Dibaca",
  4: "Diputar",
};

/**
 * Ack baru setelah event webhook. Event bisa datang tidak berurutan, jadi ack hanya naik
 * (dibaca tidak turun jadi diterima). Ack gagal (-1) hanya berlaku bila pesan belum diterima.
 */
export function nextAck(current: number | null | undefined, incoming: number): number {
  if (current === null || current === undefined) return incoming;
  if (incoming === -1) return current >= 2 ? current : -1;
  if (current === -1) return incoming >= 2 ? incoming : -1;
  return Math.max(current, incoming);
}
