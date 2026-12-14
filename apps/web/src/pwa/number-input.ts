/** Bantu isian angka di HP (murni). */

/** Balik tanda angka yang sedang diketik: "" -> "-", "-20" -> "20", "20" -> "-20". */
export function toggleSign(value: string): string {
  const v = value.trim();
  if (v.startsWith("-")) return v.slice(1);
  if (v.startsWith("+")) return `-${v.slice(1)}`;
  return `-${v}`;
}

/** Teks angka dari isian (koma desimal Indonesia dipahami); NaN bila bukan angka; null bila kosong. */
export function parseNumberInput(value: string): number | null {
  const v = value.trim().replace(",", ".");
  if (v === "") return null;
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(v) ? Number(v) : Number.NaN;
}
