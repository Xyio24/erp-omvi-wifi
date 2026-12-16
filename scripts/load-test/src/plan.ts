/** Rencana ukuran data sintetis (murni): jumlah pelanggan menentukan semua jumlah lain. */

export const LOAD_SIZES = { small: 2_000, large: 10_000 } as const;

export interface PlanInput {
  customers?: number | undefined;
  /** Jarak antar sampel time-series (menit). Poller asli: status 1 menit, redaman & traffic 5 menit. */
  sampleIntervalMin?: number | undefined;
  /** Hari sampel time-series. */
  sampleDays?: number | undefined;
  /** Bulan riwayat pembayaran. */
  paymentMonths?: number | undefined;
  /** Benih deterministik: benih sama + jangkar waktu sama = data sama persis. */
  seed?: string | undefined;
  /** Jangkar waktu ISO (dibulatkan ke menit). Bawaan: menit saat ini. */
  anchor?: string | undefined;
}

export interface LoadPlan {
  seed: string;
  /** Jangkar waktu (ISO UTC, dibulatkan ke menit). Sampel terbaru = jangkar. */
  anchor: string;
  customers: number;
  /** Pelanggan per area (1 area = 1 PON; kapasitas 128, diisi ±78%). */
  perArea: number;
  areas: number;
  technicians: number;
  paymentMonths: number;
  sampleDays: number;
  sampleIntervalMin: number;
  psbWorkOrders: number;
  faultWorkOrders: number;
  tickets: number;
  openAlarms: number;
  clearedAlarms: number;
  conversations: number;
  messagesPerConversation: number;
}

export const PER_AREA = 100;
/**
 * Dua jam terakhir diisi dengan kerapatan sebenarnya poller (status tiap 1 menit, redaman & traffic tiap 5 menit)
 * supaya ringkasan NOC (yang hanya melihat sampel segar) dan mesin alarm bekerja pada data realistis; sisa
 * tujuh hari memakai interval --sample-interval agar jumlah barisnya tetap terkendali.
 */
export const DENSE_WINDOW_MIN = 120;
export const MIN_CUSTOMERS = 10;
export const MAX_CUSTOMERS = 50_000;

const SEED_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function makePlan(input: PlanInput = {}): LoadPlan {
  const customers = input.customers ?? LOAD_SIZES.small;
  if (!Number.isInteger(customers) || customers < MIN_CUSTOMERS || customers > MAX_CUSTOMERS) {
    throw new Error(`Jumlah pelanggan harus bilangan bulat ${MIN_CUSTOMERS}-${MAX_CUSTOMERS}`);
  }
  const sampleIntervalMin = input.sampleIntervalMin ?? 15;
  if (!Number.isInteger(sampleIntervalMin) || sampleIntervalMin < 1 || sampleIntervalMin > 1440) throw new Error("Interval sampel 1-1440 menit");
  const sampleDays = input.sampleDays ?? 7;
  if (!Number.isInteger(sampleDays) || sampleDays < 1 || sampleDays > 30) throw new Error("Hari sampel 1-30");
  const paymentMonths = input.paymentMonths ?? 12;
  if (!Number.isInteger(paymentMonths) || paymentMonths < 1 || paymentMonths > 36) throw new Error("Bulan pembayaran 1-36");
  const seed = input.seed ?? "omvi-load";
  if (!SEED_RE.test(seed)) throw new Error("Benih hanya huruf, angka, _ atau - (maks. 32 karakter)");

  const anchorDate = input.anchor ? new Date(input.anchor) : new Date();
  if (Number.isNaN(anchorDate.getTime())) throw new Error("Jangkar waktu tidak valid (format ISO)");
  anchorDate.setUTCSeconds(0, 0);

  return {
    seed,
    anchor: anchorDate.toISOString(),
    customers,
    perArea: PER_AREA,
    areas: Math.ceil(customers / PER_AREA),
    technicians: 6,
    paymentMonths,
    sampleDays,
    sampleIntervalMin,
    psbWorkOrders: Math.floor(customers / 2),
    faultWorkOrders: Math.floor(customers / 4),
    tickets: Math.floor(customers / 8),
    openAlarms: Math.max(10, Math.floor(customers / 100)),
    clearedAlarms: Math.max(10, Math.floor(customers / 100)) * 10,
    conversations: Math.max(5, Math.floor(customers / 20)),
    messagesPerConversation: 5,
  };
}

/** Perkiraan jumlah baris time-series per tabel (untuk memberi peringatan sebelum menjalankan). */
export function estimateSampleRows(plan: LoadPlan): number {
  const perSub = Math.floor((plan.sampleDays * 24 * 60 - DENSE_WINDOW_MIN) / plan.sampleIntervalMin) + 1 + DENSE_WINDOW_MIN / 5;
  // ±88% pelanggan memiliki ONU
  return Math.round(plan.customers * 0.9 * perSub);
}
