/**
 * Traffic live per layanan untuk SSE (GET /api/noc/subscriptions/:id/traffic/live).
 * API TIDAK PERNAH menghubungi perangkat: dua sumber data saja.
 * - StoredSource : sampel terbaru di traffic_samples (diisi poller berkala);
 * - PollerSource : meminta poller membaca router sekarang lewat Valkey pub/sub (channel
 *                  nocKeys().liveRequest -> nocKeys().liveSample(id)); bila poller tidak menjawab,
 *                  jatuh kembali ke sampel tersimpan dan memberi tahu klien.
 * Pembatas: durasi maksimum, jumlah aliran bersamaan per pengguna & total.
 */
import {
  DEFAULT_NOC_SETTINGS,
  LIVE_TRAFFIC_INTERVAL_MS,
  nocKeys,
  type LiveChartSettings,
  parseLiveTrafficSample,
  type LiveTrafficSample,
} from "@omvi/core";
import { sql } from "@omvi/db";
import { db } from "../db";
import { env } from "../env";
import { getSettingOrDefault } from "../routes/settings";
import { valkey, valkeySubscriber } from "./noc-status";

/** Satu titik yang dikirim ke browser. Arah dari sisi pelanggan: rxBps = download, txBps = upload. */
export interface LiveSample {
  time: string;
  rxBps: number | null;
  txBps: number | null;
  online: boolean;
  ipAddress: string | null;
  /** live = dibaca poller sekarang; stored = sampel terbaru di database (bisa sudah beberapa menit). */
  source: "live" | "stored";
}

export interface LiveSourceHandlers {
  onSample(sample: LiveSample): void;
  /** Pesan informasi untuk pengguna (mis. poller tidak menjawab). */
  onNotice(message: string): void;
}

export interface LiveSource {
  /** Mulai mengalirkan sampel; mengembalikan fungsi penghenti (idempoten). */
  start(subscriptionId: string, handlers: LiveSourceHandlers): () => void;
}

export interface LiveTrafficConfig {
  intervalMs: number;
  /** null = ikut pengaturan noc.liveCharts (Pengaturan > Poller NOC); angka = penimpa tetap (hanya tes). */
  maxDurationMs: number | null;
  maxPerUser: number | null;
  maxTotal: number | null;
}

/** Dapat diubah tes (interval/durasi kecil). Batas aliran & durasi normalnya dari pengaturan (keputusan #103). */
export const liveTrafficConfig: LiveTrafficConfig = {
  intervalMs: LIVE_TRAFFIC_INTERVAL_MS,
  maxDurationMs: null,
  maxPerUser: null,
  maxTotal: null,
};

export interface EffectiveLiveTrafficConfig {
  intervalMs: number;
  maxDurationMs: number;
  maxPerUser: number;
  maxTotal: number;
}

/**
 * Batas efektif untuk grafik live yang baru dibuka: dari pengaturan "noc".liveCharts (dibaca ulang setiap
 * permintaan, jadi perubahan berlaku tanpa restart). Nilai rusak/belum ada -> bawaan.
 */
export async function resolveLiveTrafficConfig(
  readLimits: () => Promise<LiveChartSettings> = async () => (await getSettingOrDefault("noc", { ...DEFAULT_NOC_SETTINGS })).liveCharts,
): Promise<EffectiveLiveTrafficConfig> {
  let limits: LiveChartSettings;
  try {
    limits = await readLimits();
  } catch {
    limits = DEFAULT_NOC_SETTINGS.liveCharts;
  }
  const cfg = liveTrafficConfig;
  return {
    intervalMs: cfg.intervalMs,
    maxDurationMs: cfg.maxDurationMs ?? limits.durationMinutes * 60_000,
    maxPerUser: cfg.maxPerUser ?? limits.perUser,
    maxTotal: cfg.maxTotal ?? limits.total,
  };
}

// ---------------------------------------------------------------------------
// Pembatas aliran bersamaan
// ---------------------------------------------------------------------------

