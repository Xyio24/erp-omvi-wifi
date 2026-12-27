/**
 * Nominal rupiah dari sel sheet keuangan: angka, atau teks seperti "Rp120.000", "Rp 1.856.000,00",
 * "120,000", "150rb", "1,5jt", "-Rp50.000", "(50.000)". Fungsi murni.
 */
import type { Cell } from "./workbook";

export interface AmountValue {
  /** Rupiah bulat (boleh negatif), atau null bila kosong / tidak terbaca. */
  value: number | null;
  /** true bila sel berisi sesuatu tetapi tidak bisa dibaca sebagai nominal. */
  invalid: boolean;
  /** true bila nilainya berupa teks (SUM di spreadsheet tidak ikut menjumlahkannya). */
  fromText: boolean;
  /** true bila ada pecahan rupiah yang dibulatkan. */
  rounded: boolean;
}

const EMPTY: AmountValue = { value: null, invalid: false, fromText: false, rounded: false };
const PLACEHOLDERS = new Set(["-", "--", "\u2014", "#n/a", "n/a"]);

/** Nominal dari sel. */
export function parseAmount(value: Cell): AmountValue {
  if (value === null || value === undefined) return EMPTY;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { ...EMPTY, invalid: true };
    const n = Math.round(value);
    return { value: n, invalid: false, fromText: false, rounded: n !== value };
  }
  if (typeof value !== "string") return { ...EMPTY, invalid: true };
  const raw = value.trim();
  if (!raw || PLACEHOLDERS.has(raw.toLowerCase())) return EMPTY;
  const parsed = parseAmountText(raw);
  if (parsed === null) return { ...EMPTY, invalid: true, fromText: true };
  const n = Math.round(parsed);
  return { value: n, invalid: false, fromText: true, rounded: n !== parsed };
}

/**
 * Teks nominal -> angka (belum dibulatkan), atau null. Titik ribuan gaya Indonesia ("1.856.000"),
 * koma ribuan gaya Inggris ("1,856,000"), desimal 1–2 digit di belakang ("120.000,50"),
 * dan singkatan "rb"/"ribu"/"k" (x1.000) serta "jt"/"juta" (x1.000.000).
 */
export function parseAmountText(input: string): number | null {
  let s = input.trim().toLowerCase();
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1).trim();
  }
  s = s.replace(/^(rp\.?|idr)\s*/, "");
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  s = s.replace(/\s+/g, "").replace(/,-$|\.-$/, "");

  let n: number | null = null;
  const short = /^(\d+(?:[.,]\d+)?)(rb|ribu|k|jt|juta)$/.exec(s);
  if (short) {
    const base = Number(short[1]!.replace(",", "."));
    n = base * (short[2] === "jt" || short[2] === "juta" ? 1_000_000 : 1_000);
  } else if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(s)) {
    // 1.856.000 atau 1.856.000,50
    const [int, dec] = s.split(",");
    n = Number(int!.replace(/\./g, "")) + (dec ? Number(`0.${dec}`) : 0);
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(s)) {
    // 1,856,000 atau 1,856,000.50
    n = Number(s.replace(/,/g, ""));
  } else if (/^\d+(?:[.,]\d{1,2})?$/.test(s)) {
    n = Number(s.replace(",", "."));
  }
  if (n === null || !Number.isFinite(n)) return null;
  return negative ? -n : n;
}
