/**
 * Traffic live on-demand untuk grafik NOC. API meminta lewat Valkey pub/sub (channel
 * nocKeys().liveRequest); poller membaca SATU pelanggan dari router (hanya perintah print) dan
 * menjawab di nocKeys().liveSample(<id layanan>). Tidak ada yang ditulis ke database/router.
 *
 * Pengaman:
 * - hanya bekerja bila pengaturan noc.enabled aktif dan ada router terkonfigurasi;
 * - satu permintaan per layanan per selang minimum (permintaan beruntun dari banyak penonton digabung);
 * - maksimal N pembacaan router bersamaan, sisanya dibuang (penonton akan menerima sampel berikutnya);
 * - router yang gagal dikenai backoff sama seperti siklus berkala (tidak dibombardir oleh grafik live);
 * - patokan counter live dibuang setelah tidak dipakai beberapa menit.
 */
import {
  counterRate,
  deviceBackoffMs,
  nocKeys,
  parseLiveTrafficRequest,
  type CounterSample,
  type LiveTrafficSample,
  type NocSettings,
} from "@omvi/core";
import { eq, type Db } from "@omvi/db";
import { subscriptions } from "@omvi/db/schema";
import type { DeviceInventory, RouterTarget } from "./devices";
import type { Logger, SecretRedactor } from "./log";
import { errorText } from "./log";
import type { RouterUserReader } from "./router";

/** Selang minimum antar bacaan layanan yang sama (ms). */
export const LIVE_MIN_GAP_MS = 1500;
/** Bacaan counter yang lebih lama dari ini tidak dipakai menghitung laju (ms). */
export const LIVE_MAX_COUNTER_GAP_MS = 30_000;
/** Patokan counter live yang tidak dipakai selama ini dibuang (ms). */
export const LIVE_BASELINE_TTL_MS = 10 * 60_000;

export interface LiveTrafficHandlerOptions {
  db: Db;
  redactor: SecretRedactor;
  log: Logger;
  keyPrefix: string;
  getSettings: () => Promise<NocSettings>;
  getInventory: () => Promise<DeviceInventory>;
  readUser: RouterUserReader;
  publish: (channel: string, message: string) => Promise<unknown>;
  now?: () => number;
  maxConcurrent?: number;
  minGapMs?: number;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}

export type LiveOutcome = "ignored" | "disabled" | "throttled" | "busy" | "unknown_subscription" | "published" | "router_failed";

export class LiveTrafficHandler {
  readonly #o: LiveTrafficHandlerOptions;
  readonly #now: () => number;
  readonly #keys: ReturnType<typeof nocKeys>;
  readonly #inflight = new Set<string>();
  readonly #lastRunAt = new Map<string, number>();
  readonly #baselines = new Map<string, { sample: CounterSample; seenAt: number }>();
  readonly #routerFailures = new Map<string, { failures: number; retryAt: number }>();
  /** username -> router yang terakhir menjawab (urutan coba berikutnya). */
  readonly #routerOf = new Map<string, string>();

  constructor(options: LiveTrafficHandlerOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#keys = nocKeys(options.keyPrefix);
  }

  get channel(): string {
    return this.#keys.liveRequest;
  }

  /** Dipanggil untuk setiap pesan di channel permintaan. Tidak pernah melempar. */
  async handle(raw: string): Promise<LiveOutcome> {
    try {
      return await this.#handle(raw);
    } catch (error) {
      this.#o.log.warn("Permintaan traffic live gagal", { error: errorText(error, this.#o.redactor) });
      return "router_failed";
    }
  }

  async #handle(raw: string): Promise<LiveOutcome> {
    const request = parseLiveTrafficRequest(raw);
    if (!request) return "ignored";
    const id = request.subscriptionId;
    const now = this.#now();
    this.#sweep(now);

