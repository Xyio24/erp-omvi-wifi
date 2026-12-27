/**
 * Periode dan tanggal acuan perintah compare. Dipindah dari CLI supaya CLI dan web memakai aturan yang sama:
 * bawaan 7 hari terakhir, `to` bawaan = tanggal acuan bila `from` diberikan, `from` tidak boleh setelah `to`.
 */
import { isLocalDate, todayLocal, type LocalDate } from "@omvi/core";
import { defaultRange } from "./compare/compare";

export interface CompareRangeInput {
  today?: string | null;
  from?: string | null;
  to?: string | null;
}

export interface CompareRangeNames {
  today: string;
  from: string;
  to: string;
}

/** Nama bidang di pesan galat: flag CLI atau label kolom di halaman. */
export const CLI_RANGE_NAMES: CompareRangeNames = { today: "--today", from: "--from", to: "--to" };

export type CompareRangeResult = { ok: true; today: LocalDate; from: LocalDate; to: LocalDate } | { ok: false; message: string };

export function resolveCompareRange(input: CompareRangeInput, now: Date = new Date(), names: CompareRangeNames = CLI_RANGE_NAMES): CompareRangeResult {
  const today: LocalDate = input.today ?? todayLocal(now);
  const range = defaultRange(today);
  const from = input.from ?? range.from;
  const to = input.to ?? (input.from ? today : range.to);
  for (const [key, value] of [["today", today], ["from", from], ["to", to]] as const) {
    if (!isLocalDate(value)) return { ok: false, message: `${names[key]} harus berbentuk YYYY-MM-DD (nilai: ${value}).` };
  }
  if (from > to) return { ok: false, message: `${names.from} tidak boleh setelah ${names.to}.` };
  return { ok: true, today, from, to };
}
