/**
 * Error driver ZTE. Semua pesan berbahasa Indonesia dan TIDAK PERNAH memuat nilai rahasia
 * (password PPPoE, password login OLT): nilai parameter tidak ikut ditulis di pesan.
 */

export interface ParamIssue {
  /** Nama parameter template (snake_case), mis. "pppoe_vlan", atau "template". */
  param: string;
  message: string;
}

/** Input tidak valid (parameter template, port PON, nomor ONU, template rusak). */
export class ZteValidationError extends Error {
  override name = "ZteValidationError";
  readonly issues: readonly ParamIssue[];

  constructor(issues: ParamIssue[]) {
    super(issues.map((i) => `${i.param}: ${i.message}`).join("; "));
    this.issues = issues;
  }
}

export type ZteCliErrorCode =
  /** Gagal membuka koneksi TCP/SSH. */
  | "CONNECT_FAILED"
  /** Username/password ditolak OLT. */
  | "LOGIN_FAILED"
  /** OLT tidak membalas prompt dalam batas waktu. */
  | "TIMEOUT"
  /** Koneksi diputus OLT di tengah sesi. */
  | "CONNECTION_CLOSED"
  /** OLT membalas pesan error (%Error, %Code, Invalid input). */
  | "COMMAND_FAILED"
  /** Perintah ditolak sebelum dikirim (multi-baris, karakter kontrol, "?"). */
  | "INVALID_COMMAND"
  /** Halaman --More-- terlalu banyak (output tidak wajar). */
  | "PAGING_LIMIT";

export interface ZteCliErrorDetails {
  /** Perintah yang gagal, sudah disamarkan. */
  command?: string;
  /** Baris error dari OLT, mis. "%Error 20200: Invalid input detected at '^' marker." */
  cliLine?: string;
  /** Output perintah yang gagal, sudah disamarkan. */
  output?: string;
  cause?: unknown;
}

export class ZteCliError extends Error {
  override name = "ZteCliError";
  readonly code: ZteCliErrorCode;
  readonly command: string | undefined;
  readonly cliLine: string | undefined;
  readonly output: string | undefined;

  constructor(code: ZteCliErrorCode, message: string, details: ZteCliErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.code = code;
    this.command = details.command;
    this.cliLine = details.cliLine;
    this.output = details.output;
  }
}