export class StreamLimiter {
  readonly #perUser = new Map<string, number>();
  #total = 0;

  /** Ambil slot; null bila batas tercapai. Pemanggil wajib memanggil release() sekali. */
  acquire(userId: string, maxPerUser: number, maxTotal: number): { release(): void } | { error: "user" | "total" } {
    const mine = this.#perUser.get(userId) ?? 0;
    if (mine >= maxPerUser) return { error: "user" };
    if (this.#total >= maxTotal) return { error: "total" };
    this.#perUser.set(userId, mine + 1);
    this.#total++;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        const n = (this.#perUser.get(userId) ?? 1) - 1;
        if (n <= 0) this.#perUser.delete(userId);
        else this.#perUser.set(userId, n);
        this.#total--;
      },
    };
  }

  get total(): number {
    return this.#total;
  }
  countFor(userId: string): number {
    return this.#perUser.get(userId) ?? 0;
  }
}

export const liveStreamLimiter = new StreamLimiter();

// ---------------------------------------------------------------------------
// Sumber: sampel tersimpan
// ---------------------------------------------------------------------------

export async function readLatestStoredSample(subscriptionId: string): Promise<LiveSample | null> {
  const { rows } = await db.execute<{ time: string; rx: number | null; tx: number | null; online: boolean; ip: string | null }>(sql`
    select time, rx_bps::float8 as rx, tx_bps::float8 as tx, online, ip_address as ip
    from traffic_samples where subscription_id = ${subscriptionId}
    order by time desc limit 1`);
  const r = rows[0];
  if (!r) return null;
  return {
    time: new Date(r.time).toISOString(),
    rxBps: r.rx === null ? null : Number(r.rx),
    txBps: r.tx === null ? null : Number(r.tx),
    online: r.online,
    ipAddress: r.ip,
    source: "stored",
  };
}

