import { account, session, user, verification } from "@omvi/db";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@omvi/core";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "./db";
import { env, webOrigins } from "./env";

/**
 * Atribut cookie sesi: HttpOnly + SameSite=Lax selalu; Secure (dan awalan __Secure-) di produksi, apa pun skema
 * BETTER_AUTH_URL (Caddy/NPM mengakhiri TLS, jadi API sendiri bisa melihat http://).
 */
export function sessionCookieSettings(nodeEnv: string) {
  return { useSecureCookies: nodeEnv === "production", defaultCookieAttributes: { httpOnly: true, sameSite: "lax" as const } };
}

export const auth = betterAuth({
  appName: "OMVI ERP",
  baseURL: env.BETTER_AUTH_URL,
  basePath: "/api/auth",
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
  emailAndPassword: {
    enabled: true,
    // Akun dibuat oleh owner/super admin (menu Pengguna / skrip create-admin), bukan daftar sendiri.
    disableSignUp: true,
    // Kebijakan lengkap (password umum, memuat email/nama) ada di lib/accounts.ts; ini batas dasar untuk ganti password lewat better-auth
    minPasswordLength: PASSWORD_MIN_LENGTH,
    maxPasswordLength: PASSWORD_MAX_LENGTH,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  trustedOrigins: webOrigins,
  rateLimit: { enabled: env.NODE_ENV === "production", window: 60, max: 100 },
  advanced: {
    ...sessionCookieSettings(env.NODE_ENV),
    // Header ini DITULIS ULANG oleh requestForAuth (lib/request-ip.ts) dengan IP klien yang sudah
    // diverifikasi terhadap proxy tepercaya; header dari klien tidak pernah sampai ke sini.
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
  },
});

export type AuthSession = typeof auth.$Infer.Session;
