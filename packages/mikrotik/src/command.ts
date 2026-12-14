/**
 * Perintah RouterOS terstruktur + executor.
 *
 * Kode tingkat atas tidak pernah merangkai word sendiri: semua lewat buildCommandWords yang
 * memvalidasi path, nama atribut, dan nilai. Nilai dari pengguna (username, komentar) selalu
 * menjadi SATU word utuh di belakang "=nama=" atau "?nama=", sehingga tidak bisa menyisipkan
 * atribut/filter tambahan.
 */
import { RouterOsArgumentError } from "./errors";

export type RouterOsRecord = Record<string, string>;

export interface RouterOsCommand {
  /** Path perintah, mis. "/ppp/secret/print". */
  command: string;
  /** Atribut "=nama=nilai". */
  attrs?: Readonly<Record<string, string>>;
  /** Filter kesamaan "?nama=nilai" (semua digabung AND). */
  where?: Readonly<Record<string, string>>;
  /** ".proplist": hanya kolom ini yang diminta dari router. */
  proplist?: readonly string[];
}

export interface RouterOsResult {
  /** Isi setiap balasan !re. */
  records: RouterOsRecord[];
  /** Atribut pada !done (mis. "ret" berisi .id hasil perintah add). */
  done: RouterOsRecord;
}

export interface ExecuteOptions {
  /** Batas waktu khusus perintah ini (ms). 0 = tanpa batas. */
  timeoutMs?: number;
}

/**
 * Antarmuka bersama klien asli (RouterOsClient) dan DryRunExecutor, sehingga kode bisnis
 * bisa berjalan dalam mode dry-run tanpa perubahan.
 */
export interface RouterOsExecutor {
  readonly mode: "live" | "dry_run";
  execute(command: RouterOsCommand, options?: ExecuteOptions): Promise<RouterOsResult>;
}

const PATH_RE = /^(?:\/[a-z0-9][a-z0-9-]*)+$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]*$/;
const PROP_RE = /^\.?[a-z0-9][a-z0-9-]*$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export function assertCommandPath(path: unknown): asserts path is string {
  if (typeof path !== "string" || !PATH_RE.test(path)) {
    throw new RouterOsArgumentError(`Path perintah RouterOS tidak valid: ${JSON.stringify(path)}`);
  }
}

/** Nama atribut/filter: huruf kecil, angka, tanda minus; ".id" juga boleh. */
function assertKey(key: string, kind: string): void {
  if (key !== ".id" && !KEY_RE.test(key)) {
    throw new RouterOsArgumentError(`Nama ${kind} RouterOS tidak valid: ${JSON.stringify(key)}`);
  }
}

/**
 * Nilai boleh berisi teks apa pun KECUALI karakter kontrol: byte NUL/baris baru tidak punya
 * arti sah di RouterOS dan bisa ditafsirkan berbeda oleh router (mis. NUL memotong string).
 */
export function assertValue(key: string, value: unknown): asserts value is string {
  if (typeof value !== "string") {
    throw new RouterOsArgumentError(`Nilai '${key}' harus berupa teks`);
  }
  if (CONTROL_RE.test(value)) {
    throw new RouterOsArgumentError(`Nilai '${key}' tidak boleh mengandung karakter kontrol`);
  }
}

/** Ubah perintah terstruktur menjadi word protokol (tanpa .tag; itu urusan klien). */
export function buildCommandWords(cmd: RouterOsCommand): string[] {
  assertCommandPath(cmd.command);
  const words = [cmd.command];
  for (const [key, value] of Object.entries(cmd.attrs ?? {})) {
    assertKey(key, "atribut");
    assertValue(key, value);
    words.push(`=${key}=${value}`);
  }
  if (cmd.proplist && cmd.proplist.length > 0) {
    for (const prop of cmd.proplist) {
      if (typeof prop !== "string" || !PROP_RE.test(prop)) {
        throw new RouterOsArgumentError(`Nama kolom .proplist tidak valid: ${JSON.stringify(prop)}`);
      }
    }
    words.push(`=.proplist=${cmd.proplist.join(",")}`);
  }
  for (const [key, value] of Object.entries(cmd.where ?? {})) {
    assertKey(key, "filter");
    assertValue(key, value);
    words.push(`?${key}=${value}`);
  }
  return words;
}

/** Atribut yang nilainya disamarkan di rekaman dry-run & pratinjau. */
const SENSITIVE_KEY_RE = /password|passphrase|secret|pre-shared-key|private-key/;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

/** Salinan perintah dengan nilai sensitif (password) diganti "***". */
export function redactCommand(cmd: RouterOsCommand): RouterOsCommand {
  const out: RouterOsCommand = { command: cmd.command };
  if (cmd.attrs) {
    out.attrs = Object.fromEntries(Object.entries(cmd.attrs).map(([k, v]) => [k, isSensitiveKey(k) ? "***" : v]));
  }
  if (cmd.where) out.where = { ...cmd.where };
  if (cmd.proplist) out.proplist = [...cmd.proplist];
  return out;
}

function quote(value: string): string {
  return value === "" || /[\s"\\]/.test(value) ? JSON.stringify(value) : value;
}

/** Satu baris mirip sintaks API untuk log/pratinjau, mis. `/ppp/secret/set =.id=*1 =profile=ISOLIR`. */
export function formatCommand(cmd: RouterOsCommand): string {
  const parts = [cmd.command];
  for (const [k, v] of Object.entries(cmd.attrs ?? {})) parts.push(`=${k}=${quote(isSensitiveKey(k) ? "***" : v)}`);
  if (cmd.proplist && cmd.proplist.length > 0) parts.push(`=.proplist=${cmd.proplist.join(",")}`);
  for (const [k, v] of Object.entries(cmd.where ?? {})) parts.push(`?${k}=${quote(v)}`);
  return parts.join(" ");
}

/**
 * Perintah baca sekali jalan yang aman (tidak mengubah apa pun di router). Daftar putih:
 * print/getall tanpa file/follow/interval, dan monitor-traffic dengan once. Selain itu dianggap tulis.
 */
export function isReadOnlyCommand(cmd: RouterOsCommand): boolean {
  const attrs = cmd.attrs ?? {};
  const has = (key: string) => Object.hasOwn(attrs, key);
  const action = cmd.command.slice(cmd.command.lastIndexOf("/") + 1);
  if (action === "print" || action === "getall") {
    return !has("file") && !has("follow") && !has("follow-only") && !has("interval");
  }
  if (cmd.command === "/interface/monitor-traffic") return has("once") && !has("interval");
  return false;
}
