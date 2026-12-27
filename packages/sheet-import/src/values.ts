/**
 * Normalisasi nilai sel spreadsheet. Setiap nilai yang diperbaiki atau dibuang
 * dicatat ke Issues supaya terlihat di laporan dry-run.
 */
import { fromSheetSerial, normalizeGponSn, normalizeMsisdn, parseIndonesianDate, parseRupiah, type LocalDate } from "@omvi/core";
import type { Issues } from "./issues";
import type { Cell } from "./workbook";

/** Rentang redaman yang masuk akal untuk jaringan GPON (dBm). */
export const DBM_MIN = -50;
export const DBM_MAX = 10;

const PLACEHOLDERS = new Set(["-", "--", "\u2014", "n/a", "na", "#n/a", "#ref!", "#value!", "#error!"]);

/** Teks bersih; kosong atau placeholder ("-", "#N/A") menjadi null. */
export function text(value: Cell): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return localDate(value);
  const s = String(value).replace(/\s+/g, " ").trim();
  if (!s || PLACEHOLDERS.has(s.toLowerCase())) return null;
  return s;
}

/** Angka dari sel angka atau teks ("1,5" / "1.5"). */
export function number(value: Cell): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const s = text(value);
  if (s === null) return null;
  const normalized = /^-?\d+,\d+$/.test(s) ? s.replace(",", ".") : s;
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return null;
  return Number(normalized);
}

/**
 * Redaman (dBm). Salah ketik titik ganda ("-20..40") diperbaiki otomatis;
 * nilai di luar rentang GPON dibuang dengan peringatan.
 */
export function dbm(value: Cell, issues: Issues, where: string, ref?: string): number | null {
  if (value === null || text(value) === null) return null;
  let n = number(value);
  if (n === null) {
    const s = text(value)!;
    if (/^-?\d+\.{2,}\d+$/.test(s)) {
      n = Number(s.replace(/\.{2,}/, "."));
      issues.warn(where, `Redaman "${s}" diperbaiki menjadi ${n} (titik ganda)`, ref);
    } else {
      issues.warn(where, `Redaman "${s}" bukan angka, dikosongkan`, ref);
      return null;
    }
  }
  if (n < DBM_MIN || n > DBM_MAX) {
    issues.warn(where, `Redaman ${n} dBm di luar rentang ${DBM_MIN}..${DBM_MAX}, dikosongkan`, ref);
    return null;
  }
  return Math.round(n * 100) / 100;
}

export interface LengthValue {
  meters: number | null;
  /** Teks bebas bila isinya bukan angka (mis. "pakai kabel patchcore"). */
  note: string | null;
  /** true bila nilainya ada tapi tidak valid (negatif / tidak wajar). */
  invalid: boolean;
}

/** Panjang kabel / jarak (meter). */
export function length(value: Cell): LengthValue {
  const s = text(value);
  if (s === null) return { meters: null, note: null, invalid: false };
  const n = number(value);
  if (n === null) return { meters: null, note: s, invalid: false };
  if (n < 0 || n > 100_000) return { meters: null, note: null, invalid: true };
  return { meters: n, note: null, invalid: false };
}

/**
 * Tanggal lokal (Asia/Jakarta). read-excel-file mengubah serial tanggal menjadi Date
 * dengan jam dinding sheet di komponen UTC-nya, jadi komponen UTC dibaca apa adanya.
 */
export function localDate(value: Cell): LocalDate | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === "number") return value > 0 ? fromSheetSerial(value) : null;
  if (typeof value === "string") return parseIndonesianDate(value.trim());
  return null;
}

/** Waktu (timestamp form) sebagai instant, dengan jam dinding sheet = WIB (UTC+7). */
export function wibInstant(value: Cell): Date | null {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  return new Date(`${value.toISOString().slice(0, 19)}+07:00`);
}

/** URL http(s) yang valid, selain itu null. */
export function url(value: Cell): string | null {
  const s = text(value);
  if (!s || !/^https?:\/\//i.test(s)) return null;
  try {
    return new URL(s).toString();
  } catch {
    return null;
  }
}

/** ID pelanggan lama: angka disimpan sebagai teks apa adanya (tanpa ".0"). */
export function customerCode(value: Cell): string | null {
  if (typeof value === "number") return Number.isInteger(value) && value > 0 ? String(value) : null;
  const s = text(value);
  return s && /^\d+$/.test(s) ? s : null;
}

/** Sel benar-benar kosong (berbeda dengan placeholder seperti "-"). */
export function isBlank(value: Cell): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

export interface CheckedValue<T> {
  value: T | null;
  /** true bila sel berisi sesuatu tetapi tidak valid. */
  invalid: boolean;
}

/** Nomor WhatsApp (628...) dari sel angka atau teks. */
export function msisdn(value: Cell): CheckedValue<string> {
  if (text(value) === null) return { value: null, invalid: false };
  const n = typeof value === "number" || typeof value === "string" ? normalizeMsisdn(value) : null;
  return { value: n, invalid: n === null };
}

/** Bentuk GPON SN: 4 huruf vendor + 8 hex (ZTEG1A2B3C4D), atau 16 hex (bentuk heksadesimal penuh). */
const GPON_SN = /^(?:[A-Z]{4}[0-9A-F]{8}|[0-9A-F]{16})$/;

/** GPON SN ternormalisasi: huruf besar, tanpa "SN:" & spasi. */
export function gponSn(value: Cell): CheckedValue<string> {
  const s = text(value);
  if (s === null) return { value: null, invalid: false };
  const sn = normalizeGponSn(s);
  return GPON_SN.test(sn) ? { value: sn, invalid: false } : { value: null, invalid: true };
}

/** Nominal rupiah dari sel angka atau teks ("Rp120.000"). */
export function rupiah(value: Cell): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : null;
  const s = text(value);
  return s === null ? null : parseRupiah(s);
}

/** Ya/Tidak dari form. */
export function yesNo(value: Cell): boolean | null {
  const s = text(value)?.toLowerCase();
  if (!s) return null;
  if (["ya", "iya", "y", "yes", "true"].includes(s)) return true;
  if (["tidak", "tdk", "no", "n", "false"].includes(s)) return false;
  return null;
}

export interface UrlList {
  /** URL http(s) yang valid, tanpa duplikat, urutan sama dengan di sel. */
  urls: string[];
  /** Bagian sel yang bukan tautan yang valid. */
  invalid: number;
}

/**
 * Satu sel bisa berisi beberapa tautan (jawaban form dengan banyak file dipisah koma / spasi / baris baru).
 * Sel kosong atau placeholder ("-") = daftar kosong tanpa masalah.
 */
export function urlList(value: Cell): UrlList {
  const s = text(value);
  if (!s) return { urls: [], invalid: 0 };
  const urls: string[] = [];
  let invalid = 0;
  for (const part of s.split(/[\s,;]+/).filter(Boolean)) {
    const u = url(part);
    if (!u) invalid++;
    else if (!urls.includes(u)) urls.push(u);
  }
  return { urls, invalid };
}
