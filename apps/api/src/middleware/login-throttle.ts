/**
 * Pembatas percobaan login per AKUN (di atas pembatas per IP milik better-auth, yang hanya aktif di produksi
 * dan tidak menghentikan tebakan password yang disebar dari banyak IP).
 *
 * Setiap percobaan memesan satu jatah di dua keranjang: (IP + email) ketat, dan (email saja) longgar sebagai
 * pengaman botnet. Percobaan yang BERHASIL mengembalikan jatahnya, jadi hanya kegagalan yang menumpuk. Jatah
 * dipesan SEBELUM password diperiksa, sehingga tebakan paralel tidak bisa melewati batas. Email disimpan sebagai
 * hash SHA-256 di Valkey (tidak ada email mentah di kunci). Konsekuensi yang diterima: penyerang yang sengaja
 * menebak salah 20 kali dalam satu jam (keputusan owner #134, sebelumnya 50) bisa menunda login satu akun selama sisa jendela; login dari IP
 * kantor sendiri tetap dibatasi per pasangan, bukan global.
 */
import { createHash } from "node:crypto";
import { createMiddleware } from "hono/factory";
import { rateLimitStore } from "../lib/rate-limit";
import { clientIp } from "../lib/request-ip";

export const LOGIN_LIMITS = {
  /** Kegagalan per (IP, email) per jendela. */
  perPair: { limit: 5, windowSec: 15 * 60 },
  /** Kegagalan per email (semua IP) per jendela. */
  perEmail: { limit: 20, windowSec: 60 * 60 },
} as const;

/** Batas ukuran badan login: email + password jauh di bawah ini. */
export const LOGIN_BODY_MAX_BYTES = 4096;

const emailKey = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);

export const loginThrottle = createMiddleware(async (c, next) => {
  if (c.req.method !== "POST") return next();
  let email = "";
  try {
    const text = await c.req.raw.clone().text();
    if (text.length <= LOGIN_BODY_MAX_BYTES) {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && typeof (parsed as { email?: unknown }).email === "string") email = (parsed as { email: string }).email;
    }
  } catch {
    // badan tidak terbaca: biarkan better-auth menolaknya; tetap dibatasi per IP lewat kunci "tanpa-email"
  }
  const who = emailKey(email || "tanpa-email");
  const ip = clientIp(c) ?? "tak-dikenal";
  const store = rateLimitStore();
  const pairKey = `login:pair:${ip}:${who}`;
  const emailKeyName = `login:email:${who}`;
  const [pair, perEmail] = await Promise.all([
    store.hit(pairKey, LOGIN_LIMITS.perPair.windowSec),
    store.hit(emailKeyName, LOGIN_LIMITS.perEmail.windowSec),
  ]);
  if (pair.count > LOGIN_LIMITS.perPair.limit || perEmail.count > LOGIN_LIMITS.perEmail.limit) {
    c.header("Retry-After", String(pair.count > LOGIN_LIMITS.perPair.limit ? pair.ttlSec : perEmail.ttlSec));
    return c.json({ error: "Terlalu banyak percobaan login. Coba lagi beberapa saat lagi." }, 429);
  }
  await next();
  if (c.res.status >= 200 && c.res.status < 300) await Promise.all([store.undo(pairKey), store.undo(emailKeyName)]);
});
