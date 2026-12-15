import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Banding string konstan-waktu (panjang berbeda tidak membocorkan isi: keduanya di-hash dulu). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
export const sha512Hex = (data: string): string => createHash("sha512").update(data, "utf8").digest("hex");
export const hmacSha256Hex = (secret: string, data: string | Uint8Array): string => createHmac("sha256", secret).update(data).digest("hex");

export function basicAuth(secret: string): string {
  return `Basic ${Buffer.from(`${secret}:`, "utf8").toString("base64")}`;
}

/** Parse JSON dari badan mentah; null bila bukan objek JSON. */
export function parseJsonObject(raw: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(raw));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** Nominal rupiah dari angka atau string ("100000", "100000.00"); null bila bukan bilangan rupiah bulat. */
export function parseRupiah(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 && Number.isInteger(v) ? v : null;
  if (typeof v !== "string") return null;
  const m = /^(\d{1,12})(?:\.(0+))?$/.exec(v.trim());
  return m ? Number(m[1]) : null;
}
