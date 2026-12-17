/**
 * Koreksi jatuh tempo layanan (keputusan owner #53). Hanya mengubah tanggal jatuh tempo berikutnya:
 * tidak ada pembayaran / baris kas baru, dan status isolir tidak berubah otomatis (buka isolir dan isolir
 * tetap aksi manual terpisah). Owner/super admin saja, alasan wajib, tercatat di audit (sebelum/sesudah).
 */
import { compareDates, diffDays, type LocalDate } from "./dates";
import type { SubscriptionStatus } from "./subscription";

export const DUE_DATE_CORRECTION_MIN_REASON = 5;
export const DUE_DATE_CORRECTION_MAX_REASON = 500;
/** Batas wajar koreksi: sampai 3 tahun ke belakang dan 2 tahun ke depan dari hari ini. */
export const DUE_DATE_CORRECTION_MAX_PAST_DAYS = 1095;
export const DUE_DATE_CORRECTION_MAX_FUTURE_DAYS = 730;

/** Status layanan yang boleh dikoreksi jatuh temponya (yang memang ditagih). */
export const DUE_DATE_CORRECTION_STATUSES: readonly SubscriptionStatus[] = ["active", "isolated"];

export interface DueDateCorrectionInput {
  status: SubscriptionStatus;
  isFasum: boolean;
  current: LocalDate | null;
  next: LocalDate;
  today: LocalDate;
}

/** Pesan penolakan (Indonesia) atau null bila koreksi boleh dilakukan. */
export function dueDateCorrectionBlockedReason(input: DueDateCorrectionInput): string | null {
  if (!DUE_DATE_CORRECTION_STATUSES.includes(input.status)) {
    return "Jatuh tempo hanya bisa dikoreksi untuk layanan yang aktif atau terisolir";
  }
  if (input.isFasum) return "Layanan fasum tidak punya jatuh tempo";
  if (input.current && compareDates(input.current, input.next) === 0) return "Jatuh tempo baru sama dengan yang sekarang";
  if (compareDates(input.next, input.today) < 0 && diffDays(input.next, input.today) > DUE_DATE_CORRECTION_MAX_PAST_DAYS) {
    return "Jatuh tempo baru terlalu jauh di masa lalu";
  }
  if (compareDates(input.next, input.today) > 0 && diffDays(input.today, input.next) > DUE_DATE_CORRECTION_MAX_FUTURE_DAYS) {
    return "Jatuh tempo baru terlalu jauh di masa depan";
  }
  return null;
}
