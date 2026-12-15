/**
 * Kontrak adapter payment gateway. Satu antarmuka untuk simulator, Midtrans dan Xendit supaya
 * layanan API tidak peduli provider mana yang dipakai.
 *
 * Aturan keras semua adapter:
 * - URL provider ditulis tetap di kode (sandbox/produksi); server TIDAK PERNAH memanggil URL dari input pengguna.
 * - Kunci API hanya dipakai untuk header otorisasi; tidak pernah masuk pesan error, log atau respons.
 * - Semua panggilan HTTP lewat `fetch` yang bisa disuntikkan (tes memakai fetch palsu, tidak ada jaringan nyata).
 */
import type { GatewayChannel, GatewayEnvironment, ActiveGatewayProvider } from "@omvi/core";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface GatewayCredentials {
  environment: GatewayEnvironment;
  /** Server Key (Midtrans) / Secret Key (Xendit); simulator tidak memakainya. */
  apiKey: string | null;
  /** Callback token Xendit / rahasia HMAC simulator. */
  webhookSecret: string | null;
}

export interface CreateChargeInput {
  /** Referensi unik kita (order_id / external_id / reference_id). */
  externalId: string;
  /** Total yang dibayar pelanggan (Rp, bulat). */
  amount: number;
  channel: GatewayChannel;
  /** Kode bank huruf besar (BCA, BNI, ...) untuk channel "va". */
  bankCode?: string | null;
  expiresAt: Date;
  /** Nama pada VA / deskripsi (tanpa data pribadi pelanggan). */
  label: string;
  now?: Date;
}

export interface CreatedCharge {
  providerRef: string | null;
  qrString?: string | null;
  vaNumber?: string | null;
  bankCode?: string | null;
  billerCode?: string | null;
  payUrl?: string | null;
  /** Kedaluwarsa menurut provider (bila dikembalikan); kalau tidak, pakai yang kita kirim. */
  expiresAt?: Date | null;
}

/** Status ternormalisasi dari provider. "ignored" = jenis event yang tidak dipakai. */
export type NormalizedStatus = "paid" | "pending" | "expired" | "failed" | "ignored";

export interface NormalizedNotification {
  /** ID unik event untuk dedupe (unik per provider). */
  eventId: string;
  /** Referensi kita (externalId charge). */
  externalId: string;
  status: NormalizedStatus;
  /** Nominal yang dilaporkan provider (Rp bulat); null bila tidak ada. */
  amount: number | null;
  paidAt: Date | null;
  providerRef: string | null;
  /** Status asli provider (untuk ringkasan audit). */
  rawStatus: string;
}

export type VerifyResult =
  | { ok: true; notification: NormalizedNotification; environment: GatewayEnvironment }
  | { ok: false; reason: "no_credentials" | "bad_signature" | "bad_payload"; message: string };

export interface StatusResult {
  status: NormalizedStatus;
  amount: number | null;
  paidAt: Date | null;
  providerRef: string | null;
  rawStatus: string;
}

export type HeaderGetter = (name: string) => string | undefined;

export interface GatewayAdapter {
  readonly provider: ActiveGatewayProvider;
  createCharge(creds: GatewayCredentials, input: CreateChargeInput): Promise<CreatedCharge>;
  /** Cek status ke provider. Tidak ada = provider tidak mendukung polling. */
  getStatus?(creds: GatewayCredentials, charge: { externalId: string; providerRef: string | null; channel: GatewayChannel }): Promise<StatusResult>;
  /**
   * Verifikasi tanda tangan webhook terhadap SEMUA kredensial yang tersimpan (satu per lingkungan);
   * mengembalikan lingkungan yang cocok. Perbandingan wajib konstan-waktu.
   */
  verifyWebhook(rawBody: Uint8Array, header: HeaderGetter, candidates: readonly GatewayCredentials[]): VerifyResult;
}

/** Kegagalan memanggil provider. Pesan sudah aman (tanpa kunci). */
export class GatewayError extends Error {
  constructor(
    message: string,
    /** Status HTTP provider (0 = tidak sampai ke provider). */
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = "GatewayError";
  }
}
