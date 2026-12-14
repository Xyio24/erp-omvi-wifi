import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const base64Key32 = z
  .string()
  .refine((v) => Buffer.from(v, "base64").length === 32, "harus 32 byte dalam base64 (openssl rand -base64 32)");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z
    .string()
    .regex(/^rediss?:\/\//, "harus diawali redis:// atau rediss://")
    .default("redis://localhost:6379"),
  /** Kunci yang sama dengan API: membuka SNMP community OLT & password API router yang terenkripsi. */
  OMVI_ENCRYPTION_KEY: base64Key32,
  /** Prefix kunci status NOC di Valkey (harus sama dengan API). */
  NOC_KEY_PREFIX: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,40}$/, "huruf, angka, _ atau -").default("noc"),
  /** File heartbeat untuk health check container (diisi compose produksi); kosong = nonaktif. */
  HEALTHCHECK_FILE: z.string().trim().optional(),
});

export type PollerEnv = z.infer<typeof EnvSchema>;

/** Baca .env di root repo (variabel environment yang sudah ada tidak ditimpa) lalu validasi. */
export function loadPollerEnv(): PollerEnv {
  const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Konfigurasi .env poller tidak valid:\n${lines.join("\n")}`);
  }
  return parsed.data;
}
