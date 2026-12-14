/**
 * Log terstruktur (satu objek JSON per baris) untuk poller. Kredensial perangkat (SNMP community,
 * password API router) didaftarkan ke SecretRedactor dan disamarkan dari SEMUA pesan & field log,
 * termasuk pesan error dari library, sebelum ditulis.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Logger turunan dengan field tetap, mis. { device: "OLT-1" }. */
  child(fields: LogFields): Logger;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MASK = "***";

/** Kumpulan nilai rahasia yang harus disamarkan dari teks apa pun yang keluar dari poller. */
export class SecretRedactor {
  readonly #secrets = new Set<string>();

  /** Daftarkan rahasia (nilai sangat pendek diabaikan supaya log tidak rusak). */
  add(secret: string | null | undefined): void {
    if (typeof secret === "string" && secret.length >= 3) this.#secrets.add(secret);
  }

  redact(text: string): string {
    let out = text;
    // Yang terpanjang dulu supaya rahasia yang memuat rahasia lain tersamar utuh
    for (const s of [...this.#secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join(MASK);
    return out;
  }
}

/** Pesan error yang aman ditampilkan (tanpa stack, rahasia disamarkan). */
export function errorText(error: unknown, redactor?: SecretRedactor): string {
  const raw = error instanceof Error ? error.message || error.name : String(error);
  return redactor ? redactor.redact(raw) : raw;
}

function normalize(value: unknown, redactor: SecretRedactor | undefined, depth = 0): unknown {
  if (value instanceof Error) return { name: value.name, message: errorText(value, redactor) };
  if (typeof value === "string") return redactor ? redactor.redact(value) : value;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return depth > 4 ? "[...]" : value.map((v) => normalize(v, redactor, depth + 1));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    if (depth > 4) return "[...]";
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, redactor, depth + 1)]));
  }
  return value;
}

export interface LoggerOptions {
  level?: LogLevel;
  redactor?: SecretRedactor;
  /** Default: stdout (debug/info) & stderr (warn/error). Tes mengganti ini untuk menangkap log. */
  write?: (line: string, level: LogLevel) => void;
  base?: LogFields;
  now?: () => Date;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const min = LEVELS[options.level ?? "info"];
  const write =
    options.write ??
    ((line: string, level: LogLevel) => (level === "warn" || level === "error" ? process.stderr : process.stdout).write(`${line}\n`));
  const now = options.now ?? (() => new Date());
  const base = options.base ?? {};

  const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
    if (LEVELS[level] < min) return;
    const entry = normalize({ time: now().toISOString(), level, msg, ...base, ...fields }, options.redactor);
    write(JSON.stringify(entry), level);
  };

  return {
    debug: (msg, fields) => emit("debug", msg, fields),
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
    child: (fields) => createLogger({ ...options, base: { ...base, ...fields } }),
  };
}

/** Logger yang tidak menulis apa pun. */
export const silentLogger: Logger = createLogger({ write: () => {} });
