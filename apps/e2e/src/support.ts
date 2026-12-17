/** Pembantu spec: fixture, login UI/API, kueri database E2E, dan helper server-side (tsx). */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, request as pwRequest, type APIRequestContext, type Page } from "@playwright/test";
import pg from "pg";
import { API_ORIGIN, E2E_DIR, RUN_DIR, WEB_ORIGIN, loadRunState, serverEnv } from "./env";
import type { Fixtures } from "./fixtures";
import { USERS, type UserKey } from "./inproc";

export type { Fixtures, UserKey };
export { API_ORIGIN, WEB_ORIGIN };

let cachedFixtures: Fixtures | null = null;
export function fixtures(): Fixtures {
  cachedFixtures ??= JSON.parse(readFileSync(resolve(RUN_DIR, "fixtures.json"), "utf8")) as Fixtures;
  return cachedFixtures;
}

export const password = (): string => process.env.E2E_PASSWORD ?? loadRunState().password;
export const emailOf = (user: UserKey): string => USERS.find((u) => u.key === user)!.email;

/** Login lewat formulir web (UI sungguhan). Mengembalikan setelah halaman awal tampil. */
export async function loginUI(page: Page, user: UserKey, opts: { path?: string } = {}): Promise<void> {
  await page.goto(opts.path ? `/login?redirect=${encodeURIComponent(opts.path)}` : "/login");
  await page.getByLabel("Email").fill(emailOf(user));
  await page.getByLabel("Password").fill(password());
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Klien API bercookie (sesi staf) langsung ke server API. */
export async function apiAs(user: UserKey): Promise<Api> {
  const ctx = await pwRequest.newContext({ baseURL: API_ORIGIN, extraHTTPHeaders: { origin: WEB_ORIGIN } });
  const res = await ctx.post("/api/auth/sign-in/email", { data: { email: emailOf(user), password: password() } });
  expect(res.status(), await res.text()).toBe(200);
  return new Api(ctx);
}

export class Api {
  constructor(readonly ctx: APIRequestContext) {}
  async call<T = any>(method: string, path: string, body?: unknown, expected: number[] = [200, 201, 202], headers?: Record<string, string>): Promise<T> {
    const res = await this.ctx.fetch(path, { method, data: body, headers });
    const text = await res.text();
    if (!expected.includes(res.status())) throw new Error(`${method} ${path} -> ${res.status()}: ${text.slice(0, 500)}`);
    return (text ? JSON.parse(text) : null) as T;
  }
  get = <T = any>(path: string, expected?: number[]) => this.call<T>("GET", path, undefined, expected);
  post = <T = any>(path: string, body?: unknown, expected?: number[], headers?: Record<string, string>) => this.call<T>("POST", path, body ?? {}, expected, headers);
  patch = <T = any>(path: string, body?: unknown, expected?: number[]) => this.call<T>("PATCH", path, body ?? {}, expected);
  put = <T = any>(path: string, body?: unknown, expected?: number[]) => this.call<T>("PUT", path, body ?? {}, expected);
  status = async (method: string, path: string, body?: unknown) => (await this.ctx.fetch(path, { method, data: body })).status();
  dispose = () => this.ctx.dispose();
}

let pool: pg.Pool | null = null;
/** Kueri baca/tulis langsung ke database E2E (hanya untuk verifikasi & penyiapan data; parameter selalu di-bind). */
export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T[]> {
  pool ??= new pg.Pool({ connectionString: loadRunState().databaseUrl, max: 2 });
  return (await pool.query<T>(text, params)).rows;
}
export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = null;
}

/** Tunggu sampai kondisi benar (polling). Untuk hasil kerja worker (antrean) yang asinkron. */
export async function eventually<T>(fn: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout menunggu: ${what}${last ? ` (${String(last)})` : ""}`);
}

/**
 * Jalankan helper server-side (kode API/worker nyata, mis. mesin alarm dengan waktu terkendali) di proses tsx terpisah.
 * Mengembalikan JSON dari baris terakhir stdout.
 */
export function helper<T = any>(command: string, args: Record<string, unknown> = {}): T {
  const state = loadRunState();
  const res = spawnSync(process.execPath, ["--import", "tsx", resolve(E2E_DIR, "src/helper-cli.ts"), command, JSON.stringify(args)], {
    cwd: E2E_DIR,
    env: { ...process.env, ...serverEnv(state) },
    encoding: "utf8",
    timeout: 120_000,
  });
  if (res.status !== 0) throw new Error(`helper ${command} gagal (${res.status}): ${res.stderr || res.stdout}`);
  const lines = res.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1] ?? "null") as T;
}

/** JPEG kecil sintetis (gradasi 32x24 piksel) yang dibuat di browser lewat canvas, untuk setInputFiles. */
export async function makeJpeg(page: Page, label = 1): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const b64 = await page.evaluate((n) => {
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 24;
    const g = c.getContext("2d")!;
    const grad = g.createLinearGradient(0, 0, 32, 24);
    grad.addColorStop(0, "#0f766e");
    grad.addColorStop(1, n % 2 ? "#f59e0b" : "#334155");
    g.fillStyle = grad;
    g.fillRect(0, 0, 32, 24);
    return c.toDataURL("image/jpeg", 0.8).split(",")[1]!;
  }, label);
  return { name: `foto-uji-${label}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from(b64, "base64") };
}

/** Hapus penghitung pembatas laju (rate limit) milik E2E di Valkey, supaya halaman publik bisa dites berulang. */
export async function clearRateLimits(): Promise<void> {
  const { Redis } = await import("ioredis");
  const { QUEUE_PREFIX, loadRootEnv } = await import("./env");
  loadRootEnv();
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 3000 });
  redis.on("error", () => {});
  try {
    await redis.connect();
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", `${QUEUE_PREFIX}:ratelimit:*`, "COUNT", 500);
      cursor = next;
      if (keys.length) await redis.del(...keys);
    } while (cursor !== "0");
  } finally {
    redis.disconnect();
  }
}

let wahaSeq = 0;
/** Kirim webhook WAHA "message" bertanda tangan HMAC (kunci acak run ini) ke API. Pesan masuk dari pelanggan palsu. */
export async function sendWahaMessage(msisdn: string, body: string): Promise<{ status: number; json: any }> {
  const { signWahaWebhook, WAHA_HMAC_ALGORITHM_HEADER, WAHA_HMAC_HEADER } = await import("@omvi/waha");
  wahaSeq += 1;
  const raw = JSON.stringify({
    event: "message",
    session: "default",
    payload: { id: `false_${msisdn}@c.us_E2E${Date.now()}${wahaSeq}`, from: `${msisdn}@c.us`, fromMe: false, body, hasMedia: false, timestamp: Math.floor(Date.now() / 1000) },
  });
  const ctx = await pwRequest.newContext({ baseURL: API_ORIGIN });
  try {
    const res = await ctx.post("/api/webhooks/waha", {
      data: raw,
      headers: { "content-type": "application/json", [WAHA_HMAC_HEADER]: signWahaWebhook(raw, loadRunState().wahaHmacKey), [WAHA_HMAC_ALGORITHM_HEADER]: "sha512" },
    });
    const text = await res.text();
    return { status: res.status(), json: text ? JSON.parse(text) : null };
  } finally {
    await ctx.dispose();
  }
}