export function createStoredSource(
  intervalMs: () => number = () => liveTrafficConfig.intervalMs,
  read: (subscriptionId: string) => Promise<LiveSample | null> = readLatestStoredSample,
): LiveSource {
  return {
    start(subscriptionId, handlers) {
      let stopped = false;
      let lastTime = "";
      let noticed = false;
      let timer: NodeJS.Timeout | undefined;
      const tick = async () => {
        try {
          const s = await read(subscriptionId);
          if (stopped) return;
          if (s && s.time !== lastTime) {
            lastTime = s.time;
            handlers.onSample(s);
          } else if (!s && !noticed) {
            noticed = true;
            handlers.onNotice("Belum ada data traffic untuk layanan ini.");
          }
        } catch {
          // Gangguan database sesaat: coba lagi di tick berikutnya
        }
        if (!stopped) timer = setTimeout(() => void tick(), intervalMs());
      };
      void tick();
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Sumber: poller on-demand lewat pub/sub
// ---------------------------------------------------------------------------

/** Kontrak minimal pub/sub (Valkey sungguhan di produksi, fake di tes). */
export interface LiveBus {
  publish(channel: string, message: string): Promise<void>;
  /** Berlangganan channel; mengembalikan fungsi berhenti berlangganan. */
  subscribe(channel: string, handler: (message: string) => void): Promise<() => void>;
}

/** Bus Valkey: satu koneksi subscriber dibagi semua aliran (satu berlangganan per channel). */
export function createValkeyLiveBus(): LiveBus {
  const handlers = new Map<string, Set<(message: string) => void>>();
  let wired = false;
  const wire = () => {
    if (wired) return;
    wired = true;
    valkeySubscriber().on("message", (channel: string, message: string) => {
      for (const h of handlers.get(channel) ?? []) h(message);
    });
  };
  return {
    async publish(channel, message) {
      await valkey().publish(channel, message);
    },
    async subscribe(channel, handler) {
      wire();
      let set = handlers.get(channel);
      if (!set) {
        set = new Set();
        handlers.set(channel, set);
        await valkeySubscriber().subscribe(channel);
      }
      set.add(handler);
      return () => {
        const s = handlers.get(channel);
        if (!s) return;
        s.delete(handler);
        if (s.size === 0) {
          handlers.delete(channel);
          valkeySubscriber().unsubscribe(channel).catch(() => {});
        }
      };
    },
  };
}

export interface PollerSourceOptions {
  bus: LiveBus;
  keyPrefix?: string;
  intervalMs?: () => number;
  /** Cadangan bila poller diam. */
  fallback?: (subscriptionId: string) => Promise<LiveSample | null>;
}

export function createPollerSource(options: PollerSourceOptions): LiveSource {
  const keys = nocKeys(options.keyPrefix ?? env.NOC_KEY_PREFIX);
  const interval = options.intervalMs ?? (() => liveTrafficConfig.intervalMs);
  const fallback = options.fallback ?? readLatestStoredSample;
  return {
    start(subscriptionId, handlers) {
      let stopped = false;
      let unsubscribe: (() => void) | undefined;
      let timer: NodeJS.Timeout | undefined;
      let lastLiveAt = 0;
      let lastStoredTime = "";
      let silentTicks = 0;
      let warned = false;

      const onMessage = (raw: string) => {
        const m: LiveTrafficSample | null = parseLiveTrafficSample(raw);
        if (!m || m.subscriptionId !== subscriptionId || stopped) return;
        lastLiveAt = Date.now();
        silentTicks = 0;
        handlers.onSample({ time: m.at, rxBps: m.rxBps, txBps: m.txBps, online: m.online, ipAddress: m.ipAddress, source: "live" });
      };

      const tick = async () => {
        if (stopped) return;
        const waitedMs = Date.now() - lastLiveAt;
        // Tick pertama tidak menilai (belum ada permintaan); selanjutnya: tak ada jawaban -> cadangan tersimpan
        if (silentTicks > 0 && waitedMs >= interval() * 1.5) {
          if (silentTicks >= 2 && !warned) {
            warned = true;
            handlers.onNotice("Poller tidak menjawab; menampilkan sampel tersimpan terakhir.");
          }
          try {
            const s = await fallback(subscriptionId);
            if (s && s.time !== lastStoredTime && !stopped) {
              lastStoredTime = s.time;
              handlers.onSample(s);
            }
          } catch {
            // abaikan; coba lagi tick berikutnya
          }
        }
        try {
          await options.bus.publish(keys.liveRequest, JSON.stringify({ subscriptionId }));
        } catch {
          if (!warned) {
            warned = true;
            handlers.onNotice("Valkey tidak dapat dihubungi; permintaan ke poller gagal.");
          }
        }
        silentTicks++;
        if (!stopped) timer = setTimeout(() => void tick(), interval());
      };

      options.bus
        .subscribe(keys.liveSample(subscriptionId), onMessage)
        .then((off) => {
          if (stopped) off();
          else {
            unsubscribe = off;
            void tick();
          }
        })
        .catch(() => {
          if (stopped) return;
          handlers.onNotice("Valkey tidak dapat dihubungi; menampilkan sampel tersimpan.");
          // Tanpa pub/sub tetap berguna: pakai sumber tersimpan
          const stored = createStoredSource(interval, fallback).start(subscriptionId, handlers);
          unsubscribe = stored;
        });

      return () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        unsubscribe?.();
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Pemilihan sumber (dapat disuntik tes)
// ---------------------------------------------------------------------------

let injected: ((live: boolean) => LiveSource) | null = null;

/** Hanya untuk tes: ganti pembuat sumber (null = bawaan). */
export function setLiveSourceFactory(factory: ((live: boolean) => LiveSource) | null): void {
  injected = factory;
}

let defaultBus: LiveBus | undefined;

/** live = true: mode poller (noc.enabled + router terkonfigurasi); false: sampel tersimpan saja. */
export function liveSourceFor(live: boolean): LiveSource {
  if (injected) return injected(live);
  if (!live) return createStoredSource();
  defaultBus ??= createValkeyLiveBus();
  return createPollerSource({ bus: defaultBus });
}
