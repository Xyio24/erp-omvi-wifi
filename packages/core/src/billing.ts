import { addDays, compareDates, type LocalDate } from "./dates";

/**
 * Aturan jatuh tempo OMVI NET (prabayar, siklus bergulir per pelanggan).
 *
 * Sumber:
 *  - validasiWorkOrderPSB: Expired = tanggal validasi + 30 hari.
 *  - Kasir Pembayaran C18/C19:
 *      Jatuh Tempo Sebelumnya = (status AKTIF) ? Expired lama : TODAY()
 *      Jatuh Tempo Selanjutnya = Jatuh Tempo Sebelumnya + 30
 *
 * Status AKTIF di sheet artinya Expired > hari ini, sehingga aturan bisa diturunkan langsung
 * dari tanggal: kalau jatuh tempo lama masih di depan tanggal bayar, perpanjang dari jatuh tempo
 * lama; kalau sudah lewat (isolir), mulai dari tanggal bayar.
 */
export const DEFAULT_CYCLE_DAYS = 30;

export interface DueDateInput {
  /** Jatuh tempo sebelum pembayaran ini. null untuk pelanggan baru (PSB). */
  previousDueDate: LocalDate | null;
  /** Tanggal pembayaran diterima (tanggal lokal Asia/Jakarta). */
  paymentDate: LocalDate;
  /** Berapa periode yang dibayar sekaligus (default 1). */
  periods?: number;
  cycleDays?: number;
}

export interface DueDateResult {
  /** Tanggal dasar perhitungan ("Jatuh Tempo Sebelumnya" di kwitansi). */
  base: LocalDate;
  /** Jatuh tempo baru. */
  next: LocalDate;
  /** true kalau pelanggan sedang isolir/baru, sehingga dihitung dari tanggal bayar. */
  restartedFromPayment: boolean;
}

export function computeNextDueDate(input: DueDateInput): DueDateResult {
  const periods = input.periods ?? 1;
  const cycle = input.cycleDays ?? DEFAULT_CYCLE_DAYS;
  if (!Number.isInteger(periods) || periods < 1) throw new Error(`Jumlah periode harus >= 1: ${periods}`);
  if (!Number.isInteger(cycle) || cycle < 1) throw new Error(`Siklus hari harus >= 1: ${cycle}`);

  const stillActive =
    input.previousDueDate !== null && compareDates(input.previousDueDate, input.paymentDate) > 0;
  const base = stillActive ? input.previousDueDate! : input.paymentDate;
  return { base, next: addDays(base, cycle * periods), restartedFromPayment: !stillActive };
}

/** Jatuh tempo pertama saat PSB divalidasi. */
export function firstDueDate(activationDate: LocalDate, cycleDays = DEFAULT_CYCLE_DAYS): LocalDate {
  return addDays(activationDate, cycleDays);
}
