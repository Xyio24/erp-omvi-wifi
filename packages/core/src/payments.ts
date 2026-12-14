/**
 * Aturan kasir & pembayaran (menggantikan sheet "Kasir Pembayaran" dan "LOG Payment").
 *
 * - Prabayar bergulir: layanan AKTIF yang masih punya sisa masa aktif diperpanjang dari jatuh
 *   tempo lama; layanan ISOLIR (atau yang jatuh temponya sudah lewat) dihitung ulang dari tanggal
 *   bayar. Perhitungan tanggal memakai computeNextDueDate di billing.ts.
 * - Nominal = harga paket x jumlah periode. Harga hanya diambil dari tabel paket.
 * - Layanan fasum tidak membayar.
 * - Nomor kuitansi "KW-<YYMM>-<NNNN>" dari tabel counters (per bulan, di dalam transaksi).
 */
import { computeNextDueDate } from "./billing";
import { compareDates, diffDays, type LocalDate } from "./dates";
import { SUBSCRIPTION_STATUS_LABELS, type SubscriptionStatus } from "./subscription";

export const PAYMENT_METHODS = ["cash", "transfer", "gateway"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Tunai",
  transfer: "Transfer",
  gateway: "Payment gateway",
};

export const PAYMENT_SOURCES = ["psb", "cashier", "gateway", "migration"] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

export const PAYMENT_SOURCE_LABELS: Record<PaymentSource, string> = {
  psb: "PSB",
  cashier: "Kasir",
  gateway: "Gateway",
  migration: "Migrasi",
};

/** Jumlah periode maksimum dalam satu pembayaran. */
export const MAX_PAYMENT_PERIODS = 12;
/** Batas nominal manual (override admin) supaya salah ketik tidak tercatat miliaran. */
export const MAX_PAYMENT_AMOUNT = 100_000_000;

/** Kategori kas sistem untuk uang masuk dari pembayaran pelanggan. */
export const PAYMENT_CASH_CATEGORY = "Pembayaran Pelanggan";

/** Prefix nomor kuitansi. */
export const PAYMENT_CODE_PREFIX = "KW";

/** "2026-12-14" -> "2612" (tahun 2 digit + bulan). */
export function documentPeriod(date: LocalDate): string {
  return `${date.slice(2, 4)}${date.slice(5, 7)}`;
}

/** Kunci baris counters untuk nomor kuitansi bulan tanggal tersebut, mis. "KW-2612". */
export function paymentCounterKey(date: LocalDate): string {
  return `${PAYMENT_CODE_PREFIX}-${documentPeriod(date)}`;
}

/** Nomor kuitansi: KW-2612-0001 (nomor urut minimal 4 digit, per bulan). */
export function formatPaymentCode(date: LocalDate, sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error(`Nomor urut kuitansi tidak valid: ${sequence}`);
  return `${paymentCounterKey(date)}-${String(sequence).padStart(4, "0")}`;
}

/** Status layanan yang bisa dibayar di kasir. */
export const PAYABLE_STATUSES: readonly SubscriptionStatus[] = ["active", "isolated"];

export interface PayabilityInput {
  status: SubscriptionStatus;
  isFasum: boolean;
  /** PSB: pembayaran pertama saat layanan masih menunggu pasang (dipanggil validasi PSB). */
  allowPendingInstall?: boolean;
}

/** Alasan layanan tidak bisa dibayar (Bahasa Indonesia), atau null bila boleh. */
export function paymentBlockedReason(input: PayabilityInput): string | null {
  if (input.status === "terminated") return "Layanan sudah berhenti";
  if (input.isFasum) return "Layanan fasum tidak ditagih";
  if (input.status === "pending_install" && input.allowPendingInstall) return null;
  if (!PAYABLE_STATUSES.includes(input.status)) {
    return `Layanan berstatus ${SUBSCRIPTION_STATUS_LABELS[input.status]}; pembayaran hanya untuk layanan Aktif atau Isolir`;
  }
  return null;
}

/** Hari keterlambatan: 0 bila jatuh tempo masih di depan, >= 0 bila sudah lewat (jatuh tempo hari ini = 0). */
export function daysOverdue(nextDueDate: LocalDate | null, today: LocalDate): number | null {
  if (!nextDueDate) return null;
  return Math.max(0, diffDays(nextDueDate, today));
}

export interface PaymentPlanInput extends PayabilityInput {
  /** Jatuh tempo layanan sebelum pembayaran (null untuk layanan baru). */
  previousDueDate: LocalDate | null;
  /** Tanggal bayar (Asia/Jakarta). */
  paymentDate: LocalDate;
  periods: number;
  /** Harga paket per periode (Rupiah). */
  unitPrice: number;
  cycleDays: number;
}

