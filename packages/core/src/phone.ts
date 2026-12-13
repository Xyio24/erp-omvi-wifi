/**
 * Normalisasi nomor WhatsApp ke format internasional tanpa "+", misalnya 628123456789.
 * Menangani format dari sheet lama: angka ilmiah (6.28123456789E11), "08...", "+62 812-...", "8...".
 */
export function normalizeMsisdn(input: string | number | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  let digits: string;
  if (typeof input === "number" || /^\d+(\.\d+)?e\+?\d+$/i.test(String(input).trim())) {
    const n = Number(input);
    if (!Number.isFinite(n)) return null;
    digits = BigInt(Math.round(n)).toString();
  } else {
    digits = String(input).replace(/\D/g, "");
  }
  if (!digits) return null;
  if (digits.startsWith("0")) digits = "62" + digits.slice(1);
  else if (digits.startsWith("8")) digits = "62" + digits;
  if (!digits.startsWith("62")) return null;
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

/** Link wa.me untuk kirim manual (tombol "Buka WhatsApp"). */
export function waMeLink(msisdn: string, text?: string): string {
  const base = `https://wa.me/${msisdn}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

/** Chat ID WAHA untuk nomor pribadi. Grup memakai id "...@g.us" apa adanya. */
export function wahaChatId(msisdnOrGroupId: string): string {
  if (msisdnOrGroupId.includes("@")) return msisdnOrGroupId;
  return `${msisdnOrGroupId}@c.us`;
}
