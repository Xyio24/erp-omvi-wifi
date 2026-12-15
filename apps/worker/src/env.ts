import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z
    .string()
    .regex(/^rediss?:\/\//, "harus diawali redis:// atau rediss://")
    .default("redis://localhost:6379"),
  /** Prefix kunci BullMQ di Valkey (bedakan bila satu Valkey dipakai beberapa instalasi). */
  WORKER_QUEUE_PREFIX: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,40}$/, "huruf, angka, _ atau -").default("omvi"),
  /** Prefix kunci status NOC di Valkey; harus sama dengan NOC_KEY_PREFIX poller (dibaca mesin alarm). */
  NOC_KEY_PREFIX: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,40}$/, "huruf, angka, _ atau -").default("noc"),
  /** Interval pemeriksaan antrean WhatsApp (ms). */
  WORKER_TICK_MS: z.coerce.number().int().min(500).max(60_000).default(3000),
  /** File heartbeat untuk health check container (diisi compose produksi); kosong = nonaktif. */
  HEALTHCHECK_FILE: z.string().trim().optional(),
  /**
   * Kunci AES-256-GCM yang sama dengan API: membuka password API router & password PPPoE untuk aksi
   * MikroTik. Kosong = aksi jaringan live gagal dengan pesan jelas (dry-run tetap jalan).
   */
  OMVI_ENCRYPTION_KEY: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .string()
      .refine((v) => Buffer.from(v, "base64").length === 32, "harus 32 byte dalam base64 (openssl rand -base64 32)")
      .optional(),
  ),
});

export type WorkerEnv = z.infer<typeof EnvSchema>;

/** Baca .env di root repo (variabel environment yang sudah ada tidak ditimpa) lalu validasi. */
export function loadWorkerEnv(): WorkerEnv {
  const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Konfigurasi .env worker tidak valid:\n${lines.join("\n")}`);
  }
  return parsed.data;
}