export interface PaymentPlan {
  periods: number;
  unitPrice: number;
  /** Nominal normal = harga paket x periode. */
  amount: number;
  previousDueDate: LocalDate | null;
  /** "Jatuh Tempo Sebelumnya" di kuitansi = dasar perhitungan. */
  periodStart: LocalDate;
  /** Jatuh tempo baru. */
  periodEnd: LocalDate;
  /** true bila dihitung dari tanggal bayar (isolir / sudah lewat jatuh tempo / layanan baru). */
  restartedFromPayment: boolean;
  /** Layanan sedang isolir dan akan dibuka kembali oleh pembayaran ini. */
  wasIsolated: boolean;
}

/** Validasi jumlah periode (1..MAX_PAYMENT_PERIODS). */
export function assertPaymentPeriods(periods: number): void {
  if (!Number.isInteger(periods) || periods < 1 || periods > MAX_PAYMENT_PERIODS) {
    throw new Error(`Jumlah periode harus 1–${MAX_PAYMENT_PERIODS}`);
  }
}

/**
 * Rencana pembayaran: periode, nominal, dan jatuh tempo baru. Melempar Error berbahasa Indonesia
 * bila layanan tidak bisa dibayar.
 *
 * Layanan ISOLIR selalu dihitung ulang dari tanggal bayar (walau jatuh tempo lamanya masih di
 * depan, mis. isolir manual). Layanan AKTIF mengikuti computeNextDueDate: diperpanjang dari jatuh
 * tempo lama selama masih di depan tanggal bayar, selain itu dari tanggal bayar (sama dengan sheet).
 */
export function planPayment(input: PaymentPlanInput): PaymentPlan {
  const blocked = paymentBlockedReason(input);
  if (blocked) throw new Error(blocked);
  assertPaymentPeriods(input.periods);
  if (!Number.isInteger(input.unitPrice) || input.unitPrice <= 0) throw new Error("Harga paket belum diisi");

  const wasIsolated = input.status === "isolated";
  const due = computeNextDueDate({
    previousDueDate: wasIsolated ? null : input.previousDueDate,
    paymentDate: input.paymentDate,
    periods: input.periods,
    cycleDays: input.cycleDays,
  });
  return {
    periods: input.periods,
    unitPrice: input.unitPrice,
    amount: input.unitPrice * input.periods,
    previousDueDate: input.previousDueDate,
    periodStart: due.base,
    periodEnd: due.next,
    restartedFromPayment: due.restartedFromPayment,
    wasIsolated,
  };
}

/** Validasi nominal manual (override admin): bilangan bulat 1..MAX_PAYMENT_AMOUNT dan alasan wajib. */
export function assertAmountOverride(amount: number, reason: string | null | undefined): void {
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_PAYMENT_AMOUNT) {
    throw new Error(`Nominal harus bilangan bulat Rp 1 – Rp ${MAX_PAYMENT_AMOUNT.toLocaleString("id-ID")}`);
  }
  if (!reason?.trim()) throw new Error("Alasan nominal manual wajib diisi");
}

// ---------------------------------------------------------------------------
// Pembatalan (void)
// ---------------------------------------------------------------------------

export interface VoidCheckInput {
  payment: {
    id: string;
    code: string;
    source: PaymentSource;
    subscriptionId: string | null;
    voidedAt: Date | string | null;
    periodEnd: LocalDate | null;
  };
  /** Pembayaran sah (belum batal) terakhir layanan yang sama. */
  latest: { id: string; code: string } | null;
  /** Jatuh tempo layanan saat ini. */
  currentDueDate: LocalDate | null;
}

/**
 * Pembayaran hanya bisa dibatalkan bila: belum batal, dicatat oleh ERP (bukan hasil migrasi),
 * merupakan pembayaran sah terakhir layanannya, dan jatuh tempo layanan belum diubah sejak itu.
 * Dengan begitu jatuh tempo lama bisa dikembalikan tanpa merusak periode pembayaran lain.
 */
export function voidBlockedReason(input: VoidCheckInput): string | null {
  const p = input.payment;
  if (p.voidedAt) return `Pembayaran ${p.code} sudah dibatalkan`;
  if (p.source === "migration") return "Pembayaran hasil migrasi tidak bisa dibatalkan dari ERP";
  if (!p.subscriptionId) return "Pembayaran ini tidak terhubung ke layanan";
  if (!input.latest || input.latest.id !== p.id) {
    return `Hanya pembayaran terakhir layanan ini yang bisa dibatalkan${input.latest ? ` (${input.latest.code})` : ""}`;
  }
  if (!p.periodEnd || !input.currentDueDate || compareDates(p.periodEnd, input.currentDueDate) !== 0) {
    return "Jatuh tempo layanan sudah berubah sejak pembayaran ini; ubah jatuh tempo secara manual";
  }
  return null;
}
