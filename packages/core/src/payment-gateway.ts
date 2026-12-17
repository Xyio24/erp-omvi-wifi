/**
 * Aturan murni payment gateway (QRIS & virtual account). Tanpa I/O dan tanpa API Node: dipakai
 * layanan API (checkout, webhook), worker (kedaluwarsa, polling, rekonsiliasi) dan web.
 *
 * Alur uang (lihat docs/payment-gateway.md):
 *   checkout (charge pending) -> pelanggan membayar -> webhook "paid" -> SATU transaksi:
 *   recordPayment(source "gateway") + tandai charge paid. Nominal tidak cocok, charge tidak dikenal,
 *   atau periode yang sama sudah dibayar lewat kasir -> status "review", TIDAK PERNAH diposting otomatis.
 */
import { z } from "zod";

export const GATEWAY_PROVIDERS = ["none", "simulator", "midtrans", "xendit"] as const;
export type GatewayProvider = (typeof GATEWAY_PROVIDERS)[number];
/** Provider yang benar-benar tersimpan di tabel charge (bukan "none"). */
export type ActiveGatewayProvider = Exclude<GatewayProvider, "none">;
export const ACTIVE_GATEWAY_PROVIDERS = ["simulator", "midtrans", "xendit"] as const satisfies readonly ActiveGatewayProvider[];
/** Provider sungguhan: butuh kunci API tersimpan. Simulator tidak memanggil jaringan sama sekali. */
export const REAL_GATEWAY_PROVIDERS = ["midtrans", "xendit"] as const;

export const GATEWAY_PROVIDER_LABELS: Record<GatewayProvider, string> = {
  none: "Tidak dipakai",
  simulator: "Simulator (uji coba)",
  midtrans: "Midtrans",
  xendit: "Xendit",
};

export const GATEWAY_ENVIRONMENTS = ["sandbox", "production"] as const;
export type GatewayEnvironment = (typeof GATEWAY_ENVIRONMENTS)[number];
export const GATEWAY_ENVIRONMENT_LABELS: Record<GatewayEnvironment, string> = { sandbox: "Sandbox (uji)", production: "Produksi" };

export const GATEWAY_CHANNELS = ["qris", "va"] as const;
export type GatewayChannel = (typeof GATEWAY_CHANNELS)[number];
export const GATEWAY_CHANNEL_LABELS: Record<GatewayChannel, string> = { qris: "QRIS", va: "Virtual account" };

/** Bank virtual account yang didukung (kode huruf besar; adapter memetakannya ke format provider). */
export const GATEWAY_BANKS = [
  { code: "BCA", name: "BCA" },
  { code: "BNI", name: "BNI" },
  { code: "BRI", name: "BRI" },
  { code: "MANDIRI", name: "Mandiri" },
  { code: "PERMATA", name: "Permata" },
  { code: "CIMB", name: "CIMB Niaga" },
] as const;
export type GatewayBankCode = (typeof GATEWAY_BANKS)[number]["code"];
export const GATEWAY_BANK_CODES = GATEWAY_BANKS.map((b) => b.code) as [GatewayBankCode, ...GatewayBankCode[]];

export function gatewayBankName(code: string | null | undefined): string {
  return GATEWAY_BANKS.find((b) => b.code === code)?.name ?? code ?? "-";
}

export const CHARGE_STATUSES = ["pending", "paid", "expired", "failed", "review"] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];
export const CHARGE_STATUS_LABELS: Record<ChargeStatus, string> = {
  pending: "Menunggu bayar",
  paid: "Lunas",
  expired: "Kedaluwarsa",
  failed: "Gagal / dibatalkan",
  review: "Perlu ditinjau",
};

/** Alasan sebuah charge masuk antrean tinjauan (review). */
export const REVIEW_REASONS = ["amount_mismatch", "period_paid", "poll_paid", "environment_mismatch", "post_failed", "payment_voided"] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];
export const REVIEW_REASON_LABELS: Record<ReviewReason | "unknown_charge", string> = {
  amount_mismatch: "Nominal yang dibayar berbeda dengan tagihan",
  period_paid: "Periode yang sama sudah dibayar lewat kasir (kandidat pengembalian dana)",
  poll_paid: "Provider melaporkan lunas lewat pengecekan status, webhook belum masuk",
  environment_mismatch: "Notifikasi berasal dari lingkungan (sandbox/produksi) yang berbeda dengan tagihan",
  post_failed: "Pembayaran tidak bisa diposting ke layanan (mis. layanan sudah berhenti)",
  payment_voided: "Pembayarannya dibatalkan kasir; uang sudah diterima provider, pengembalian dana dilakukan manual",
  unknown_charge: "Notifikasi untuk tagihan yang tidak dikenal",
};

