const ID_NUMBER = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

/** 120000 -> "Rp 120.000" (sheet: "Rp "&TEXT(x,"#,##0") dengan locale Indonesia). */
export function formatRupiah(amount: number, withSpace = true): string {
  if (!Number.isFinite(amount)) throw new Error(`Nominal tidak valid: ${amount}`);
  const sign = amount < 0 ? "-" : "";
  return `${sign}Rp${withSpace ? " " : ""}${ID_NUMBER.format(Math.abs(Math.round(amount)))}`;
}

/**
 * Parse nominal rupiah dari teks sheet: "Rp120.000", "Rp36,400", "Rp 1.856.000", "-Rp50.000".
 * Rupiah tidak memakai sen di data OMVI, jadi semua pemisah dibuang.
 */
export function parseRupiah(input: string | number): number | null {
  if (typeof input === "number") return Number.isFinite(input) ? Math.round(input) : null;
  const s = input.trim();
  if (!s || s === "-") return null;
  const negative = /^-|^\(.*\)$/.test(s);
  const digits = s.replace(/[^\d]/g, "");
  if (!digits) return null;
  const n = Number(digits);
  return negative ? -n : n;
}

const SATUAN = ["", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas"];

function spell(n: number): string {
  if (n < 12) return SATUAN[n]!;
  if (n < 20) return `${spell(n - 10)} belas`;
  if (n < 100) return `${spell(Math.floor(n / 10))} puluh ${spell(n % 10)}`;
  if (n < 200) return `seratus ${spell(n - 100)}`;
  if (n < 1000) return `${spell(Math.floor(n / 100))} ratus ${spell(n % 100)}`;
  if (n < 2000) return `seribu ${spell(n - 1000)}`;
  if (n < 1_000_000) return `${spell(Math.floor(n / 1000))} ribu ${spell(n % 1000)}`;
  if (n < 1_000_000_000) return `${spell(Math.floor(n / 1_000_000))} juta ${spell(n % 1_000_000)}`;
  if (n < 1_000_000_000_000) return `${spell(Math.floor(n / 1_000_000_000))} miliar ${spell(n % 1_000_000_000)}`;
  return `${spell(Math.floor(n / 1_000_000_000_000))} triliun ${spell(n % 1_000_000_000_000)}`;
}

/** Angka terbilang bahasa Indonesia: 120000 -> "seratus dua puluh ribu" (untuk kuitansi). */
export function terbilang(n: number): string {
  if (!Number.isSafeInteger(n)) throw new Error(`Angka tidak valid: ${n}`);
  if (n === 0) return "nol";
  const words = spell(Math.abs(n)).replace(/\s+/g, " ").trim();
  return n < 0 ? `minus ${words}` : words;
}

/** "Seratus dua puluh ribu rupiah" (huruf besar di awal). */
export function terbilangRupiah(amount: number): string {
  const words = `${terbilang(Math.round(amount))} rupiah`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
