/**
 * Aturan murni job harian penagihan (apps/worker): isolir otomatis, reminder H-n, dan tindak lanjut
 * batas masa isolir. Menggantikan sheet "C. Masa Isolir", "REMINDER ISOLIR H-1/H-2" dan script Winbox
 * manual. Tanpa I/O: dipakai worker (eksekusi), API (daftar & "Jalankan sekarang") dan web.
 */
import { z } from "zod";
import { compareDates, diffDays, fullMonthsBetween, type LocalDate } from "./dates";
import { isIsolationDeferred, isPastIsolationDeadline, shouldAutoIsolate } from "./isolation";

/** Nama antrean BullMQ (prefix kunci = WORKER_QUEUE_PREFIX). API memasukkan "Jalankan sekarang", worker mengeksekusi. */
export const BILLING_JOBS_QUEUE = "billing-jobs";

/** Job harian: setiap job paling banyak satu kali per tanggal bisnis (terjadwal). */
export const BILLING_JOB_NAMES = ["isolation", "reminders", "deadline"] as const;
export type BillingJobName = (typeof BILLING_JOB_NAMES)[number];

export const BILLING_JOB_LABELS: Record<BillingJobName, string> = {
  isolation: "Isolir jatuh tempo",
  reminders: "Reminder jatuh tempo",
  deadline: "Batas masa isolir",
};

export const BILLING_JOB_DESCRIPTIONS: Record<BillingJobName, string> = {
  isolation: "Mode otomatis: mengisolir layanan yang lewat jatuh tempo. Mode manual: hanya menghitung kandidat isolir.",
  reminders: "Memasukkan pesan reminder H-n ke antrean WhatsApp (sekali per layanan per jatuh tempo).",
  deadline: "Menghitung kandidat cabut (isolir melewati batas) dan umur isolir. Tidak pernah membuat WO otomatis.",
};

export const BILLING_JOB_TRIGGERS = ["schedule", "manual"] as const;
export type BillingJobTrigger = (typeof BILLING_JOB_TRIGGERS)[number];

export const BILLING_JOB_STATUSES = ["running", "success", "failed"] as const;
export type BillingJobStatus = (typeof BILLING_JOB_STATUSES)[number];

export const BILLING_JOB_STATUS_LABELS: Record<BillingJobStatus, string> = {
  running: "Berjalan",
  success: "Selesai",
  failed: "Gagal",
};

/** Isi job di antrean "billing-jobs" (JSON). */
export interface BillingJobData {
  /** Satu job, atau "all" untuk ketiganya berurutan (isolation, reminders, deadline). */
  job: BillingJobName | "all";
  trigger: BillingJobTrigger;
  /** ID user yang menekan "Jalankan sekarang" (null untuk jadwal). */
  requestedBy: string | null;
  /** ISO timestamp saat diminta (informasi saja). */
  requestedAt?: string;
}

// ---------------------------------------------------------------------------
// Pengaturan "billing_jobs"
// ---------------------------------------------------------------------------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "format jam HH:MM");

export const billingJobsSettingsSchema = z.object({
  /** Saklar utama penjadwal. Mati = tidak ada job terjadwal (kandidat tetap bisa dilihat & dijalankan manual). */
  enabled: z.boolean(),
  /** Jam job isolir jatuh tempo (waktu Asia/Jakarta). */
  isolationRunAt: hhmm,
  /** Isolir lebih lama dari ini (bulan) = kandidat cabut. */
  dismantleCandidateMonths: z.number().int().min(1).max(24),
});
export type BillingJobsSettings = z.infer<typeof billingJobsSettingsSchema>;

export const DEFAULT_BILLING_JOBS_SETTINGS: BillingJobsSettings = {
  enabled: true,
  isolationRunAt: "00:10",
  dismantleCandidateMonths: 3,
};

/** Ekspresi cron harian "m h * * *" dari "HH:MM" (dipakai penjadwal BullMQ dengan tz Asia/Jakarta). */
export function dailyCron(time: string): string {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!m) throw new Error(`Jam tidak valid: ${time}`);
  return `${Number(m[2])} ${Number(m[1])} * * *`;
}

// ---------------------------------------------------------------------------
// Kandidat isolir
// ---------------------------------------------------------------------------

export interface IsolationCandidateInput {
  status: string;
  isFasum: boolean;
  nextDueDate: LocalDate | null;
  isolationDeferredUntil?: LocalDate | null;
}

export interface IsolationCandidateResult {
  candidate: boolean;
  /** Berapa hari lewat jatuh tempo (0 = tepat jatuh tempo); null bila tanpa jatuh tempo. */
  daysOverdue: number | null;
}

/**
 * Kandidat isolir = layanan aktif, bukan fasum, lewat jatuh tempo (+ toleransi graceDays) dan tidak
 * sedang ditunda. Aturannya SAMA dengan isolir otomatis (shouldAutoIsolate): mode manual hanya
 * menampilkan daftarnya untuk admin; mode otomatis mengisolirnya.
 */
