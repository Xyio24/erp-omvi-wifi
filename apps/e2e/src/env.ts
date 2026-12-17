/**
 * Konfigurasi bersama uji E2E: port, database khusus E2E, rahasia sementara dan env untuk server.
 *
 * Aturan keamanan:
 * - Database E2E SELALU berakhiran "_e2e" (tidak pernah "omvi" / "omvi_test"): reset menghapus dan membuat ulang isinya.
 * - Semua rahasia (kunci sesi, kunci enkripsi, password akun uji, kunci HMAC webhook) dibuat acak di setiap proses
 *   dan tidak pernah ditulis ke repo; hanya disimpan di folder .run/ (diabaikan git) selama uji berjalan.
 * - Layanan luar (WAHA, MikroTik, OLT, gateway sungguhan) tidak pernah dihubungi: WAHA dikosongkan,
 *   router/OLT hanya dry-run, gateway memakai simulator.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const E2E_DIR = resolve(REPO_ROOT, "apps/e2e");
export const RUN_DIR = resolve(E2E_DIR, ".run");

export const API_PORT = Number(process.env.E2E_API_PORT ?? 3211);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5211);
/** 127.0.0.1 (bukan "localhost") supaya tidak bergantung pada urutan IPv4/IPv6 di mesin. */
export const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
/** Prefix antrean BullMQ khusus E2E (Valkey dipakai bersama agent/instalasi lain). */
export const QUEUE_PREFIX = process.env.E2E_QUEUE_PREFIX ?? "omvi-e2e";
export const NOC_PREFIX = process.env.E2E_NOC_PREFIX ?? "noc_e2e";

/** Muat .env root repo ke process.env (tidak menimpa variabel yang sudah ada). */
export function loadRootEnv(): void {
  const file = resolve(REPO_ROOT, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

/** URL database E2E: E2E_DATABASE_URL, atau DATABASE_URL dari .env dengan nama berakhiran "_e2e". */
export function e2eDatabaseUrl(): string {
  loadRootEnv();
  const base = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL belum diisi di .env (atau isi E2E_DATABASE_URL).");
  const u = new URL(base);
  const name = u.pathname.replace(/^\//, "") || "omvi";
  u.pathname = `/${name.endsWith("_e2e") ? name : `${name}_e2e`}`;
  assertE2eDatabase(u.toString());
  return u.toString();
}

/** Penjaga terakhir sebelum database dihapus: hanya nama berakhiran _e2e yang boleh disentuh. */
export function assertE2eDatabase(url: string): string {
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!/^[a-z0-9_]+_e2e$/.test(name) || name === "omvi" || name === "omvi_test") {
    throw new Error(`Menolak mereset database "${name}": nama database E2E harus berakhiran _e2e.`);
  }
  return name;
}

/** URL ke database "postgres" pada server yang sama (untuk CREATE/DROP DATABASE). */
export function adminDatabaseUrl(url: string): string {
  const u = new URL(url);
  u.pathname = "/postgres";
  return u.toString();
}

export interface RunState {
  /** Password semua akun uji run ini (acak, hanya untuk database E2E sementara). */
  password: string;
  authSecret: string;
  encryptionKey: string;
  wahaHmacKey: string;
  gatewaySecret: string;
  databaseUrl: string;
}

const STATE_FILE = resolve(RUN_DIR, "state.json");

export function newRunState(): RunState {
  return {
    password: `Uji-${randomBytes(9).toString("base64url")}`,
    authSecret: randomBytes(32).toString("base64"),
    encryptionKey: randomBytes(32).toString("base64"),
    wahaHmacKey: randomBytes(24).toString("hex"),
    gatewaySecret: randomBytes(24).toString("hex"),
    databaseUrl: e2eDatabaseUrl(),
  };
}

export function saveRunState(state: RunState): void {
  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}

export function loadRunState(): RunState {
  if (!existsSync(STATE_FILE)) throw new Error("State E2E belum ada: jalankan lewat `playwright test` (global setup) atau `pnpm --filter @omvi/e2e reset` dulu.");
  return JSON.parse(readFileSync(STATE_FILE, "utf8")) as RunState;
}

/** Env untuk proses server (API, worker) dan skrip reset. Menimpa nilai dari .env root. */
export function serverEnv(state: RunState): Record<string, string> {
  return {
    NODE_ENV: "development",
    DATABASE_URL: state.databaseUrl,
    BETTER_AUTH_SECRET: state.authSecret,
    BETTER_AUTH_URL: API_ORIGIN,
    OMVI_ENCRYPTION_KEY: state.encryptionKey,
    API_PORT: String(API_PORT),
    API_HOST: "127.0.0.1",
    WEB_ORIGIN,
    STORAGE_DIR: resolve(RUN_DIR, "storage"),
    WORKER_QUEUE_PREFIX: QUEUE_PREFIX,
    NOC_KEY_PREFIX: NOC_PREFIX,
    // Tanpa header IP klien dari luar: IP klien = alamat sambungan (127.0.0.1)
    API_TRUSTED_PROXIES: "",
    PUBLIC_ISOLIR_TRUSTED_NETS: "",
    PUBLIC_ISOLIR_PROXIES: "",
    HOST_STATUS_DIR: "",
    HOST_APPROVAL_DIR: "",
    // WAHA tidak pernah dihubungi; hanya kunci HMAC webhook untuk fixture tanda tangan di tes inbox
    WAHA_URL: "",
    WAHA_API_KEY: "",
    WAHA_SESSION: "default",
    WAHA_WEBHOOK_HMAC_KEY: state.wahaHmacKey,
    GENIEACS_NBI_URL: "",
    MAX_UPLOAD_MB: "10",
  };
}

/** Pasang env server ke process.env proses ini (dipakai skrip reset & helper yang memuat kode API). */
export function applyServerEnv(state: RunState): void {
  for (const [k, v] of Object.entries(serverEnv(state))) process.env[k] = v;
}
