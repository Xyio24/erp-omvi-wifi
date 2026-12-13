/**
 * Tanggal "lokal" (tanpa jam) berformat YYYY-MM-DD, selalu dihitung di zona Asia/Jakarta.
 * Billing & isolir di sheet lama bekerja per tanggal (INT(TODAY())), jadi semua aturan
 * memakai tipe ini supaya tidak ada pergeseran zona waktu.
 */
export type LocalDate = string;

export const BUSINESS_TIMEZONE = "Asia/Jakarta";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== "string") return false;
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

export function assertLocalDate(value: string): LocalDate {
  if (!isLocalDate(value)) throw new Error(`Tanggal tidak valid (harus YYYY-MM-DD): ${value}`);
  return value;
}

/** Tanggal hari ini di Asia/Jakarta. */
export function todayLocal(now: Date = new Date(), timeZone = BUSINESS_TIMEZONE): LocalDate {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function toUtc(d: LocalDate): Date {
  const m = ISO_DATE.exec(assertLocalDate(d))!;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function fromUtc(d: Date): LocalDate {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: LocalDate, days: number): LocalDate {
  const u = toUtc(d);
  u.setUTCDate(u.getUTCDate() + days);
  return fromUtc(u);
}

/** Sama dengan EDATE di spreadsheet: tanggal dipotong ke akhir bulan bila perlu (31 Jan + 1 bln = 28/29 Feb). */
export function addMonths(d: LocalDate, months: number): LocalDate {
  const u = toUtc(d);
  const day = u.getUTCDate();
  const target = new Date(Date.UTC(u.getUTCFullYear(), u.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return fromUtc(target);
}

/** b - a dalam hari. */
export function diffDays(a: LocalDate, b: LocalDate): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

export function compareDates(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sama dengan DATEDIF(start, end, "M"): jumlah bulan penuh. */
export function fullMonthsBetween(start: LocalDate, end: LocalDate): number {
  if (compareDates(end, start) < 0) return -fullMonthsBetween(end, start);
  const s = toUtc(start);
  const e = toUtc(end);
  let months = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + (e.getUTCMonth() - s.getUTCMonth());
  if (e.getUTCDate() < s.getUTCDate()) months -= 1;
  return months;
}

/** Serial tanggal Google Sheets/Excel (epoch 1899-12-30) ke LocalDate. Bagian jam dibuang. */
export function fromSheetSerial(serial: number): LocalDate {
  const ms = Math.round((Math.floor(serial) - 25569) * 86_400_000);
  return fromUtc(new Date(ms));
}

const MONTHS_ID = ["jan", "feb", "mar", "apr", "mei", "jun", "jul", "agu", "sep", "okt", "nov", "des"];
const MONTH_NAMES: Record<string, number> = {
  januari: 1, january: 1, jan: 1,
  februari: 2, february: 2, feb: 2, pebruari: 2,
  maret: 3, march: 3, mar: 3,
  april: 4, apr: 4,
  mei: 5, may: 5,
  juni: 6, june: 6, jun: 6,
  juli: 7, july: 7, jul: 7,
  agustus: 8, august: 8, agu: 8, agt: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, october: 10, okt: 10, oct: 10,
  november: 11, nov: 11, nop: 11,
  desember: 12, december: 12, des: 12, dec: 12,
};

/**
 * Parse tanggal teks dari sheet lama: "19/Juli/2026", "11/August/2026", "30/7/2026" (d/m/y).
 * Untuk format angka murni, urutan default d/m/y (format Indonesia). Kembalikan null bila gagal.
 */
export function parseIndonesianDate(input: string, order: "dmy" | "mdy" = "dmy"): LocalDate | null {
  const s = input.trim().toLowerCase();
  const named = /^(\d{1,2})[\s/\-.]+([a-z]+)[\s/\-.]+(\d{4})$/.exec(s);
  if (named) {
    const month = MONTH_NAMES[named[2]!];
    if (!month) return null;
    return build(Number(named[3]), month, Number(named[1]));
  }
  const numeric = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/.exec(s);
  if (numeric) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const y = Number(numeric[3]);
    return order === "dmy" ? build(y, b, a) : build(y, a, b);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return build(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  return null;
}

function build(y: number, m: number, d: number): LocalDate | null {
  const candidate = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isLocalDate(candidate) ? candidate : null;
}

/** "2026-12-07" -> "07 Des 2026" (gaya TEXT(x,"dd mmm yyyy") di sheet, nama bulan Indonesia). */
export function formatDateId(d: LocalDate, style: "dd mmm yyyy" | "d/mmm/yyyy" | "dd/mmm/yy" = "dd mmm yyyy"): string {
  const u = toUtc(d);
  const day = u.getUTCDate();
  const mon = MONTHS_ID[u.getUTCMonth()]!;
  const Mon = mon.charAt(0).toUpperCase() + mon.slice(1);
  const year = u.getUTCFullYear();
  switch (style) {
    case "dd mmm yyyy":
      return `${String(day).padStart(2, "0")} ${Mon} ${year}`;
    case "d/mmm/yyyy":
      return `${day}/${Mon}/${year}`;
    case "dd/mmm/yy":
      return `${String(day).padStart(2, "0")}/${Mon}/${String(year).slice(-2)}`;
  }
}
