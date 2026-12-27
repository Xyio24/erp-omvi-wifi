import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { acsNbiUrlIssue } from "@omvi/core";
import { z } from "zod";
import { parseTrustedProxies } from "./lib/client-ip";
import { parseIsolirNets } from "./lib/isolir-peer";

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
  /**
   * Peer yang boleh mengisi header IP klien (X-Forwarded-For / Cf-Connecting-Ip): "private",
   * "loopback" atau IP/CIDR dipisah koma. Kosong = header diabaikan (IP klien = alamat sambungan).
   */
  API_TRUSTED_PROXIES: z.preprocess(
    blankToUndefined,
    z
      .string()
      .refine((v) => {
        try {
          parseTrustedProxies(v);
          return true;
        } catch {
          return false;
        }
      }, "harus berisi kata kunci private/loopback atau IP/CIDR dipisah koma")
      .optional(),
  ),
  /**
   * Halaman isolir publik: rentang jaringan PPPoE pelanggan (IP/CIDR dipisah koma) yang dikenali lewat
   * IP-nya. Kata kunci private/loopback ditolak. Kosong = halaman isolir selalu generik.
   */
  PUBLIC_ISOLIR_TRUSTED_NETS: z.preprocess(
    blankToUndefined,
    z
      .string()
      .refine((v) => {
        try {
          parseIsolirNets(v);
          return true;
        } catch {
          return false;
        }
      }, "harus berisi IP/CIDR rentang PPPoE pelanggan (bukan private/loopback dan tidak mencakup IP publik)")
      .optional(),
  ),
  /**
   * Peer yang boleh mengisi header X-Omvi-Isolir-Peer (Caddy di jaringan Docker): alamat TCP asli
   * pelanggan isolir. Kosong = hanya alamat soket API yang dinilai. Sintaks seperti API_TRUSTED_PROXIES.
   */
  PUBLIC_ISOLIR_PROXIES: z.preprocess(
    blankToUndefined,
    z
      .string()
      .refine((v) => {
        try {
          parseTrustedProxies(v);
          return true;
        } catch {
          return false;
        }
      }, "harus berisi kata kunci private/loopback atau IP/CIDR dipisah koma")
      .optional(),
  ),
  /** Folder berkas status yang ditulis skrip host (backup, reboot-watch); dibaca read-only. Kosong = fitur nonaktif. */
  HOST_STATUS_DIR: z.preprocess(blankToUndefined, z.string().optional()).transform((d) => (d ? resolve(repoRoot, d) : undefined)),
  /** Folder tempat API menulis persetujuan reboot dari NOC (dibaca skrip reboot-watch di host). */
  HOST_APPROVAL_DIR: z.preprocess(blankToUndefined, z.string().optional()).transform((d) => (d ? resolve(repoRoot, d) : undefined)),
  /** Batas ukuran satu file upload (MB). */
  MAX_UPLOAD_MB: z.preprocess(blankToUndefined, z.coerce.number().positive().max(50, "maksimal 50 MB").default(10)),
  /** Valkey/Redis: antrean BullMQ (aksi jaringan MikroTik, sama dengan worker) dan status perangkat NOC yang ditulis poller. */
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
  /**
   * Alamat NBI GenieACS bawaan server (mis. http://genieacs:7557 di compose produksi). Hanya SARAN untuk kolom di
   * Pengaturan > GenieACS; integrasi tetap mati sampai pemilik mengaktifkannya. Wajib alamat jaringan lokal.
   */
  GENIEACS_NBI_URL: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .refine((u) => acsNbiUrlIssue(u) === null, "harus alamat NBI di jaringan lokal, mis. http://genieacs:7557")
      .optional(),
  ),
  /**
   * Titik pusat peta ("lat,lng" atau Plus Code): acuan untuk Plus Code pendek pada impor spreadsheet lewat menu
   * Impor Data. Nilai yang sama dipakai web dan CLI migrasi; kosong = Plus Code pendek ditandai tidak bisa dibaca.
   */
  VITE_MAP_CENTER: z.preprocess(blankToUndefined, z.string().trim().optional()),
  /** Prefix kunci status NOC di Valkey (harus sama dengan poller). */
  NOC_KEY_PREFIX: z.preprocess(
    blankToUndefined,
    z.string().trim().regex(/^[a-zA-Z0-9_-]{1,40}$/, "huruf, angka, _ atau -").default("noc"),
  ),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
  throw new Error(`Konfigurasi .env tidak valid:\n${lines.join("\n")}`);
}

export const env = parsed.data;
export const webOrigins = env.WEB_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
