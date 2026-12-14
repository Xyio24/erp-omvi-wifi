/**
 * Jenis kegagalan saat memanggil WAHA:
 * - unreachable: koneksi tidak pernah terbentuk (WAHA mati/salah alamat) -> pasti belum terkirim.
 * - timeout / interrupted: permintaan mungkin sudah diterima WAHA -> status kirim TIDAK PASTI.
 * - http: WAHA menjawab dengan status error (lihat retryable / uncertain).
 * - invalid_response: jawaban WAHA tidak bisa dibaca.
 */
export type WahaErrorKind = "unreachable" | "timeout" | "interrupted" | "http" | "invalid_response";

/**
 * Status HTTP yang berarti permintaan ditolak SEBELUM diproses, jadi aman dicoba lagi:
 * 4xx sementara (mis. sesi sedang memulai, rate limit) dan 503 (WAHA belum siap / sibuk).
 */
const TRANSIENT_HTTP = new Set([408, 409, 422, 423, 425, 429, 503]);

export class WahaError extends Error {
  override readonly name = "WahaError";

  constructor(
    readonly kind: WahaErrorKind,
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }

  /** Aman dicoba lagi: permintaan pasti belum diproses (WAHA mati, ditolak sementara sebelum diproses). */
  get retryable(): boolean {
    if (this.kind === "unreachable") return true;
    if (this.kind === "http" && this.status !== undefined) return TRANSIENT_HTTP.has(this.status);
    return false;
  }

  /**
   * Tidak pasti: WAHA mungkin sudah memproses permintaan (pesan bisa saja sudah terkirim).
   * Termasuk HTTP 5xx selain 503: engine WAHA bisa melempar error (500) SETELAH pesan diserahkan
   * ke WhatsApp, dan 502/504 dari proxy bisa terjadi setelah WAHA menerima permintaan.
   */
  get uncertain(): boolean {
    if (this.kind === "timeout" || this.kind === "interrupted") return true;
    return this.kind === "http" && this.status !== undefined && this.status >= 500 && !TRANSIENT_HTTP.has(this.status);
  }
}

export function isWahaError(e: unknown): e is WahaError {
  return e instanceof WahaError;
}