/** Hasil pemrosesan satu notifikasi (kolom payment_gateway_events.result). */
export const EVENT_RESULTS = [
  "paid", // diposting menjadi pembayaran
  "duplicate", // event yang sama sudah pernah diproses
  "already_paid", // charge sudah lunas lewat event lain
  "expired", // charge ditandai kedaluwarsa
  "failed", // charge ditandai gagal
  "pending", // provider masih menunggu pembayaran
  "review", // ditahan untuk tinjauan staf
  "unknown_charge", // external id tidak dikenal
  "ignored", // jenis event tidak dipakai
] as const;
export type EventResult = (typeof EVENT_RESULTS)[number];

/** Batas jumlah charge menunggu bayar per layanan (cegah pembuatan QR/VA berulang). */
export const MAX_PENDING_CHARGES_PER_SUBSCRIPTION = 5;

export const GATEWAY_EXPIRY_LIMITS = { min: 5, max: 10_080 } as const;
export const GATEWAY_MAX_ADMIN_FEE = 100_000;
export const GATEWAY_MAX_PERIODS = 12;

// ---------------------------------------------------------------------------
// Pengaturan "payment_gateway"
// ---------------------------------------------------------------------------

const feeRule = z.object({
  /** Biaya tetap per transaksi (Rp). */
  fixed: z.number().int().min(0).max(1_000_000),
  /** Biaya persentase dalam basis poin (70 = 0,7%). */
  percentBps: z.number().int().min(0).max(1000),
});

export const paymentGatewaySettingsSchema = z
  .object({
    provider: z.enum(GATEWAY_PROVIDERS).default("none"),
    environment: z.enum(GATEWAY_ENVIRONMENTS).default("sandbox"),
    channels: z.object({ qris: z.boolean(), va: z.boolean() }).default({ qris: true, va: true }),
    /** Bank VA yang ditawarkan ke pelanggan (kode huruf besar). */
    banks: z.array(z.enum(GATEWAY_BANK_CODES)).max(GATEWAY_BANK_CODES.length).default(["BCA", "BNI", "BRI", "MANDIRI"]),
    /** Akun kas tujuan uang gateway (rekening bank/e-wallet yang menerima pencairan provider). */
    cashAccountId: z.uuid("Akun kas tidak valid").nullable().default(null),
    /** Masa berlaku QR/VA sejak dibuat (menit). */
    expiryMinutes: z.number().int().min(GATEWAY_EXPIRY_LIMITS.min).max(GATEWAY_EXPIRY_LIMITS.max).default(1440),
    /** Biaya admin yang ditambahkan ke tagihan pelanggan (Rp, per transaksi). */
    adminFee: z.number().int().min(0).max(GATEWAY_MAX_ADMIN_FEE).default(0),
    /** Catat biaya provider sebagai pengeluaran kas "Biaya Payment Gateway" saat pembayaran diposting. */
    recordProviderFee: z.boolean().default(false),
    /** Perkiraan biaya provider per kanal (dipakai bila recordProviderFee aktif). */
    providerFee: z.object({ qris: feeRule, va: feeRule }).default({ qris: { fixed: 0, percentBps: 0 }, va: { fixed: 0, percentBps: 0 } }),
    /** Cek status ke provider untuk charge yang menunggu lebih lama dari ini (menit; hanya bila kunci live tersimpan). */
    pollAfterMinutes: z.number().int().min(5).max(1440).default(15),
  })
  .superRefine((s, ctx) => {
    if (s.provider !== "none" && !s.channels.qris && !s.channels.va) {
      ctx.addIssue({ code: "custom", path: ["channels"], message: "Aktifkan minimal satu kanal (QRIS atau virtual account)" });
    }
    if (s.provider !== "none" && s.channels.va && s.banks.length === 0) {
      ctx.addIssue({ code: "custom", path: ["banks"], message: "Pilih minimal satu bank untuk virtual account" });
    }
  });

export type PaymentGatewaySettings = z.infer<typeof paymentGatewaySettingsSchema>;

export const DEFAULT_PAYMENT_GATEWAY_SETTINGS: PaymentGatewaySettings = {
  provider: "none",
  environment: "sandbox",
  channels: { qris: true, va: true },
  banks: ["BCA", "BNI", "BRI", "MANDIRI"],
  cashAccountId: null,
  expiryMinutes: 1440,
  adminFee: 0,
  recordProviderFee: false,
  providerFee: { qris: { fixed: 0, percentBps: 0 }, va: { fixed: 0, percentBps: 0 } },
  pollAfterMinutes: 15,
};

