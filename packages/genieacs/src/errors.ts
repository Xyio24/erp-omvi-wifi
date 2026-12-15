/**
 * Jenis kegagalan saat memanggil NBI GenieACS:
 * - unreachable: koneksi tidak pernah terbentuk (GenieACS mati/salah alamat) -> permintaan pasti belum diproses.
 * - timeout / interrupted: permintaan mungkin sudah diterima NBI -> hasil TIDAK PASTI.
 * - http: NBI menjawab dengan status error (401/403 = kredensial ditolak).
 * - invalid_response: jawaban NBI tidak bisa dibaca.
 * - blocked: jenis tugas/parameter yang diblokir klien (factoryReset, download, parameter di luar daftar putih).
 * - read_only: klien dibuat hanya-baca; tugas tulis ditolak SEBELUM ada permintaan jaringan.
 * - unsupported: ONT tidak menyediakan parameter yang dibutuhkan (mis. tidak ada SSID untuk band itu).
 */
export type GenieAcsErrorKind = "unreachable" | "timeout" | "interrupted" | "http" | "invalid_response" | "blocked" | "read_only" | "unsupported";

export class GenieAcsError extends Error {
  override readonly name = "GenieAcsError";

  constructor(
    readonly kind: GenieAcsErrorKind,
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }

  /** Aman dicoba lagi: permintaan pasti belum diproses. */
  get retryable(): boolean {
    return this.kind === "unreachable" || (this.kind === "http" && this.status === 503);
  }

  /** Tugas mungkin sudah diterima NBI walau kita tidak mendapat jawabannya. */
  get uncertain(): boolean {
    return this.kind === "timeout" || this.kind === "interrupted";
  }
}

export function isGenieAcsError(e: unknown): e is GenieAcsError {
  return e instanceof GenieAcsError;
}
