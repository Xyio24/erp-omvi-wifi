import { addMonths, compareDates, diffDays, fullMonthsBetween, type LocalDate } from "./dates";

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
