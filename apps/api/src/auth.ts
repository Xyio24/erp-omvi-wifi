import { account, session, user, verification } from "@omvi/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "./db";
import { env, webOrigins } from "./env";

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
    minPasswordLength: 8,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  trustedOrigins: webOrigins,
  rateLimit: { enabled: env.NODE_ENV === "production", window: 60, max: 100 },
  advanced: {
    // Di belakang Caddy/Cloudflare: IP asli ada di header ini
    ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] },
  },
});

export type AuthSession = typeof auth.$Infer.Session;
