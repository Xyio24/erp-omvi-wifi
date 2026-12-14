/**
 * Tanggal dari sel sheet keuangan & stok: Date hasil read-excel-file, serial tanggal, atau teks
 * Indonesia ("28/Agustus/2026", "3 Agt 26", "Senin, 3 Nov 2026"). Fungsi di sini murni.
 */
import { compareDates, diffDays, fromSheetSerial, isLocalDate, parseIndonesianDate, type LocalDate } from "@omvi/core";
import type { Cell } from "./workbook";

/** Nama & singkatan bulan yang dipakai di sheet lama (Indonesia + Inggris + salah ketik umum). */
const MONTHS: Record<string, number> = {
  januari: 1, jan: 1, january: 1,
  februari: 2, febuari: 2, pebruari: 2, feb: 2, peb: 2, february: 2,
  maret: 3, mar: 3, mrt: 3, march: 3,
  april: 4, apr: 4,
  mei: 5, may: 5,
  juni: 6, jun: 6, june: 6,
  juli: 7, jul: 7, july: 7,
  agustus: 8, agu: 8, agt: 8, ags: 8, agst: 8, agus: 8, aug: 8, august: 8,
  september: 9, sep: 9, sept: 9, spt: 9,
  oktober: 10, okt: 10, oct: 10, october: 10,
  november: 11, nopember: 11, nov: 11, nop: 11,
  desember: 12, des: 12, dec: 12, december: 12,
};

const WEEKDAYS = /^(senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu|ahad|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b[,\s]*/;

/** Serial tanggal yang masuk akal (1927–2173); angka lain di kolom tanggal hampir pasti bukan tanggal. */
const SERIAL_MIN = 10_000;
const SERIAL_MAX = 100_000;

/** Nomor bulan dari nama/singkatan ("Agustus", "agt", "Sept."), atau null. */
export function monthNumber(name: string): number | null {
  return MONTHS[name.toLowerCase().replace(/\.$/, "")] ?? null;
}

/**
 * Tanggal lokal (YYYY-MM-DD) dari sel. Date dibaca dari komponen UTC-nya (jam dinding sheet),
 * angka dianggap serial tanggal, teks dibaca dengan urutan hari/bulan/tahun. Tahun 2 digit = 20xx.
 * Tidak terbaca atau tidak valid (mis. 31/Februari) -> null.
 */
export function parseSheetDate(value: Cell): LocalDate | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === "number") return serialDate(value);
  if (typeof value !== "string") return null;

  let s = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  s = s.replace(WEEKDAYS, "").replace(/\s*(?:pukul\s*)?\d{1,2}[:.]\d{2}(?::\d{2})?\s*(?:wib)?$/, "").trim();
  if (/^\d+(?:\.\d+)?$/.test(s)) return serialDate(Number(s));

  const named = /^(\d{1,2})[\s/\-.,]+([a-z]+)\.?[\s/\-.,]+(\d{4}|\d{2})$/.exec(s);
  if (named) {
    const month = monthNumber(named[2]!);
    return month ? build(year(named[3]!), month, Number(named[1])) : null;
  }
  const monthFirst = /^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (monthFirst) {
    const month = monthNumber(monthFirst[1]!);
    return month ? build(Number(monthFirst[3]), month, Number(monthFirst[2])) : null;
  }
  const numeric = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4}|\d{2})$/.exec(s);
  if (numeric) return build(year(numeric[3]!), Number(numeric[2]), Number(numeric[1]));
  return parseIndonesianDate(s);
}

function serialDate(n: number): LocalDate | null {
  return Number.isFinite(n) && n >= SERIAL_MIN && n < SERIAL_MAX ? fromSheetSerial(n) : null;
}

function year(s: string): number {
  return s.length === 2 ? 2000 + Number(s) : Number(s);
}

function build(y: number, m: number, d: number): LocalDate | null {
  const candidate = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isLocalDate(candidate) ? candidate : null;
}

/**
 * Waktu bayar sebagai instant: jam dinding sheet dianggap WIB (UTC+7). Sel tanpa jam
 * (tanggal saja / teks) menjadi pukul 00:00 WIB.
 */
export function sheetInstant(value: Cell): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(`${value.toISOString().slice(0, 19)}+07:00`);
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= SERIAL_MIN && value < SERIAL_MAX) {
    const ms = Math.round((value - 25569) * 86_400_000);
    return new Date(`${new Date(ms).toISOString().slice(0, 19)}+07:00`);
  }
  const d = parseSheetDate(value);
  return d ? new Date(`${d}T00:00:00+07:00`) : null;
}

/** Selisih hari yang dianggap "lompatan" dari tanggal baris sekitarnya. */
export const DATE_JUMP_DAYS = 62;
/** Tanggal lebih tua dari ini (terhadap hari ini) dianggap salah ketik tahun. */
export const MAX_AGE_DAYS = 5 * 366;

export interface DateNeighbors {
  prev?: LocalDate | null;
  next?: LocalDate | null;
}

/**
 * Alasan tanggal transaksi perlu ditinjau, atau null bila wajar:
 * di masa depan (mis. tahun 2028), terlalu lama, atau melompat jauh dari baris sebelum DAN sesudahnya.
 */
export function suspiciousDateReason(date: LocalDate, today: LocalDate, around: DateNeighbors = {}): string | null {
  if (compareDates(date, today) > 0) return `tanggal ${date} di masa depan (setelah ${today})`;
  if (diffDays(date, today) > MAX_AGE_DAYS) return `tanggal ${date} terlalu lama; periksa tahunnya`;
  const neighbors = [around.prev, around.next].filter((d): d is LocalDate => Boolean(d));
  if (neighbors.length && neighbors.every((n) => Math.abs(diffDays(n, date)) > DATE_JUMP_DAYS)) {
    return `tanggal ${date} jauh dari tanggal baris sekitarnya (${neighbors.join(", ")}); periksa bulan/tahunnya`;
  }
  return null;
}

