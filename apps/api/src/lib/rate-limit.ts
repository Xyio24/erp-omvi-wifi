/**
 * Pembatas laju untuk endpoint publik (tanpa login): jendela tetap per kunci, disimpan di Valkey
 * dengan TTL (INCR + EXPIRE) supaya konsisten antar proses API. Di tes (NODE_ENV=test) memakai memori.
 * Bila Valkey tidak terjangkau, pembatas jatuh ke memori proses (lebih longgar dari Valkey
 * tetapi tidak pernah "terbuka lebar": batas tetap berlaku per proses).
 */
import { Redis } from "ioredis";
import { createMiddleware } from "hono/factory";
import { env } from "../env";
import { clientIp } from "./request-ip";

export interface RateLimitStore {
  /** Tambah hitungan kunci (jendela dimulai pada hit pertama); mengembalikan hitungan & sisa detik jendela. */
  hit(key: string, windowSec: number): Promise<{ count: number; ttlSec: number }>;
  /** Kurangi hitungan satu langkah (mengembalikan percobaan yang ternyata sah); tidak membuat kunci baru dan tidak di bawah 0. */
  undo(key: string): Promise<void>;
  /** Hitungan saat ini tanpa menambah. */
  peek(key: string): Promise<{ count: number; ttlSec: number }>;
  close?(): void;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string) {
    const e = this.entries.get(key);
    if (e && e.resetAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  private sweep() {
    if (this.entries.size < 5000) return;
    for (const k of [...this.entries.keys()]) this.live(k);
  }

  async hit(key: string, windowSec: number) {
    this.sweep();
    const e = this.live(key) ?? { count: 0, resetAt: this.now() + windowSec * 1000 };
    e.count += 1;
    this.entries.set(key, e);
    return { count: e.count, ttlSec: Math.max(1, Math.ceil((e.resetAt - this.now()) / 1000)) };
  }

  async undo(key: string) {
    const e = this.live(key);
    if (e && e.count > 0) e.count -= 1;
  }

  async peek(key: string) {
    const e = this.live(key);
    return e ? { count: e.count, ttlSec: Math.max(1, Math.ceil((e.resetAt - this.now()) / 1000)) } : { count: 0, ttlSec: 0 };
  }

  clear() {
    this.entries.clear();
  }
}

const VALKEY_TIMEOUT_MS = 1500;

function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Valkey tidak membalas")), VALKEY_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

export class ValkeyRateLimitStore implements RateLimitStore {
  private readonly client: Redis;
  constructor(
    url: string,
    private readonly prefix: string,
    private readonly fallback: RateLimitStore = new MemoryRateLimitStore(),
  ) {
    this.client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2000 });
    // Error koneksi ditangani per permintaan; jangan jadi "unhandled error"
    this.client.on("error", () => {});
  }

  async hit(key: string, windowSec: number) {
    const k = this.prefix + key;
    try {
      const res = await withTimeout(this.client.multi().incr(k).expire(k, windowSec, "NX").pttl(k).exec());
      const count = Number(res?.[0]?.[1]);
      const ttlMs = Number(res?.[2]?.[1]);
      if (!Number.isFinite(count)) throw new Error("balasan Valkey tidak valid");
      // TTL tidak ada (kunci lama tanpa kedaluwarsa): pasang sekarang supaya tidak terkunci selamanya
      if (!(ttlMs > 0)) await withTimeout(this.client.expire(k, windowSec));
      return { count, ttlSec: ttlMs > 0 ? Math.ceil(ttlMs / 1000) : windowSec };
    } catch {
      return this.fallback.hit(key, windowSec);
    }
  }

  async undo(key: string) {
    const k = this.prefix + key;
    try {
      // hanya bila kunci masih ada & positif: DECR pada kunci kedaluwarsa akan membuat kunci negatif tanpa TTL
      const raw = await withTimeout(this.client.get(k));
      if (Number(raw ?? 0) > 0) await withTimeout(this.client.decr(k));
    } catch {
      await this.fallback.undo(key);
    }
  }

  async peek(key: string) {
    const k = this.prefix + key;
    try {
      const [raw, ttlMs] = await withTimeout(Promise.all([this.client.get(k), this.client.pttl(k)]));
      return { count: Number(raw ?? 0) || 0, ttlSec: ttlMs > 0 ? Math.ceil(ttlMs / 1000) : 0 };
    } catch {
      return this.fallback.peek(key);
    }
  }

  close() {
    this.client.disconnect();
  }
}

let store: RateLimitStore | undefined;

/** Penyimpan bersama proses ini: memori di tes, Valkey di tempat lain. */
export function rateLimitStore(): RateLimitStore {
  store ??=
    env.NODE_ENV === "test"
      ? new MemoryRateLimitStore()
      : new ValkeyRateLimitStore(env.REDIS_URL, `${env.WORKER_QUEUE_PREFIX}:ratelimit:`);
  return store;
}

/** Ganti penyimpan (tes). */
export function setRateLimitStore(next: RateLimitStore | undefined): void {
  store = next;
}

export function closeRateLimit(): void {
  store?.close?.();
  store = undefined;
}

export interface RateLimitOptions {
  /** Nama kelompok (bagian kunci). */
  name: string;
  limit: number;
  windowSec: number;
  /** Kunci identitas; bawaan IP klien (aman dari pemalsuan, lihat lib/client-ip.ts). */
  identity?: (c: Parameters<typeof clientIp>[0]) => string | null;
}

/** Middleware Hono: lebih dari `limit` permintaan per jendela per identitas dijawab 429 + Retry-After. */
export function rateLimit(options: RateLimitOptions) {
  return createMiddleware(async (c, next) => {
    const who = (options.identity ?? clientIp)(c) ?? "tak-dikenal";
    const { count, ttlSec } = await rateLimitStore().hit(`${options.name}:${who}`, options.windowSec);
    if (count > options.limit) {
      c.header("Retry-After", String(ttlSec));
      return c.json({ error: "Terlalu banyak permintaan. Coba lagi beberapa saat lagi." }, 429);
    }
    await next();
  });
}
