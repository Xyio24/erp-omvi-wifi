/**
 * Kunci sesi CLI per OLT. OLT ZTE hanya boleh punya SATU sesi CLI dari ERP pada satu waktu, juga bila ada lebih dari
 * satu proses worker (mis. dua instance saat deploy bergulir atau worker lama yang belum mati).
 *
 * Implementasi produksi memakai Valkey:
 * - kunci "<prefix>:olt-lock:<oltId>" berisi "<pemilik>:<token>" dengan TTL; dipasang atomik (Lua) hanya bila kosong;
 * - token fencing = penghitung naik monoton per OLT ("<prefix>:olt-lock:<oltId>:fence"), diberikan ke pemegang kunci
 *   baru dan dicek ulang sebelum setiap langkah tulis (assertHeld): pemegang lama yang macet (kunci kedaluwarsa lalu
 *   diambil proses lain) berhenti sebelum menulis, bukan menimpa pemegang baru;
 * - pemegang memperpanjang TTL berkala (renewal); proses yang mati tidak memperpanjang sehingga kunci lepas sendiri
 *   setelah TTL; pada selesai/gagal kunci dilepas hanya bila masih milik sendiri (Lua compare-and-delete);
 * - proses kedua MENUNGGU sampai batas waktu lalu gagal dengan OltBusyError (tidak pernah membuka sesi paralel).
 *
 * Pada tes yang tidak butuh Valkey tersedia createMemoryOltLock (semantik sama, satu proses).
 */
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";

/** Kunci tidak didapat dalam batas waktu: OLT sedang dipakai proses lain. Belum ada perintah yang dikirim. */
export class OltBusyError extends Error {
  override name = "OltBusyError";
  constructor(
    readonly oltId: string,
    waitedMs: number,
  ) {
    super(`OLT sedang dipakai proses lain (menunggu ${Math.round(waitedMs / 1000)} detik); tidak ada perintah yang dikirim`);
  }
}

/** Kunci hilang di tengah aksi (kedaluwarsa/diambil proses lain): langkah tulis berikutnya dihentikan. */
export class OltLockLostError extends Error {
  override name = "OltLockLostError";
  constructor() {
    super("Kunci sesi OLT hilang di tengah aksi (proses terlalu lama macet); langkah berikutnya dibatalkan supaya tidak bentrok dengan proses lain");
  }
}

export interface OltLockHandle {
  /** Token fencing (naik monoton per OLT; pemegang yang lebih baru selalu bertoken lebih besar). */
  readonly token: number;
  /** Lempar OltLockLostError bila kunci tidak lagi milik pemegang ini. Panggil sebelum setiap langkah tulis. */
  assertHeld(): Promise<void>;
}

export interface OltSessionLock {
  withLock<T>(oltId: string, task: (handle: OltLockHandle) => Promise<T>): Promise<T>;
}

export interface OltLockTiming {
  /** Umur kunci tanpa perpanjangan (ms). */
  ttlMs: number;
  /** Selang perpanjangan (ms); harus jauh di bawah ttlMs. */
  renewMs: number;
  /** Selang percobaan ulang saat menunggu (ms). */
  pollMs: number;
  /** Batas menunggu kunci (ms) sebelum OltBusyError. */
  waitMs: number;
}

export const DEFAULT_OLT_LOCK_TIMING: OltLockTiming = { ttlMs: 60_000, renewMs: 15_000, pollMs: 500, waitMs: 90_000 };

const ACQUIRE = `
if redis.call('exists', KEYS[1]) == 1 then return 0 end
local token = redis.call('incr', KEYS[2])
redis.call('set', KEYS[1], ARGV[1] .. ':' .. token, 'PX', ARGV[2])
return token
`;
const RENEW = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end
return 0
`;
const RELEASE = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0
`;
const HOLDS = `
if redis.call('get', KEYS[1]) == ARGV[1] then return 1 end
return 0
`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface ValkeyOltLock extends OltSessionLock {
  close(): Promise<void>;
}

export function createValkeyOltLock(opts: { url: string; prefix: string; timing?: Partial<OltLockTiming> }): ValkeyOltLock {
  const timing: OltLockTiming = { ...DEFAULT_OLT_LOCK_TIMING, ...opts.timing };
  const redis = new Redis(opts.url, { maxRetriesPerRequest: 2, enableOfflineQueue: true });
  redis.on("error", (e) => console.error("[olt] Koneksi kunci OLT bermasalah:", e.message));
  const lockKey = (oltId: string) => `${opts.prefix}:olt-lock:${oltId}`;

  async function acquire(oltId: string, owner: string): Promise<number> {
    const started = Date.now();
    for (;;) {
      const token = Number(await redis.eval(ACQUIRE, 2, lockKey(oltId), `${lockKey(oltId)}:fence`, owner, String(timing.ttlMs)));
      if (token > 0) return token;
      const waited = Date.now() - started;
      if (waited >= timing.waitMs) throw new OltBusyError(oltId, waited);
      await sleep(Math.min(timing.pollMs, Math.max(1, timing.waitMs - waited)));
    }
  }

  return {
    async withLock(oltId, task) {
      // Pemilik unik per pengambilan kunci: dua "proses" di satu proses OS pun tidak saling mengenali
      const owner = randomUUID();
      const token = await acquire(oltId, owner);
      const value = `${owner}:${token}`;
      let lost = false;
      let lastRenewOk = Date.now();
      const renew = setInterval(() => {
        redis
          .eval(RENEW, 1, lockKey(oltId), value, String(timing.ttlMs))
          .then((r) => {
            if (Number(r) === 1) lastRenewOk = Date.now();
            else lost = true;
          })
          .catch(() => {
            // Valkey tidak terjangkau: kunci dianggap hilang setelah umurnya habis tanpa perpanjangan berhasil
            if (Date.now() - lastRenewOk >= timing.ttlMs) lost = true;
          });
      }, timing.renewMs);
      renew.unref();
      const handle: OltLockHandle = {
        token,
        async assertHeld() {
          if (lost) throw new OltLockLostError();
          let holds: number;
          try {
            holds = Number(await redis.eval(HOLDS, 1, lockKey(oltId), value));
          } catch {
            // Tidak bisa memastikan kepemilikan = jangan menulis
            throw new OltLockLostError();
          }
          if (holds !== 1) {
            lost = true;
            throw new OltLockLostError();
          }
        },
      };
      try {
        return await task(handle);
      } finally {
        clearInterval(renew);
        await redis.eval(RELEASE, 1, lockKey(oltId), value).catch(() => undefined);
      }
    },
    async close() {
      redis.disconnect();
    },
  };
}

/** Kunci dalam satu proses (tes tanpa Valkey): aksi untuk OLT yang sama berjalan berurutan. */
export function createMemoryOltLock(): OltSessionLock {
  const tails = new Map<string, Promise<unknown>>();
  let fence = 0;
  return {
    withLock(oltId, task) {
      const previous = tails.get(oltId) ?? Promise.resolve();
      const handle: OltLockHandle = { token: 0, assertHeld: async () => undefined };
      const run = previous.then(
        () => task({ ...handle, token: ++fence }),
        () => task({ ...handle, token: ++fence }),
      );
      const tail = run.catch(() => undefined);
      tails.set(oltId, tail);
      void tail.then(() => {
        if (tails.get(oltId) === tail) tails.delete(oltId);
      });
      return run;
    },
  };
}