    const settings = await this.#o.getSettings();
    if (!settings.enabled) return "disabled";
    if (this.#inflight.has(id)) return "throttled";
    if (now - (this.#lastRunAt.get(id) ?? Number.NEGATIVE_INFINITY) < (this.#o.minGapMs ?? LIVE_MIN_GAP_MS)) return "throttled";
    if (this.#inflight.size >= (this.#o.maxConcurrent ?? 2)) return "busy";

    this.#inflight.add(id);
    this.#lastRunAt.set(id, now);
    try {
      const [sub] = await this.#o.db
        .select({ username: subscriptions.pppoeUsername, status: subscriptions.status })
        .from(subscriptions)
        .where(eq(subscriptions.id, id));
      if (!sub || sub.status === "terminated") return "unknown_subscription";

      const inventory = await this.#o.getInventory();
      const routers = this.#orderRouters(inventory.routers, sub.username, now);
      if (routers.length === 0) return "router_failed";

      let anyAnswer = false;
      for (const router of routers) {
        let reading;
        try {
          reading = await this.#o.readUser(router, sub.username, {
            connectTimeoutMs: this.#o.connectTimeoutMs ?? 3000,
            commandTimeoutMs: this.#o.commandTimeoutMs ?? 3000,
            now: this.#now,
          });
        } catch (error) {
          this.#markFailure(router.id, now);
          this.#o.log.warn("Baca router untuk traffic live gagal", { device: router.name, error: errorText(error, this.#o.redactor) });
          continue;
        }
        anyAnswer = true;
        this.#routerFailures.delete(router.id);
        if (!reading) continue; // tidak online di router ini; coba router lain
        this.#routerOf.set(sub.username, router.id);

        let rxBps: number | null = null;
        let txBps: number | null = null;
        if (reading.counter) {
          const current: CounterSample = {
            sessionId: reading.sessionId,
            rxBytes: reading.counter.rxBytes,
            txBytes: reading.counter.txBytes,
            at: reading.at,
          };
          const key = `${router.id}:${sub.username}`;
          const rate = counterRate(this.#baselines.get(key)?.sample, current, LIVE_MAX_COUNTER_GAP_MS);
          this.#baselines.set(key, { sample: current, seenAt: now });
          if (rate.ok) {
            // Counter di router: rx = dari pelanggan (upload), tx = ke pelanggan (download)
            rxBps = rate.txBps;
            txBps = rate.rxBps;
          }
        }
        await this.#send({ subscriptionId: id, at: new Date(reading.at).toISOString(), rxBps, txBps, online: true, ipAddress: reading.address });
        return "published";
      }
      if (!anyAnswer) return "router_failed";
      // Semua router menjawab dan pelanggan tidak online
      for (const key of [...this.#baselines.keys()]) if (key.endsWith(`:${sub.username}`)) this.#baselines.delete(key);
      await this.#send({ subscriptionId: id, at: new Date(this.#now()).toISOString(), rxBps: null, txBps: null, online: false, ipAddress: null });
      return "published";
    } finally {
      this.#inflight.delete(id);
    }
  }

  async #send(sample: LiveTrafficSample): Promise<void> {
    await this.#o.publish(this.#keys.liveSample(sample.subscriptionId), JSON.stringify(sample));
  }

  #orderRouters(routers: readonly RouterTarget[], username: string, now: number): RouterTarget[] {
    const usable = routers.filter((r) => now >= (this.#routerFailures.get(r.id)?.retryAt ?? 0));
    const preferred = this.#routerOf.get(username);
    return [...usable].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
  }

  #markFailure(routerId: string, now: number): void {
    const failures = (this.#routerFailures.get(routerId)?.failures ?? 0) + 1;
    this.#routerFailures.set(routerId, { failures, retryAt: now + deviceBackoffMs(failures) });
  }

  #sweep(now: number): void {
    for (const [key, b] of this.#baselines) if (now - b.seenAt > LIVE_BASELINE_TTL_MS) this.#baselines.delete(key);
    for (const [id, at] of this.#lastRunAt) if (now - at > LIVE_BASELINE_TTL_MS) this.#lastRunAt.delete(id);
  }
}

/** Minimal yang dibutuhkan dari klien Valkey untuk menjalankan handler (memudahkan fake di tes). */
export interface LiveBusClient {
  subscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  unsubscribe(channel: string): Promise<unknown>;
}

/** Hubungkan handler ke koneksi subscriber Valkey; mengembalikan fungsi penghenti. */
export async function attachLiveTrafficHandler(handler: LiveTrafficHandler, subscriber: LiveBusClient, log: Logger): Promise<() => Promise<void>> {
  const channel = handler.channel;
  subscriber.on("message", (ch, message) => {
    if (ch === channel) void handler.handle(message);
  });
  try {
    await subscriber.subscribe(channel);
  } catch (error) {
    log.warn("Gagal berlangganan permintaan traffic live (Valkey)", { error });
  }
  return async () => {
    await subscriber.unsubscribe(channel).catch(() => {});
  };
}
