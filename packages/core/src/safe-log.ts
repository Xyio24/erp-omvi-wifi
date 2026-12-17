/**
 * Ringkasan error yang aman dicatat ke log (stdout container). Murni, tanpa Node API.
 *
 * Error dari drizzle (DrizzleQueryError) membawa NILAI parameter query di `message` ("...\nparams: a,b,c")
 * dan di properti `params`; error pg membawa `detail` ("Key (email)=(x) already exists"). Mencatat objek error
 * utuh berarti data pelanggan (telepon, NIK) dan rahasia (hash, nilai terenkripsi, kode voucher) masuk ke log.
 * Fungsi ini hanya meneruskan jenis, pesan tanpa parameter, kode SQLSTATE, nama constraint/tabel/kolom, dan stack
 * (baris "at ..." saja, tanpa pesan).
 */

const MAX_MESSAGE = 400;
const MAX_STACK_LINES = 8;
const MAX_CAUSE_DEPTH = 3;

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  constraint?: unknown;
  table?: unknown;
  column?: unknown;
  stack?: unknown;
  cause?: unknown;
}

const asString = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Buang bagian parameter ("params: ...") dan potong pesan. */
export function stripQueryParams(message: string): string {
  const cut = message.split(/\r?\n\s*params:/i)[0] ?? "";
  const oneLine = cut.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_MESSAGE ? `${oneLine.slice(0, MAX_MESSAGE)}…` : oneLine;
}

export interface SafeErrorSummary {
  name: string;
  message: string;
  code?: string;
  constraint?: string;
  table?: string;
  column?: string;
  stack?: string[];
  cause?: SafeErrorSummary;
}

export function safeErrorSummary(err: unknown, depth = 0): SafeErrorSummary {
  if (err === null || typeof err !== "object") {
    // Bukan objek error (string/angka yang di-throw): jangan mencatat isinya mentah-mentah
    return { name: "NonError", message: stripQueryParams(String(err)) };
  }
  const e = err as ErrorLike;
  const out: SafeErrorSummary = {
    name: asString(e.name) ?? "Error",
    message: stripQueryParams(asString(e.message) ?? ""),
  };
  const code = asString(e.code);
  if (code) out.code = code;
  const constraint = asString(e.constraint);
  if (constraint) out.constraint = constraint;
  const table = asString(e.table);
  if (table) out.table = table;
  const column = asString(e.column);
  if (column) out.column = column;
  const frames = (asString(e.stack) ?? "")
    .split("\n")
    .filter((l) => /^\s+at\s/.test(l))
    .slice(0, MAX_STACK_LINES)
    .map((l) => l.trim());
  if (frames.length) out.stack = frames;
  if (e.cause && depth < MAX_CAUSE_DEPTH) out.cause = safeErrorSummary(e.cause, depth + 1);
  return out;
}

/** Satu baris teks untuk console.error: `label: {json}`. */
export function formatErrorForLog(label: string, err: unknown): string {
  return `${label} ${JSON.stringify(safeErrorSummary(err))}`;
}
