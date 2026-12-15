/**
 * Bahan kriptografi portal pelanggan. Token sesi/tautan: 256 bit acak (base64url), hanya hash SHA-256-nya
 * yang disimpan. OTP 6 digit hanya 1 juta kemungkinan, jadi disimpan sebagai HMAC dengan kunci server
 * (salinan basis data saja tidak cukup untuk menebak kodenya secara offline).
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { PORTAL_OTP_LENGTH } from "@omvi/core";
import { env } from "../env";

export const newPortalToken = (): string => randomBytes(32).toString("base64url");

export const hashPortalToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export const newOtpCode = (): string => String(randomInt(0, 10 ** PORTAL_OTP_LENGTH)).padStart(PORTAL_OTP_LENGTH, "0");

export function hashOtp(customerId: string, code: string): string {
  return createHmac("sha256", env.BETTER_AUTH_SECRET).update(`portal-otp:${customerId}:${code}`).digest("hex");
}

/** Bandingkan dua hex hash dalam waktu konstan. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** Hash singkat untuk kunci batas laju (tidak menyimpan ID pelanggan mentah di Valkey). */
export const shortHash = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 32);