/** Isi publik untuk portal pelanggan & kasir: tanpa kunci, tanpa data internal. */
export interface GatewayPublicSettings {
  enabled: boolean;
  channels: GatewayChannel[];
  banks: { code: string; name: string }[];
}

/**
 * Gateway siap dipakai: provider dipilih, akun kas tujuan ada, kunci tersimpan (provider sungguhan),
 * dan ada minimal satu kanal. `credentialsReady` datang dari database (kunci API tersimpan).
 */
export function gatewayPublicSettings(settings: PaymentGatewaySettings, credentialsReady: boolean): GatewayPublicSettings {
  const ready =
    settings.provider !== "none" &&
    settings.cashAccountId !== null &&
    // Simulator tidak pernah tampil ke pelanggan di production (QR/VA palsu)
    (settings.provider === "simulator" ? settings.environment !== "production" : credentialsReady);
  const channels: GatewayChannel[] = [];
  if (ready && settings.channels.qris) channels.push("qris");
  const banks = ready && settings.channels.va ? GATEWAY_BANKS.filter((b) => settings.banks.includes(b.code)).map((b) => ({ code: b.code, name: b.name })) : [];
  if (banks.length) channels.push("va");
  return { enabled: channels.length > 0, channels, banks };
}

// ---------------------------------------------------------------------------
// Nominal
// ---------------------------------------------------------------------------

export interface CheckoutAmount {
  /** Harga paket x jumlah periode. */
  baseAmount: number;
  adminFee: number;
  /** Yang dibayar pelanggan: baseAmount + adminFee. */
  totalAmount: number;
}

export function gatewayCheckoutAmount(input: { unitPrice: number; periods: number; adminFee: number }): CheckoutAmount {
  const { unitPrice, periods, adminFee } = input;
  if (!Number.isInteger(unitPrice) || unitPrice < 1) throw new Error("Harga paket tidak valid");
  if (!Number.isInteger(periods) || periods < 1 || periods > GATEWAY_MAX_PERIODS) throw new Error(`Jumlah periode harus 1 sampai ${GATEWAY_MAX_PERIODS}`);
  if (!Number.isInteger(adminFee) || adminFee < 0) throw new Error("Biaya admin tidak valid");
  const baseAmount = unitPrice * periods;
  return { baseAmount, adminFee, totalAmount: baseAmount + adminFee };
}

/** Perkiraan biaya provider (dibulatkan ke rupiah terdekat). 0 bila pencatatan biaya mati. */
export function estimateProviderFee(settings: Pick<PaymentGatewaySettings, "recordProviderFee" | "providerFee">, channel: GatewayChannel, amount: number): number {
  if (!settings.recordProviderFee) return 0;
  const rule = settings.providerFee[channel];
  return Math.max(0, Math.round(rule.fixed + (amount * rule.percentBps) / 10_000));
}

// ---------------------------------------------------------------------------
// Keputusan penyelesaian notifikasi "lunas"
// ---------------------------------------------------------------------------

export interface SettlementInput {
  charge: { status: ChargeStatus; amount: number };
  /** Nominal yang dilaporkan provider (null = tidak ada di notifikasi). */
  notifiedAmount: number | null;
  /** Ada pembayaran sah lain (kasir/PSB) untuk layanan ini yang dibuat setelah checkout. */
  periodPaidElsewhere: boolean;
  /** Lingkungan kunci yang memverifikasi notifikasi sama dengan lingkungan charge. */
  environmentMatches: boolean;
}

export type SettlementDecision =
  | { action: "post" }
  | { action: "review"; reason: ReviewReason }
  | { action: "ignore"; result: "already_paid" | "review" };

/**
 * Keputusan untuk notifikasi "lunas". Urutan pemeriksaan penting:
 * charge yang sudah lunas/ditinjau tidak diproses ulang; lingkungan & nominal wajib cocok persis;
 * periode yang sudah dibayar di kasir masuk tinjauan (pengembalian dana) walau charge sudah kedaluwarsa.
 * Charge kedaluwarsa/gagal TETAP diposting bila tidak ada konflik: uang sudah diterima provider.
 */
export function decideSettlement(input: SettlementInput): SettlementDecision {
  if (input.charge.status === "paid") return { action: "ignore", result: "already_paid" };
  if (input.charge.status === "review") return { action: "ignore", result: "review" };
  if (!input.environmentMatches) return { action: "review", reason: "environment_mismatch" };
  if (input.notifiedAmount === null || input.notifiedAmount !== input.charge.amount) return { action: "review", reason: "amount_mismatch" };
  if (input.periodPaidElsewhere) return { action: "review", reason: "period_paid" };
  return { action: "post" };
}

