import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const base64Key32 = z
  .string()
  .refine((v) => Buffer.from(v, "base64").length === 32, "harus 32 byte dalam base64 (openssl rand -base64 32)");

/** Nilai kosong di .env ("VAR=") dianggap tidak diisi supaya default berlaku. */
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(3100),
  /** Alamat bind server. Default hanya lokal; di container diisi 0.0.0.0 agar terjangkau Caddy. */
  API_HOST: z.string().min(1).default("127.0.0.1"),
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32, "minimal 32 karakter"),
  BETTER_AUTH_URL: z.url(),
  /** Origin frontend; boleh lebih dari satu dipisah koma. */
  WEB_ORIGIN: z.string().min(1),
  OMVI_ENCRYPTION_KEY: base64Key32,
  /** Folder file upload. Default <repo>/storage; path relatif dihitung dari root repo. */
  STORAGE_DIR: z
    .preprocess(blankToUndefined, z.string().optional())
    .transform((dir) => resolve(repoRoot, dir ?? "storage")),
  /** Batas ukuran satu file upload (MB). */
  MAX_UPLOAD_MB: z.preprocess(blankToUndefined, z.coerce.number().positive().max(50, "maksimal 50 MB").default(10)),
  /** Valkey/Redis untuk antrean BullMQ (aksi jaringan MikroTik). Sama dengan worker. */
  REDIS_URL: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^rediss?:\/\//, "harus diawali redis:// atau rediss://")
      .default("redis://localhost:6379"),
  ),
  /** Prefix kunci BullMQ di Valkey; harus sama dengan worker. */
  WORKER_QUEUE_PREFIX: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{1,40}$/, "huruf, angka, _ atau -")
      .default("omvi"),
  ),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
  throw new Error(`Konfigurasi .env tidak valid:\n${lines.join("\n")}`);
}

export const env = parsed.data;
export const webOrigins = env.WEB_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
