/**
 * Aturan NOC yang murni (tanpa I/O): pengaturan poller, laju traffic dari selisih counter byte,
 * backoff perangkat yang tidak terjangkau, dan pemilihan resolusi data time-series.
 * Dipakai apps/poller (pengumpul data) dan apps/api (endpoint baca NOC).
 */

// ---------------------------------------------------------------------------
// Pengaturan "noc"
// ---------------------------------------------------------------------------

export interface NocSettings {
  /** Poller hanya bekerja bila true. Bawaan false: tidak ada perangkat yang dihubungi. */
  enabled: boolean;
  /** Interval baca status ONU (phase state) via SNMP, detik. */
  onuStateIntervalSec: number;
  /** Interval baca redaman optik ONU via SNMP, detik. */
  opticalIntervalSec: number;
  /** Interval baca sesi PPPoE & traffic dari MikroTik, detik. */
  trafficIntervalSec: number;
  /** Batas waktu satu permintaan SNMP (ms). */
  snmpTimeoutMs: number;
  /** Jumlah perangkat yang boleh di-poll bersamaan. */
  maxConcurrentDevices: number;
  /** Batas grafik traffic live (keputusan owner #103); dibaca API setiap ada permintaan grafik baru. */
  liveCharts: LiveChartSettings;
}

/** Batas grafik traffic live (SSE). Bawaan sama dengan konstanta LIVE_TRAFFIC_* di bawah. */
export interface LiveChartSettings {
  /** Grafik live bersamaan per pengguna. */
  perUser: number;
  /** Grafik live bersamaan di seluruh server. */
  total: number;
  /** Satu grafik live berhenti sendiri setelah sekian menit. */
  durationMinutes: number;
}

/** Rentang yang diizinkan untuk batas grafik live [min, max]. */
export const LIVE_CHART_LIMITS = {
  perUser: [1, 10],
  total: [5, 100],
  durationMinutes: [1, 30],
} as const satisfies Record<keyof LiveChartSettings, readonly [number, number]>;

export const DEFAULT_NOC_SETTINGS: Readonly<NocSettings> = {
  enabled: false,
  onuStateIntervalSec: 60,
  opticalIntervalSec: 300,
  trafficIntervalSec: 300,
  snmpTimeoutMs: 3000,
  maxConcurrentDevices: 2,
  liveCharts: { perUser: 3, total: 30, durationMinutes: 5 },
};

/** Rentang nilai yang diizinkan [min, max] (dipakai skema pengaturan API & poller). */
export const NOC_SETTING_LIMITS = {
  onuStateIntervalSec: [30, 3600],
  opticalIntervalSec: [60, 86_400],
  trafficIntervalSec: [60, 3600],
  snmpTimeoutMs: [500, 30_000],
  maxConcurrentDevices: [1, 16],
} as const satisfies Record<Exclude<keyof NocSettings, "enabled" | "liveCharts">, readonly [number, number]>;

// ---------------------------------------------------------------------------
// Status ONU
// ---------------------------------------------------------------------------

/** Status ONU yang dinormalisasi (sama dengan OnuPhase di @omvi/zte & kolom onu_state_samples.state). */
export const ONU_STATES = ["working", "los", "dying_gasp", "offline", "sync_mib", "logging", "auth_failed", "unknown"] as const;
export type OnuState = (typeof ONU_STATES)[number];

export const ONU_STATE_LABELS: Record<OnuState, string> = {
  working: "Online",
  los: "LOS (putus optik)",
  dying_gasp: "Dying gasp (listrik mati)",
  offline: "Offline",
  sync_mib: "Sinkronisasi",
  logging: "Registrasi",
  auth_failed: "Gagal autentikasi",
  unknown: "Tidak diketahui",
};