/** Status charge setelah notifikasi non-lunas (kedaluwarsa/gagal); null = tidak ada perubahan. */
export function nextStatusAfterNotice(current: ChargeStatus, notice: "expired" | "failed"): ChargeStatus | null {
  // Hanya charge yang masih menunggu bayar yang berubah; lunas/tinjauan/akhir tidak diturunkan
  if (current !== "pending") return null;
  return notice;
}

export function isChargeOpen(charge: { status: ChargeStatus; expiresAt: Date | string }, now: Date = new Date()): boolean {
  return charge.status === "pending" && new Date(charge.expiresAt).getTime() > now.getTime();
}

/** Charge menunggu bayar yang sudah lewat masa berlakunya (untuk job kedaluwarsa). */
export function isChargeStale(charge: { status: ChargeStatus; expiresAt: Date | string }, now: Date = new Date()): boolean {
  return charge.status === "pending" && new Date(charge.expiresAt).getTime() <= now.getTime();
}

/** Perlu cek status ke provider? Charge menunggu bayar yang sudah cukup lama dan belum dicek baru-baru ini. */
export function needsStatusPoll(
  charge: { status: ChargeStatus; createdAt: Date | string; lastPolledAt: Date | string | null },
  pollAfterMinutes: number,
  now: Date = new Date(),
): boolean {
  if (charge.status !== "pending") return false;
  const age = now.getTime() - new Date(charge.createdAt).getTime();
  if (age < pollAfterMinutes * 60_000) return false;
  if (!charge.lastPolledAt) return true;
  return now.getTime() - new Date(charge.lastPolledAt).getTime() >= pollAfterMinutes * 60_000;
}

// ---------------------------------------------------------------------------
// Rekonsiliasi harian: charge vs pembayaran vs kas
// ---------------------------------------------------------------------------

export const RECONCILIATION_ISSUES = [
  "paid_without_payment", // charge lunas tetapi tidak punya pembayaran
  "payment_amount_mismatch", // nominal pembayaran != nominal dasar charge
  "payment_voided", // pembayaran dari charge sudah dibatalkan
  "payment_without_cash", // pembayaran tanpa baris kas masuk
  "cash_amount_mismatch", // baris kas masuk != nominal pembayaran
  "payment_without_charge", // pembayaran source gateway tanpa charge
  "stuck_pending", // masih menunggu padahal lewat masa berlaku (job kedaluwarsa tidak jalan?)
  "needs_review", // charge menunggu tinjauan staf
] as const;
export type ReconciliationIssue = (typeof RECONCILIATION_ISSUES)[number];

export const RECONCILIATION_ISSUE_LABELS: Record<ReconciliationIssue, string> = {
  paid_without_payment: "Charge lunas tetapi tidak ada pembayaran",
  payment_amount_mismatch: "Nominal pembayaran berbeda dengan tagihan dasar",
  payment_voided: "Pembayaran dari charge ini sudah dibatalkan",
  payment_without_cash: "Pembayaran tidak punya baris kas masuk",
  cash_amount_mismatch: "Nominal kas masuk berbeda dengan pembayaran",
  payment_without_charge: "Pembayaran gateway tanpa charge",
  stuck_pending: "Masih menunggu bayar padahal sudah lewat masa berlaku",
  needs_review: "Menunggu tinjauan staf",
};

export interface ReconciliationRow {
  chargeId: string | null;
  externalId: string | null;
  chargeStatus: ChargeStatus | null;
  expiresAt: Date | null;
  baseAmount: number | null;
  paymentId: string | null;
  paymentCode: string | null;
  paymentAmount: number | null;
  paymentVoided: boolean;
  /** Jumlah baris kas masuk (refType payment) untuk pembayaran ini dan totalnya. */
  cashInCount: number;
  cashInTotal: number;
}

export interface ReconciliationFinding {
  issue: ReconciliationIssue;
  chargeId: string | null;
  externalId: string | null;
  paymentId: string | null;
  paymentCode: string | null;
  detail: string;
}

