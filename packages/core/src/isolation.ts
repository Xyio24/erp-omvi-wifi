import { addDays, addMonths, compareDates, diffDays, fullMonthsBetween, type LocalDate } from "./dates";

/**
 * Status tagihan pelanggan (porting rumus "DB Pelanggan Active"!AE7):
 *   IF(Expired="-", "FASUM", IF(Expired="", "ISOLIR", IF(INT(Expired) <= INT(TODAY()), "ISOLIR", "AKTIF BERLANGGANAN")))
 *
 * Catatan bug di sheet lama: Kasir & Reminder mencari "AKTIVE BERLANGGANAN" (typo) sehingga tidak
 * pernah cocok. Di ERP status memakai enum, jadi typo semacam itu tidak mungkin terjadi.
 */
export type BillingStatus = "AKTIF" | "ISOLIR" | "FASUM";

export interface BillingStatusInput {
  isFasum: boolean;
  nextDueDate: LocalDate | null;
  today: LocalDate;
}

export function billingStatus(input: BillingStatusInput): BillingStatus {
  if (input.isFasum) return "FASUM";
  if (input.nextDueDate === null) return "ISOLIR";
  return compareDates(input.nextDueDate, input.today) <= 0 ? "ISOLIR" : "AKTIF";
}

/** Batas masa isolir sebelum pelanggan jadi kandidat cabut (sheet: EDATE(tanggal isolir, 3)). */
export const DEFAULT_ISOLATION_GRACE_MONTHS = 3;

export function isolationDeadline(isolatedOn: LocalDate, graceMonths = DEFAULT_ISOLATION_GRACE_MONTHS): LocalDate {
  return addMonths(isolatedOn, graceMonths);
}

/** Sheet: IF(Deadline < TODAY(), "Lewat", ""). */
export function isPastIsolationDeadline(
  isolatedOn: LocalDate,
  today: LocalDate,
  graceMonths = DEFAULT_ISOLATION_GRACE_MONTHS,
): boolean {
  return compareDates(isolationDeadline(isolatedOn, graceMonths), today) < 0;
}

/**
 * Lama berlangganan sebelum isolir (sheet: DATEDIF(Tanggal PSB, Tanggal Isolir, "M")),
 * dikelompokkan K (< 6 bulan) dan L (>= 6 bulan) untuk analisa churn.
 */
export function tenureBeforeIsolation(psbDate: LocalDate, isolatedOn: LocalDate): { months: number; group: "K" | "L" } {
  const months = fullMonthsBetween(psbDate, isolatedOn);
  return { months, group: months < 6 ? "K" : "L" };
}

/** Default reminder: 2 hari dan 1 hari sebelum jatuh tempo (bisa diubah di Pengaturan). */
export const DEFAULT_REMINDER_OFFSETS = [2, 1] as const;

/**
 * Kembalikan offset reminder (H-n) yang berlaku hari ini, atau null. Hanya untuk status AKTIF.
 */
export function reminderOffsetForToday(
  nextDueDate: LocalDate,
  today: LocalDate,
  offsets: readonly number[] = DEFAULT_REMINDER_OFFSETS,
): number | null {
  const daysLeft = diffDays(today, nextDueDate);
  return offsets.includes(daysLeft) ? daysLeft : null;
}

// ---------------------------------------------------------------------------
// Mode isolir (keputusan owner 14 Des 2026): manual atau otomatis + tunda isolir per layanan
// ---------------------------------------------------------------------------

/** Mode isolir: "manual" = hanya lewat tombol di ERP (bawaan); "auto" = job harian mengisolir yang jatuh tempo. */
export const ISOLATION_MODES = ["manual", "auto"] as const;
export type IsolationMode = (typeof ISOLATION_MODES)[number];
export const DEFAULT_ISOLATION_MODE: IsolationMode = "manual";

export const ISOLATION_MODE_LABELS: Record<IsolationMode, string> = {
  manual: "Manual",
  auto: "Otomatis",
};

/** Batas lama tunda isolir sekali set (hari ke depan dari hari ini). */
export const MAX_ISOLATION_DEFERRAL_DAYS = 60;

/** Bagian pengaturan "isolation" yang menentukan isolir otomatis. */
export interface AutoIsolationSettings {
  mode: IsolationMode;
  /** Toleransi hari setelah jatuh tempo sebelum diisolir otomatis (0 = tepat saat jatuh tempo). */
  graceDays?: number;
}

export interface AutoIsolationSubscription {
  status: string;
  isFasum: boolean;
  nextDueDate: LocalDate | null;
  /** Tunda isolir sampai tanggal ini (termasuk). null = tidak ditunda. */
  isolationDeferredUntil?: LocalDate | null;
}

export type AutoIsolationReason =
  | "mode_manual"
  | "not_active"
  | "fasum"
  | "no_due_date"
  | "within_grace"
  | "deferred"
  | "overdue";

export interface AutoIsolationDecision {
  isolate: boolean;
  reason: AutoIsolationReason;
}

/**
 * Apakah layanan ini harus diisolir otomatis hari ini? Dipakai job harian (gelombang 3).
 * Urutan pemeriksaan: mode manual -> bukan layanan aktif -> fasum -> tanpa jatuh tempo ->
 * belum lewat toleransi -> sedang ditunda -> lewat jatuh tempo (isolir).
 * Tunda isolir yang sudah lewat tanggalnya otomatis tidak berlaku lagi.
 */
export function shouldAutoIsolate(
  subscription: AutoIsolationSubscription,
  today: LocalDate,
  settings: AutoIsolationSettings,
): AutoIsolationDecision {
  if (settings.mode !== "auto") return { isolate: false, reason: "mode_manual" };
  if (subscription.status !== "active") return { isolate: false, reason: "not_active" };
  if (subscription.isFasum) return { isolate: false, reason: "fasum" };
  if (!subscription.nextDueDate) return { isolate: false, reason: "no_due_date" };
  const graceDays = Math.max(0, Math.trunc(settings.graceDays ?? 0));
  if (compareDates(addDays(subscription.nextDueDate, graceDays), today) > 0) return { isolate: false, reason: "within_grace" };
  if (isIsolationDeferred(subscription.isolationDeferredUntil, today)) return { isolate: false, reason: "deferred" };
  return { isolate: true, reason: "overdue" };
}

/** Masih ditunda hari ini? (tanggal tunda berlaku sampai akhir harinya) */
export function isIsolationDeferred(deferredUntil: LocalDate | null | undefined, today: LocalDate): boolean {
  return Boolean(deferredUntil) && compareDates(deferredUntil as LocalDate, today) >= 0;
}

/** Tanggal tunda isolir harus hari ini sampai MAX_ISOLATION_DEFERRAL_DAYS ke depan. Mengembalikan pesan error atau null. */
export function validateIsolationDeferral(until: LocalDate, today: LocalDate): string | null {
  if (compareDates(until, today) < 0) return "Tanggal tunda isolir tidak boleh sebelum hari ini";
  if (diffDays(today, until) > MAX_ISOLATION_DEFERRAL_DAYS) {
    return `Tunda isolir maksimal ${MAX_ISOLATION_DEFERRAL_DAYS} hari dari hari ini`;
  }
  return null;
}