export function isolationCandidate(
  sub: IsolationCandidateInput,
  today: LocalDate,
  graceDays = 0,
): IsolationCandidateResult {
  const decision = shouldAutoIsolate(sub, today, { mode: "auto", graceDays });
  return { candidate: decision.isolate, daysOverdue: sub.nextDueDate ? diffDays(sub.nextDueDate, today) : null };
}

/** Layanan aktif yang jatuh temponya sudah lewat tetapi ditunda (ditampilkan sebagai "ditunda", bukan kandidat). */
export function isOverdueDeferred(sub: IsolationCandidateInput, today: LocalDate): boolean {
  return (
    sub.status === "active" &&
    !sub.isFasum &&
    sub.nextDueDate !== null &&
    compareDates(sub.nextDueDate, today) <= 0 &&
    isIsolationDeferred(sub.isolationDeferredUntil, today)
  );
}

// ---------------------------------------------------------------------------
// Reminder H-n
// ---------------------------------------------------------------------------

/**
 * Template reminder untuk offset hari (keputusan owner #83): hari-H (offset 0) memakai REMINDER_H0
 * ("jatuh tempo hari ini"), H-1 memakai REMINDER_H1, H-2 atau lebih memakai REMINDER_H2. Template
 * H-1 dan H-2 memakai {{sisa_hari}}, jadi offset lain (mis. H-3, H-5) tetap terbaca benar tanpa
 * template baru. Batasan: teks H-2 selalu berbunyi "akan jatuh tempo N hari lagi".
 */
export function reminderTemplateKey(offsetDays: number): "REMINDER_H2" | "REMINDER_H1" | "REMINDER_H0" {
  if (offsetDays >= 2) return "REMINDER_H2";
  return offsetDays >= 1 ? "REMINDER_H1" : "REMINDER_H0";
}

/** Kunci idempoten pesan reminder: satu pesan per layanan + jatuh tempo + offset (tidak pernah terkirim dua kali). */
export function reminderDedupeKey(subscriptionId: string, dueDate: LocalDate, offsetDays: number): string {
  return `reminder:${subscriptionId}:${dueDate}:h${offsetDays}`;
}

/** Kunci idempoten pesan ISOLIR otomatis: satu pesan per layanan per tanggal isolir. */
export function isolationNoticeDedupeKey(subscriptionId: string, isolatedOn: LocalDate): string {
  return `isolir:${subscriptionId}:${isolatedOn}`;
}

// ---------------------------------------------------------------------------
// Kandidat cabut & umur isolir
// ---------------------------------------------------------------------------

/** Layanan isolir yang melewati batas masa isolir (isolationDeadline < hari ini) menjadi kandidat cabut. */
export function isDismantleCandidate(isolatedSince: LocalDate | null, today: LocalDate, months: number): boolean {
  return isolatedSince !== null && isPastIsolationDeadline(isolatedSince, today, months);
}

export type IsolationAgeGroup = "under_6_months" | "over_6_months";

export const ISOLATION_AGE_LABELS: Record<IsolationAgeGroup, string> = {
  under_6_months: "Isolir < 6 bulan",
  over_6_months: "Isolir ≥ 6 bulan",
};

/** Kelompok umur isolir: < 6 bulan penuh atau >= 6 bulan penuh sejak tanggal isolir. */
export function isolationAgeGroup(isolatedSince: LocalDate, today: LocalDate): IsolationAgeGroup {
  return fullMonthsBetween(isolatedSince, today) >= 6 ? "over_6_months" : "under_6_months";
}

export interface AgingRow {
  isolatedSince: LocalDate | null;
  /** Perkiraan tagihan untuk membuka isolir (harga satu periode paket). */
  amount: number;
}

export interface AgingSummary {
  group: IsolationAgeGroup;
  count: number;
  outstanding: number;
}

/** Ringkasan umur isolir per kelompok + total tagihan tertunggak. Layanan tanpa tanggal isolir masuk < 6 bulan. */
export function summarizeIsolationAging(
  rows: readonly AgingRow[],
  today: LocalDate,
): { groups: AgingSummary[]; total: { count: number; outstanding: number } } {
  const groups: Record<IsolationAgeGroup, AgingSummary> = {
    under_6_months: { group: "under_6_months", count: 0, outstanding: 0 },
    over_6_months: { group: "over_6_months", count: 0, outstanding: 0 },
  };
  for (const r of rows) {
    const g = groups[r.isolatedSince ? isolationAgeGroup(r.isolatedSince, today) : "under_6_months"];
    g.count += 1;
    g.outstanding += r.amount;
  }
  const list = [groups.under_6_months, groups.over_6_months];
  return {
    groups: list,
    total: { count: list.reduce((s, g) => s + g.count, 0), outstanding: list.reduce((s, g) => s + g.outstanding, 0) },
  };
}
