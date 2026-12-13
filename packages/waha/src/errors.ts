/**
 * Jenis kegagalan saat memanggil WAHA:
 * - unreachable: koneksi tidak pernah terbentuk (WAHA mati/salah alamat) -> pasti belum terkirim.
 * - timeout / interrupted: permintaan mungkin sudah diterima WAHA -> status kirim TIDAK PASTI.
 * - http: WAHA menjawab dengan status error.
 * - invalid_response: jawaban WAHA tidak bisa dibaca.
 */
export type WahaErrorKind = "unreachable" | "timeout" | "interrupted" | "http" | "invalid_response";

/** Status HTTP 4xx yang bersifat sementara (mis. sesi sedang memulai, rate limit). */
const TRANSIENT_HTTP = new Set([408, 409, 422, 423, 425, 429]);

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

  /** Aman dicoba lagi: permintaan pasti belum diproses, atau WAHA sedang bermasalah sementara. */
  get retryable(): boolean {
    if (this.kind === "unreachable") return true;
    if (this.kind === "http" && this.status !== undefined) return this.status >= 500 || TRANSIENT_HTTP.has(this.status);
    return false;
  }

  /** Tidak pasti: WAHA mungkin sudah memproses permintaan (pesan bisa saja sudah terkirim). */
  get uncertain(): boolean {
    return this.kind === "timeout" || this.kind === "interrupted";
  }
}

export function isWahaError(e: unknown): e is WahaError {
  return e instanceof WahaError;
}
