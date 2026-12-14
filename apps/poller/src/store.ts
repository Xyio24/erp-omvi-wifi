/**
 * Penyimpanan status NOC di Valkey (kunci lihat nocKeys di @omvi/core):
 * - snapshot kesehatan perangkat ber-TTL ("noc:health:<kind>:<id>");
 * - hasil poll terakhir per perangkat ("noc:status:<kind>:<id>"), dibaca API untuk halaman NOC;
 * - heartbeat proses poller ("noc:poller");
 * - patokan counter traffic per router ("noc:counters:<routerId>") supaya bps tetap bisa dihitung
 *   setelah poller restart.
 * Gangguan Valkey tidak boleh menghentikan polling: semua operasi tulis menelan error-nya (dicatat).
 */
import {
  nocKeys,
  type CounterSample,
  type NocDeviceHealth,
  type NocDeviceKind,
  type NocPollerHeartbeat,
  type NocPollStatus,
} from "@omvi/core";
import type { Redis } from "ioredis";
import type { Logger } from "./log";

/** Status poll terakhir disimpan 7 hari (perangkat yang dihapus akan hilang sendiri). */
export const STATUS_TTL_SEC = 7 * 24 * 3600;

export interface NocStore {
  setHealth(kind: NocDeviceKind, id: string, health: NocDeviceHealth, ttlSec: number): Promise<void>;
  setStatus(kind: NocDeviceKind, id: string, status: NocPollStatus): Promise<void>;
  heartbeat(beat: NocPollerHeartbeat, ttlSec: number): Promise<void>;
  loadCounters(routerId: string): Promise<Map<string, CounterSample> | undefined>;
  saveCounters(routerId: string, counters: Map<string, CounterSample>, ttlSec: number): Promise<void>;
}

const isSample = (v: unknown): v is CounterSample => {
  const s = v as CounterSample;
  return (
    typeof s === "object" &&
    s !== null &&
    typeof s.sessionId === "string" &&
    Number.isFinite(s.rxBytes) &&
    Number.isFinite(s.txBytes) &&
    Number.isFinite(s.at)
  );
};

export function createValkeyStore(redis: Redis, prefix: string, log: Logger, now: () => number = Date.now): NocStore {
  const keys = nocKeys(prefix);
  let lastWarn = Number.NEGATIVE_INFINITY;
  const guard = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      // Saat Valkey mati setiap tick akan gagal: cukup satu peringatan per menit
      if (now() - lastWarn >= 60_000) {
        lastWarn = now();
        log.warn(`Gagal menulis ${what} ke Valkey`, { error });
      }
    }
  };
  return {
    setHealth: (kind, id, health, ttlSec) =>
      guard("snapshot kesehatan", () => redis.set(keys.health(kind, id), JSON.stringify(health), "EX", Math.max(1, Math.round(ttlSec)))),
    setStatus: (kind, id, status) =>
      guard("status poll", () => redis.set(keys.status(kind, id), JSON.stringify(status), "EX", STATUS_TTL_SEC)),
    heartbeat: (beat, ttlSec) => guard("heartbeat poller", () => redis.set(keys.poller, JSON.stringify(beat), "EX", Math.max(1, Math.round(ttlSec)))),
    async loadCounters(routerId) {
      try {
        const raw = await redis.get(keys.counters(routerId));
        if (!raw) return undefined;
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) return undefined;
        const map = new Map<string, CounterSample>();
        for (const [user, sample] of Object.entries(parsed)) if (isSample(sample)) map.set(user, sample);
        return map;
      } catch (error) {
        log.warn("Gagal membaca patokan counter traffic dari Valkey", { error });
        return undefined;
      }
    },
    saveCounters: (routerId, counters, ttlSec) =>
      guard("patokan counter traffic", () =>
        redis.set(keys.counters(routerId), JSON.stringify(Object.fromEntries(counters)), "EX", Math.max(1, Math.round(ttlSec))),
      ),
  };
}

/** Penyimpanan di memori (mode poll sekali tanpa --write, dan tes). */
export class MemoryNocStore implements NocStore {
  readonly health = new Map<string, NocDeviceHealth>();
  readonly status = new Map<string, NocPollStatus>();
  readonly counters = new Map<string, Map<string, CounterSample>>();
  lastHeartbeat: NocPollerHeartbeat | undefined;

  async setHealth(kind: NocDeviceKind, id: string, health: NocDeviceHealth): Promise<void> {
    this.health.set(`${kind}:${id}`, health);
  }
  async setStatus(kind: NocDeviceKind, id: string, status: NocPollStatus): Promise<void> {
    this.status.set(`${kind}:${id}`, status);
  }
  async heartbeat(beat: NocPollerHeartbeat): Promise<void> {
    this.lastHeartbeat = beat;
  }
  async loadCounters(routerId: string): Promise<Map<string, CounterSample> | undefined> {
    const found = this.counters.get(routerId);
    return found ? new Map(found) : undefined;
  }
  async saveCounters(routerId: string, counters: Map<string, CounterSample>): Promise<void> {
    this.counters.set(routerId, new Map(counters));
  }
}