export function isOnuState(value: unknown): value is OnuState {
  return typeof value === "string" && (ONU_STATES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Status perangkat di Valkey (ditulis poller, dibaca API)
// ---------------------------------------------------------------------------

export type NocDeviceKind = "olt" | "router";

/** Prefix kunci bawaan di Valkey. */
export const DEFAULT_NOC_KEY_PREFIX = "noc";

/**
 * Kunci Valkey NOC:
 * - `<prefix>:health:<kind>:<id>`  snapshot kesehatan perangkat (uptime, CPU, versi), ber-TTL;
 * - `<prefix>:status:<kind>:<id>`  hasil poll terakhir per perangkat (ok/error + pesan);
 * - `<prefix>:poller`              heartbeat proses poller (aktif/nonaktif, siklus terakhir), ber-TTL.
 * Pub/sub traffic live (API meminta, poller menjawab; lihat LiveTrafficRequest/Sample):
 * - `<prefix>:live:request`        channel permintaan sampel on-demand dari API ke poller;
 * - `<prefix>:live:sample:<subId>` channel jawaban poller untuk satu layanan.
 */
export function nocKeys(prefix: string = DEFAULT_NOC_KEY_PREFIX) {
  return {
    health: (kind: NocDeviceKind, id: string) => `${prefix}:health:${kind}:${id}`,
    status: (kind: NocDeviceKind, id: string) => `${prefix}:status:${kind}:${id}`,
    poller: `${prefix}:poller`,
    counters: (routerId: string) => `${prefix}:counters:${routerId}`,
    liveRequest: `${prefix}:live:request`,
    liveSample: (subscriptionId: string) => `${prefix}:live:sample:${subscriptionId}`,
  };
}

/** Snapshot kesehatan perangkat. Field yang tidak relevan untuk jenis perangkat bernilai null. */
export interface NocDeviceHealth {
  /** Waktu baca (ISO). */
  at: string;
  uptimeSeconds: number | null;
  /** OLT: sysDescr SNMP. */
  description: string | null;
  /** Router: versi RouterOS. */
  version: string | null;
  /** Router: beban CPU (%). */
  cpuLoad: number | null;
  /** Router: memori bebas/total (byte). */
  freeMemory: number | null;
  totalMemory: number | null;
  boardName: string | null;
}

/** Hasil poll terakhir satu perangkat. Pesan error tidak pernah berisi kredensial. */
export interface NocPollStatus {
  status: "ok" | "error";
  /** Ringkasan hasil (ok) atau penyebab gagal (error). */
  message: string;
  /** Waktu selesai (ISO). */
  at: string;
  durationMs: number;
  /** Jumlah gagal berturut-turut (0 bila ok). */
  failures: number;
  /** Bila sedang backoff: waktu percobaan berikutnya (ISO). */
  retryAt: string | null;
  /** Waktu terakhir poll berhasil (ISO), bila pernah. */
  lastOkAt: string | null;
}

/** Heartbeat proses poller. */
export interface NocPollerHeartbeat {
  enabled: boolean;
  at: string;
  startedAt: string;
}

// ---------------------------------------------------------------------------
// Laju traffic dari counter byte
// ---------------------------------------------------------------------------

/** Satu bacaan counter byte interface sesi PPPoE. */
export interface CounterSample {
  /** Identitas sesi (mis. .id di /ppp/active). Sesi baru = interface baru = counter mulai dari nol. */
  sessionId: string;
  rxBytes: number;
  txBytes: number;
  /** Waktu baca (epoch ms). */
  at: number;
}

export type RateSkipReason = "no_previous" | "new_session" | "counter_reset" | "stale" | "no_elapsed";

export type CounterRate =
  | { ok: true; rxBps: number; txBps: number }
  | { ok: false; rxBps: null; txBps: null; reason: RateSkipReason };

/**
 * Laju rata-rata (bit per detik) antara dua bacaan counter. Tidak ada laju (null) bila:
 * belum ada bacaan sebelumnya, sesinya berganti (pelanggan dial ulang), counter turun (router
 * reboot / counter direset), selang waktu <= 0, atau bacaan sebelumnya terlalu lama (> maxGapMs).
 * Pada semua kasus itu bacaan sekarang menjadi patokan baru.
 */
export function counterRate(prev: CounterSample | undefined, curr: CounterSample, maxGapMs: number): CounterRate {
  const skip = (reason: RateSkipReason): CounterRate => ({ ok: false, rxBps: null, txBps: null, reason });
  if (!prev) return skip("no_previous");
  if (prev.sessionId !== curr.sessionId) return skip("new_session");
  const elapsedMs = curr.at - prev.at;
  if (!(elapsedMs > 0)) return skip("no_elapsed");
  if (elapsedMs > maxGapMs) return skip("stale");
  const rx = curr.rxBytes - prev.rxBytes;
  const tx = curr.txBytes - prev.txBytes;
  if (rx < 0 || tx < 0) return skip("counter_reset");
  const seconds = elapsedMs / 1000;
  return { ok: true, rxBps: Math.round((rx * 8) / seconds), txBps: Math.round((tx * 8) / seconds) };
}

/** Nama interface dinamis PPPoE server -> username, mis. "<pppoe-PLG001>" -> "PLG001"; selain itu null. */
export function pppoeUsernameFromInterface(name: string): string | null {
  const m = /^<pppoe-(.+)>$/.exec(name);
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------------------
// Backoff perangkat
// ---------------------------------------------------------------------------

export const DEVICE_BACKOFF_BASE_MS = 30_000;
export const DEVICE_BACKOFF_MAX_MS = 30 * 60_000;

/** Jeda sebelum mencoba lagi perangkat yang gagal `failures` kali berturut-turut (30 dtk, 1, 2, 4 mnt, ... maks 30 mnt). */
export function deviceBackoffMs(failures: number, baseMs = DEVICE_BACKOFF_BASE_MS, maxMs = DEVICE_BACKOFF_MAX_MS): number {
  if (!Number.isFinite(failures) || failures <= 0) return 0;
  return Math.min(maxMs, baseMs * 2 ** Math.min(Math.floor(failures) - 1, 30));
}

// ---------------------------------------------------------------------------
// Resolusi data time-series untuk grafik
// ---------------------------------------------------------------------------

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Rentang <= 2 hari dibaca mentah; lebih dari itu diringkas. */
export const NOC_RAW_MAX_MS = 2 * DAY_MS;
/** Rentang maksimum yang boleh diminta (sesuai retensi agregat traffic ±400 hari). */
export const NOC_MAX_RANGE_MS = 400 * DAY_MS;

export type NocResolution = "raw" | "1h" | "6h" | "1d";

/** Panjang bucket untuk resolusi (untuk time_bucket di SQL). */
export const NOC_BUCKET_INTERVAL: Record<Exclude<NocResolution, "raw">, string> = {
  "1h": "1 hour",
  "6h": "6 hours",
  "1d": "1 day",
};

/** Redaman optik: mentah <= 2 hari, per jam <= 14 hari, per 6 jam <= 90 hari, selebihnya per hari. */
export function opticalResolution(fromMs: number, toMs: number): NocResolution {
  const span = toMs - fromMs;
  if (span <= NOC_RAW_MAX_MS) return "raw";
  if (span <= 14 * DAY_MS) return "1h";
  if (span <= 90 * DAY_MS) return "6h";
  return "1d";
}

/** Traffic: mentah <= 2 hari, selebihnya dari agregat per jam (traffic_hourly). */
export function trafficResolution(fromMs: number, toMs: number): "raw" | "1h" {
  return toMs - fromMs <= NOC_RAW_MAX_MS ? "raw" : "1h";
}

// ---------------------------------------------------------------------------
// Traffic live (SSE): sampel on-demand lewat Valkey pub/sub
// ---------------------------------------------------------------------------

/** Selang antar sampel yang dikirim ke browser (ms). */
export const LIVE_TRAFFIC_INTERVAL_MS = 3000;
/** Satu aliran live berhenti sendiri setelah ini (ms). */
export const LIVE_TRAFFIC_MAX_DURATION_MS = 5 * 60_000;
/** Aliran live bersamaan per pengguna. */
export const LIVE_TRAFFIC_MAX_STREAMS_PER_USER = 3;
/** Aliran live bersamaan di seluruh server (melindungi koneksi Valkey & router). */
export const LIVE_TRAFFIC_MAX_STREAMS_TOTAL = 30;

/** Permintaan API ke poller (publish ke nocKeys().liveRequest). */
export interface LiveTrafficRequest {
  subscriptionId: string;
}

/** Jawaban poller (publish ke nocKeys().liveSample(subscriptionId)). Arah dari sisi pelanggan. */
export interface LiveTrafficSample {
  subscriptionId: string;
  /** Waktu bacaan (ISO). */
  at: string;
  /** Download pelanggan (bps); null = belum ada pembanding (bacaan pertama) / sesi baru. */
  rxBps: number | null;
  /** Upload pelanggan (bps). */
  txBps: number | null;
  online: boolean;
  ipAddress: string | null;
}

export function parseLiveTrafficRequest(raw: string): LiveTrafficRequest | null {
  try {
    const v = JSON.parse(raw) as Partial<LiveTrafficRequest> | null;
    return v && typeof v.subscriptionId === "string" && /^[0-9a-f-]{36}$/i.test(v.subscriptionId) ? { subscriptionId: v.subscriptionId } : null;
  } catch {
    return null;
  }
}

export function parseLiveTrafficSample(raw: string): LiveTrafficSample | null {
  try {
    const v = JSON.parse(raw) as Partial<LiveTrafficSample> | null;
    if (!v || typeof v.subscriptionId !== "string" || typeof v.at !== "string" || typeof v.online !== "boolean") return null;
    const bps = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null);
    return {
      subscriptionId: v.subscriptionId,
      at: v.at,
      rxBps: bps(v.rxBps),
      txBps: bps(v.txBps),
      online: v.online,
      ipAddress: typeof v.ipAddress === "string" ? v.ipAddress : null,
    };
  } catch {
    return null;
  }
}