export function reconcileGatewayRows(rows: readonly ReconciliationRow[], now: Date = new Date()): ReconciliationFinding[] {
  const out: ReconciliationFinding[] = [];
  const add = (r: ReconciliationRow, issue: ReconciliationIssue, detail: string) =>
    out.push({ issue, chargeId: r.chargeId, externalId: r.externalId, paymentId: r.paymentId, paymentCode: r.paymentCode, detail });
  for (const r of rows) {
    if (r.chargeId === null) {
      add(r, "payment_without_charge", "Pembayaran bersumber gateway tidak punya charge");
      continue;
    }
    if (r.chargeStatus === "review") add(r, "needs_review", "Charge menunggu tinjauan staf");
    if (r.chargeStatus === "pending" && r.expiresAt && r.expiresAt.getTime() < now.getTime() - 15 * 60_000) {
      add(r, "stuck_pending", "Lewat masa berlaku lebih dari 15 menit tetapi masih menunggu");
    }
    if (r.chargeStatus !== "paid") continue;
    if (r.paymentId === null) {
      add(r, "paid_without_payment", "Charge berstatus lunas tanpa pembayaran");
      continue;
    }
    if (r.paymentVoided) add(r, "payment_voided", "Pembayaran dibatalkan setelah lunas; periksa pengembalian dana ke pelanggan");
    if (r.baseAmount !== null && r.paymentAmount !== null && r.paymentAmount !== r.baseAmount) {
      add(r, "payment_amount_mismatch", `Pembayaran ${r.paymentAmount} vs tagihan dasar ${r.baseAmount}`);
    }
    if (!r.paymentVoided) {
      if (r.cashInCount === 0) add(r, "payment_without_cash", "Tidak ada baris kas masuk");
      else if (r.paymentAmount !== null && r.cashInTotal !== r.paymentAmount) {
        add(r, "cash_amount_mismatch", `Kas masuk ${r.cashInTotal} vs pembayaran ${r.paymentAmount}`);
      }
    }
  }
  return out;
}

/** Ringkasan hitungan temuan per jenis. */
export function summarizeFindings(findings: readonly ReconciliationFinding[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.issue] = (counts[f.issue] ?? 0) + 1;
  return counts;
}

// ---------------------------------------------------------------------------
// Nama antrean worker
// ---------------------------------------------------------------------------

/** Antrean BullMQ job gateway (kedaluwarsa, polling, rekonsiliasi). */
export const GATEWAY_JOBS_QUEUE = "payment-gateway-jobs";
export const GATEWAY_JOB_NAMES = ["expire", "poll", "reconcile"] as const;
export type GatewayJobName = (typeof GATEWAY_JOB_NAMES)[number];

export interface GatewayJobData {
  job: GatewayJobName;
  trigger: "schedule" | "manual";
  requestedBy: string | null;
  requestedAt?: string;
  /** Hanya untuk job "reconcile": tanggal bisnis yang direkonsiliasi (bawaan hari ini). */
  businessDate?: string;
}

/** Referensi unik per charge yang dikirim ke provider sebagai order_id / external_id / reference_id. */
export function gatewayReference(randomHex: string): string {
  if (!/^[0-9a-f]{16,40}$/.test(randomHex)) throw new Error("Bagian acak referensi tidak valid");
  return `OMVI-${randomHex.toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// Kunci API
// ---------------------------------------------------------------------------

/**
 * Periksa bentuk kunci API supaya kunci produksi tidak tersimpan di lingkungan sandbox (dan sebaliknya).
 * Midtrans: "SB-Mid-server-..." (sandbox) / "Mid-server-..." (produksi). Xendit: "xnd_development_..." / "xnd_production_...".
 * Mengembalikan pesan galat, atau null bila bentuknya wajar. Simulator tidak memakai kunci API.
 */
export function gatewayKeyIssue(provider: ActiveGatewayProvider, environment: GatewayEnvironment, key: string): string | null {
  if (key.length < 16 || key.length > 300 || /\s/.test(key)) return "Kunci API tidak valid (terlalu pendek atau mengandung spasi)";
  if (provider === "midtrans") {
    const sandbox = key.startsWith("SB-Mid-server-");
    const production = key.startsWith("Mid-server-");
    if (!sandbox && !production) return "Bukan Server Key Midtrans (diawali SB-Mid-server- atau Mid-server-)";
    if (environment === "sandbox" && !sandbox) return "Ini kunci produksi, tetapi lingkungan yang dipilih Sandbox";
    if (environment === "production" && !production) return "Ini kunci sandbox, tetapi lingkungan yang dipilih Produksi";
  }
  if (provider === "xendit") {
    const dev = key.startsWith("xnd_development_");
    const prod = key.startsWith("xnd_production_");
    if (!dev && !prod) return "Bukan Secret Key Xendit (diawali xnd_development_ atau xnd_production_)";
    if (environment === "sandbox" && !dev) return "Ini kunci produksi, tetapi lingkungan yang dipilih Sandbox";
    if (environment === "production" && !prod) return "Ini kunci development, tetapi lingkungan yang dipilih Produksi";
  }
  return null;
}
