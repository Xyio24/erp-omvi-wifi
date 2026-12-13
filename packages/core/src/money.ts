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
