/**
 * Galat menu Impor Data: satu bentuk jawaban `{ error, code }` dengan status dari katalog di @omvi/core, dan
 * pemformat pesan galat database yang TIDAK PERNAH memuat pesan mentah Drizzle/pg (pesan itu bisa memuat SQL,
 * nilai parameter, dan data pelanggan dari baris spreadsheet). Hanya kode PostgreSQL yang diterjemahkan.
 */
import { SHEET_IMPORT_ERRORS, sheetImportMessage, type SheetImportErrorCode } from "@omvi/core";
import { ImportInputError } from "@omvi/sheet-import";
import type { Context } from "hono";
import { pgError } from "../../lib/errors";

/** Galat terencana dari lapisan layanan; route mengubahnya menjadi jawaban JSON lewat importError. */
export class ImportApiError extends Error {
  constructor(
    readonly code: SheetImportErrorCode,
    readonly vars: Record<string, string | number> = {},
    /** Isi tambahan jawaban (mis. daftar tab yang kurang); tidak memuat data pelanggan. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(sheetImportMessage(code, vars));
    this.name = "ImportApiError";
  }
}

/** Jawaban galat seragam: `{ error, code, ...extra }` dengan status dari katalog. */
export function importError(c: Context, code: SheetImportErrorCode, vars: Record<string, string | number> = {}, extra: Record<string, unknown> = {}): Response {
  return c.json({ error: sheetImportMessage(code, vars), code, ...extra }, SHEET_IMPORT_ERRORS[code].status);
}

/** Terjemahan kode galat PostgreSQL yang wajar muncul saat impor. Tanpa pesan, detail, atau nama kolom. */
const PG_MESSAGES: Record<string, string> = {
  "23505": "ada data yang melanggar aturan keunikan (data sudah ada)",
  "23503": "ada data yang merujuk ke catatan yang tidak ditemukan",
  "23502": "ada kolom wajib yang kosong",
  "23514": "ada nilai yang melanggar aturan database",
  "22001": "ada teks yang terlalu panjang",
  "22003": "ada angka di luar batas",
  "22P02": "ada nilai dengan format yang tidak dikenali database",
  "40001": "database sedang sibuk (konflik transaksi)",
  "40P01": "database sedang sibuk (saling tunggu)",
  "55P03": "data sedang dipakai proses lain (batas tunggu kunci habis)",
  "57014": "proses melebihi batas waktu database",
  "25006": "transaksi hanya boleh membaca",
};

/**
 * Pesan galat tulis untuk ditampilkan: tidak pernah memuat `message` galat asli. Dipakai sebagai `formatError`
 * pada executeStep. Galat asli dicatat ke log server oleh pemanggil (route), bukan di sini.
 */
export function formatImportError(e: unknown): string {
  const pg = pgError(e);
  if (pg?.code) return PG_MESSAGES[pg.code] ?? `kesalahan database (kode ${pg.code})`;
  // Bentuk berkas yang tidak dikenali (mis. kolom bergeser di salah satu bagian perbandingan): kalimat khusus web tanpa petunjuk CLI
  if (e instanceof ImportInputError && (e.kind === "structure" || e.kind === "tab")) return e.webMessage;
  return "terjadi kesalahan yang tidak terduga di server";
}

/** Isian yang salah di badan permintaan yang baru terlihat saat dipakai (mis. periode perbandingan); dijawab 400 bentuk validasi. */
export class ImportValidationError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = "ImportValidationError";
  }
}
