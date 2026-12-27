/**
 * Menjalankan pembaca .xlsx di proses anak (lihat parse-child.ts). Satu pembacaan sekaligus (semaphore 1),
 * heap anak dibatasi, dan anak dihentikan paksa (SIGKILL) bila melewati batas waktu. Lingkungan anak minimal:
 * tanpa DATABASE_URL, kunci enkripsi, atau rahasia lain dari lingkungan API.
 *
 * Lokasi anak: dari bundel produksi (`dist/index.mjs`) anak ada di `dist/sheet-parse-child.mjs`; saat pengembangan
 * dan tes (sumber .ts) anak adalah parse-child.ts yang dijalankan lewat tsx.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SHEET_IMPORT_LIMITS, type SheetImportErrorCode } from "@omvi/core";
import type { Workbook } from "@omvi/sheet-import";

export interface ParsedFile {
  workbook: Workbook;
  cells: number;
  sheetNames: string[];
}

/** Kegagalan membaca berkas: `code` dipetakan ke pesan dan status oleh katalog galat. */
export class ParseFailure extends Error {
  constructor(
    readonly code: SheetImportErrorCode,
    readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "ParseFailure";
  }
}

type ChildReply = { ok: true; workbook: Workbook; cells: number; sheetNames: string[] } | { ok: false; code: SheetImportErrorCode; detail: string };

const isSource = import.meta.url.endsWith(".ts");
const childUrl = new URL(isSource ? "./parse-child.ts" : "./sheet-parse-child.mjs", import.meta.url);
/** Folder paket API: tempat tsx dicari saat anak dijalankan dari sumber. */
const apiDir = fileURLToPath(new URL(isSource ? "../../../" : "../", import.meta.url));

/** Ganti pembaca (tes yang tidak butuh proses anak sungguhan); undefined = proses anak. */
let override: ((name: string, bytes: Uint8Array) => Promise<ParsedFile>) | undefined;
export function setParseOverride(fn: typeof override): void {
  override = fn;
}

/** Ganti berkas anak dan batas waktunya (tes isolasi: anak yang menggantung atau menghabiskan memori). */
let childOverride: { file: string; timeoutMs: number } | undefined;
export function setChildOverride(next: typeof childOverride): void {
  childOverride = next;
}

/**
 * Lingkungan proses anak: hanya yang dibutuhkan untuk berjalan. Rahasia API (database, kunci enkripsi, rahasia sesi)
 * tidak diteruskan, sehingga berkas jahat yang entah bagaimana menjalankan kode di anak tidak menemukannya.
 */
export function childEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { NODE_ENV: source.NODE_ENV ?? "production" };
  if (source.SystemRoot) out.SystemRoot = source.SystemRoot;
  return out;
}

let queue: Promise<unknown> = Promise.resolve();

/** Baca satu berkas di proses anak. Antrean: satu pembacaan pada satu waktu. */
export function parseInChild(name: string, bytes: Uint8Array): Promise<ParsedFile> {
  const run = queue.then(
    () => (override ? override(name, bytes) : spawnAndParse(name, bytes)),
    () => (override ? override(name, bytes) : spawnAndParse(name, bytes)),
  );
  queue = run.catch(() => undefined);
  return run;
}

function spawnAndParse(name: string, bytes: Uint8Array): Promise<ParsedFile> {
  return new Promise<ParsedFile>((resolve, reject) => {
    const execArgv = [`--max-old-space-size=${SHEET_IMPORT_LIMITS.parseHeapMb}`, ...(isSource ? ["--import", "tsx"] : [])];
    const child = fork(childOverride?.file ?? fileURLToPath(childUrl), [], {
      cwd: apiDir,
      env: childEnv(),
      execArgv,
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });

    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(new ParseFailure("parse_aborted", "batas waktu membaca berkas terlampaui")));
    }, childOverride?.timeoutMs ?? SHEET_IMPORT_LIMITS.parseTimeoutMs);

    child.once("message", (raw) => {
      const msg = raw as ChildReply;
      finish(() => {
        if (msg.ok) resolve({ workbook: msg.workbook, cells: msg.cells, sheetNames: msg.sheetNames });
        else reject(new ParseFailure(msg.code, msg.detail));
      });
    });
    child.once("error", () => finish(() => reject(new ParseFailure("parse_aborted", "proses pembaca tidak bisa dijalankan"))));
    // Pesan IPC bisa tiba sedikit setelah 'exit': beri jeda singkat sebelum menyatakan anak berhenti tanpa hasil
    child.once("exit", (code, signal) => {
      setTimeout(
        () => finish(() => reject(new ParseFailure("parse_aborted", `proses pembaca berhenti tanpa hasil (kode ${code ?? "-"}, sinyal ${signal ?? "-"})`))),
        250,
      ).unref();
    });
    child.send({ name, bytes }, (err) => {
      if (err) finish(() => reject(new ParseFailure("parse_aborted", "gagal mengirim berkas ke proses pembaca")));
    });
  });
}
