/**
 * Menyusun baris traffic_samples dari hasil baca semua router dalam satu siklus.
 *
 * Arah traffic dilihat dari sisi PELANGGAN: rxBps = download pelanggan (= tx-byte interface
 * "<pppoe-USERNAME>" di router), txBps = upload pelanggan (= rx-byte interface).
 *
 * - Sesi online -> online=true + alamat IP; bps dari selisih counter terhadap bacaan sebelumnya
 *   (null untuk sesi baru, counter yang direset, atau bacaan sebelumnya terlalu lama).
 * - Layanan aktif/isolir yang tidak online di router mana pun -> online=false, bps null. Bila ada
 *   router yang gagal dibaca, layanan yang terakhir terlihat di router itu (atau belum pernah
 *   terlihat sama sekali) TIDAK dicatat offline karena statusnya tidak diketahui. Bila belum pernah
 *   terlihat sejak restart, patokan counter tersimpan per router dipakai untuk menentukannya.
 * - Sesi tanpa layanan yang cocok dihitung sebagai "tidak dikenal".
 */
import { counterRate, type CounterSample } from "@omvi/core";
import type { RouterReading } from "./router";

/** Status layanan yang diharapkan bisa tersambung PPPoE (dicatat offline bila tidak online). */
export const TRAFFIC_EXPECTED_STATUSES: ReadonlySet<string> = new Set(["active", "isolated"]);

export interface TrafficSubscription {
  id: string;
  pppoeUsername: string;
  status: string;
}

export interface TrafficRow {
  time: Date;
  subscriptionId: string;
  rxBps: number | null;
  txBps: number | null;
  online: boolean;
  ipAddress: string | null;
}

export interface RouterOutcome {
  routerId: string;
  /** null = router gagal dibaca / sedang backoff pada siklus ini. */
  reading: RouterReading | null;
}

/** Bacaan counter terakhir per router -> username. */
export type CounterState = Map<string, Map<string, CounterSample>>;

export interface TrafficStats {
  online: number;
  offline: number;
  /** Layanan yang tidak dicatat karena router-nya gagal dibaca. */
  uncertain: number;
  /** Sesi PPPoE yang username-nya tidak cocok dengan layanan mana pun. */
  unknownSessions: number;
  /** Username yang online di lebih dari satu router (yang pertama dipakai). */
  duplicateSessions: number;
  rates: number;
  newSessions: number;
  counterResets: number;
}

export interface BuildTrafficInput {
  now: Date;
  subscriptions: readonly TrafficSubscription[];
  outcomes: readonly RouterOutcome[];
  /** Diubah di tempat: bacaan router yang berhasil menggantikan patokan lama. */
  counters: CounterState;
  /** Diubah di tempat: username -> router tempat terakhir terlihat online. */
  lastRouterByUser: Map<string, string>;
  /** Bacaan sebelumnya yang lebih lama dari ini tidak dipakai menghitung bps. */
  maxGapMs: number;
}

export interface BuildTrafficResult {
  rows: TrafficRow[];
  stats: TrafficStats;
  unknownSample: string[];
}

/**
 * Router terakhir sebuah username belum diketahui (mis. poller baru restart): pakai patokan counter
 * yang tersimpan. Username yang ada di patokan router gagal mungkin masih di sana -> tidak pasti.
 * Router gagal tanpa patokan sama sekali tidak bisa disingkirkan -> tetap tidak pasti (konservatif).
 */
function lastSeenOnFailedRouter(username: string, failedRouters: ReadonlySet<string>, counters: CounterState): boolean {
  for (const routerId of failedRouters) {
    const known = counters.get(routerId);
    if (known === undefined || known.has(username)) return true;
  }
  return false;
}

export function buildTrafficRows(input: BuildTrafficInput): BuildTrafficResult {
  const stats: TrafficStats = {
    online: 0,
    offline: 0,
    uncertain: 0,
    unknownSessions: 0,
    duplicateSessions: 0,
    rates: 0,
    newSessions: 0,
    counterResets: 0,
  };
  const unknownSample: string[] = [];
  const byUsername = new Map<string, TrafficSubscription>();
  // Username PPPoE unik untuk layanan yang belum berhenti (indeks subscriptions_pppoe_live)
  for (const s of input.subscriptions) byUsername.set(s.pppoeUsername, s);

  const rows: TrafficRow[] = [];
  const onlineSubs = new Set<string>();
  const failedRouters = new Set<string>();

  for (const outcome of input.outcomes) {
    const reading = outcome.reading;
    if (!reading) {
      failedRouters.add(outcome.routerId);
      continue;
    }
    const previous = input.counters.get(outcome.routerId) ?? new Map<string, CounterSample>();
    const next = new Map<string, CounterSample>();

    for (const session of reading.sessions) {
      const counter = reading.counters.get(session.username);
      const sample: CounterSample | undefined = counter
        ? { sessionId: session.sessionId, rxBytes: counter.rxBytes, txBytes: counter.txBytes, at: reading.at }
        : undefined;
      if (sample && !next.has(session.username)) next.set(session.username, sample);

      const sub = byUsername.get(session.username);
      if (!sub) {
        stats.unknownSessions++;
        if (unknownSample.length < 10) unknownSample.push(session.username);
        continue;
      }
      if (onlineSubs.has(sub.id)) {
        stats.duplicateSessions++;
        continue;
      }
      onlineSubs.add(sub.id);
      input.lastRouterByUser.set(session.username, outcome.routerId);

      let rxBps: number | null = null;
      let txBps: number | null = null;
      if (sample) {
        const rate = counterRate(previous.get(session.username), sample, input.maxGapMs);
        if (rate.ok) {
          // Interface di router: rx = dari pelanggan (upload), tx = ke pelanggan (download)
          rxBps = rate.txBps;
          txBps = rate.rxBps;
          stats.rates++;
        } else if (rate.reason === "counter_reset") stats.counterResets++;
        else if (rate.reason === "no_previous" || rate.reason === "new_session") stats.newSessions++;
      }
      rows.push({ time: input.now, subscriptionId: sub.id, rxBps, txBps, online: true, ipAddress: session.address });
      stats.online++;
    }
    input.counters.set(outcome.routerId, next);
  }

  for (const sub of input.subscriptions) {
    if (onlineSubs.has(sub.id) || !TRAFFIC_EXPECTED_STATUSES.has(sub.status)) continue;
    if (failedRouters.size > 0) {
      const last = input.lastRouterByUser.get(sub.pppoeUsername);
      const uncertain =
        last !== undefined ? failedRouters.has(last) : lastSeenOnFailedRouter(sub.pppoeUsername, failedRouters, input.counters);
      if (uncertain) {
        stats.uncertain++;
        continue;
      }
    }
    rows.push({ time: input.now, subscriptionId: sub.id, rxBps: null, txBps: null, online: false, ipAddress: null });
    stats.offline++;
  }

  return { rows, stats, unknownSample };
}
