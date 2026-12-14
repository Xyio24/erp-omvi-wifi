/**
 * Error bertipe untuk driver RouterOS.
 *
 * Pesan berbahasa Indonesia karena bisa diteruskan ke UI (mis. kolom detail riwayat isolir).
 * Pesan TIDAK PERNAH memuat password maupun isi atribut perintah, hanya path perintahnya.
 */

export type RouterOsErrorCode =
  | "invalid_argument"
  | "connection_failed"
  | "tls_failed"
  | "auth_failed"
  | "timeout"
  | "trap"
  | "disconnected"
  | "fatal"
  | "protocol"
  | "write_refused"
  | "rate_limited";

export class RouterOsError extends Error {
  readonly code: RouterOsErrorCode;

  constructor(code: RouterOsErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

/** Argumen tidak valid (nama perintah/atribut, karakter kontrol). Tidak ada yang dikirim ke router. */
export class RouterOsArgumentError extends RouterOsError {
  constructor(message: string) {
    super("invalid_argument", message);
  }
}

/** Koneksi TCP gagal dibuka (host tidak terjangkau, port ditolak, DNS gagal). */
export class RouterOsConnectionError extends RouterOsError {
  constructor(message: string, options?: ErrorOptions) {
    super("connection_failed", message, options);
  }
}

/** Handshake TLS gagal: sertifikat router tidak terpercaya atau sidik jarinya tidak cocok. */
export class RouterOsTlsError extends RouterOsError {
  constructor(message: string, options?: ErrorOptions) {
    super("tls_failed", message, options);
  }
}

export type AuthFailureReason = "invalid_credentials" | "legacy_login";

/** Login ditolak router, atau router hanya mengenal metode login lama (RouterOS < 6.43). */
export class RouterOsAuthError extends RouterOsError {
  readonly reason: AuthFailureReason;

  constructor(message: string, reason: AuthFailureReason, options?: ErrorOptions) {
    super("auth_failed", message, options);
    this.reason = reason;
  }
}

/** Router membalas !trap: perintah ditolak (mis. nama sudah dipakai, item tidak ada). */
export class RouterOsTrapError extends RouterOsError {
  /** Path perintah yang ditolak, mis. "/ppp/secret/add". */
  readonly command: string;
  /** Isi =message= dari router (bahasa Inggris, apa adanya). */
  readonly trapMessage: string;
  /** =category= dari router bila ada (0-7, lihat dokumentasi RouterOS API). */
  readonly category: number | undefined;

  constructor(command: string, trapMessage: string, category?: number) {
    super("trap", `Router menolak perintah ${command}: ${trapMessage}`);
    this.command = command;
    this.trapMessage = trapMessage;
    this.category = category;
  }
}

export type TimeoutPhase = "connect" | "command";

/** Router tidak membalas dalam batas waktu. */
export class RouterOsTimeoutError extends RouterOsError {
  readonly phase: TimeoutPhase;
  readonly timeoutMs: number;

  constructor(phase: TimeoutPhase, message: string, timeoutMs: number) {
    super("timeout", message);
    this.phase = phase;
    this.timeoutMs = timeoutMs;
  }
}

/** Koneksi terputus atau sudah ditutup; perintah yang masih menunggu ikut dibatalkan. */
export class RouterOsDisconnectedError extends RouterOsError {
  constructor(message: string, options?: ErrorOptions, code: "disconnected" | "fatal" = "disconnected") {
    super(code, message, options);
  }
}

/** Router mengirim !fatal (mis. reboot, sesi dihentikan) lalu menutup koneksi. */
export class RouterOsFatalError extends RouterOsDisconnectedError {
  /** Alasan dari router, apa adanya. */
  readonly routerMessage: string;

  constructor(routerMessage: string) {
    super(`Router memutus koneksi: ${routerMessage || "tanpa alasan"}`, undefined, "fatal");
    this.routerMessage = routerMessage;
  }
}

/** Data dari router tidak sesuai protokol RouterOS API. */
export class RouterOsProtocolError extends RouterOsError {
  constructor(message: string, options?: ErrorOptions) {
    super("protocol", message, options);
  }
}

/** Ubah error apa pun menjadi pesan singkat yang aman ditampilkan. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Lapisan pengaman menolak perintah tulis: path/atribut di luar daftar putih ERP, atau batas laju
 * tulis per router terlampaui. Tidak ada yang dikirim ke router.
 */
export class RouterOsSafetyError extends RouterOsError {
  constructor(code: "write_refused" | "rate_limited", message: string) {
    super(code, message);
  }
}
