/**
 * Layanan poller berkala. Setiap tick (bawaan 5 detik):
 *  1. baca pengaturan "noc" (di-cache 30 detik). Nonaktif -> diam (dicatat sekali), tidak ada
 *     perangkat yang dihubungi;
 *  2. baca daftar perangkat (di-cache 60 detik);
 *  3. OLT yang jatuh tempo (status ONU / redaman) dan tidak sedang backoff -> dijadwalkan;
 *  4. siklus traffic (semua router sekaligus) bila jatuh tempo.
 * Jumlah perangkat yang di-poll bersamaan dibatasi maxConcurrentDevices. Perangkat yang gagal
 * dicoba lagi dengan backoff eksponensial (30 detik ... 30 menit). Hasil per perangkat & snapshot
 * kesehatan ditulis ke Valkey untuk halaman NOC.
 */
import { DEFAULT_NOC_SETTINGS, deviceBackoffMs, type NocDeviceKind, type NocPollStatus, type NocSettings } from "@omvi/core";
import type { Db, SecretBox } from "@omvi/db";
import type { ZteSnmpProfile } from "@omvi/zte";
import { loadDevices, type DeviceInventory, type OltTarget, type RouterTarget } from "./devices";
import { runOltJob, runRouterRead, runTrafficBuild, type JobContext } from "./jobs";
import { Limiter } from "./limiter";
import { errorText, type Logger, type SecretRedactor } from "./log";
import { readRouter, type RouterReader } from "./router";
import { loadNocSettings, loadSnmpOverrides, profileResolver, type LoadedNocSettings } from "./settings";
import { createNetSnmpClient, type SnmpClientFactory } from "./snmp/session";
import type { NocStore } from "./store";
import type { CounterState, RouterOutcome } from "./traffic";

export interface PollerServiceOptions {
  db: Db;
  box: SecretBox;
  store: NocStore;
  log: Logger;
  redactor: SecretRedactor;
  now?: () => number;
  snmpFactory?: SnmpClientFactory;
  routerReader?: RouterReader;
  zteProfile?: (model: string) => ZteSnmpProfile;
  tickMs?: number;
  settingsRefreshMs?: number;
  devicesRefreshMs?: number;
  deviceDeadlineMs?: number;
  routerConnectTimeoutMs?: number;
  routerCommandTimeoutMs?: number;
  /** Dipanggil setiap tick (file heartbeat health check container). */
  onBeat?: () => void;
}

interface DeviceState {
  running: boolean;
  failures: number;
  retryAt: number;
  lastOkAt: string | null;
  nextStateAt: number;
  nextOpticalAt: number;
}

export interface TickSummary {
  enabled: boolean;
  launchedOlts: string[];
  trafficLaunched: boolean;
}

const iso = (ms: number) => new Date(ms).toISOString();

export class PollerService {
  readonly #o: PollerServiceOptions;
  readonly #now: () => number;
  readonly #tickMs: number;
  readonly #ctx: JobContext;
  readonly #limiter: Limiter;
  readonly #inflight = new Set<Promise<void>>();
  readonly #devices = new Map<string, DeviceState>();
  readonly #counters: CounterState = new Map();
  readonly #countersLoaded = new Set<string>();
  readonly #lastRouterByUser = new Map<string, string>();
  readonly #startedAt: string;
  #settings: LoadedNocSettings | undefined;
  #settingsAt = Number.NEGATIVE_INFINITY;
  #inventory: DeviceInventory | undefined;
  #inventoryAt = Number.NEGATIVE_INFINITY;
  #problemsLogged = "";
  #profileProblem: string | undefined;
  #announced: boolean | undefined;
  #nextTrafficAt = 0;
  #trafficRunning = false;
  #timer: NodeJS.Timeout | undefined;
  #stopping = false;
  readonly #warnedUnverified = new Set<string>();
  /** Jumlah ONU/sesi tidak dikenal terakhir per perangkat: peringatan hanya saat jumlahnya berubah. */
  readonly #lastUnknown = new Map<string, number>();

  constructor(options: PollerServiceOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#tickMs = options.tickMs ?? 5000;
    this.#startedAt = iso(this.#now());
    this.#ctx = {
      db: options.db,
      snmpFactory: options.snmpFactory ?? createNetSnmpClient,
      routerReader: options.routerReader ?? readRouter,
      ...(options.zteProfile ? { zteProfile: options.zteProfile } : {}),
      ...(options.deviceDeadlineMs ? { deviceDeadlineMs: options.deviceDeadlineMs } : {}),
      ...(options.routerConnectTimeoutMs ? { routerConnectTimeoutMs: options.routerConnectTimeoutMs } : {}),
      ...(options.routerCommandTimeoutMs ? { routerCommandTimeoutMs: options.routerCommandTimeoutMs } : {}),
      now: this.#now,
    };
    this.#limiter = new Limiter(() => this.#settings?.settings.maxConcurrentDevices ?? 1);
  }

  /** Jalankan loop tick sampai stop(). */
  start(): void {
    const loop = async () => {
      try {
        await this.tick();
      } catch (error) {
        this.#o.log.error("Tick poller gagal", { error });
      }
      if (!this.#stopping) this.#timer = setTimeout(loop, this.#tickMs);
    };
    void loop();
  }

  /** Pengaturan NOC terkini (cache 30 detik); dipakai handler traffic live. */
  async currentSettings(): Promise<NocSettings> {
    return (await this.#getSettings(this.#now())).settings;
  }

  /** Daftar perangkat terkini (cache 60 detik); dipakai handler traffic live. */
  currentInventory(): Promise<DeviceInventory> {
    return this.#getInventory(this.#now());
  }

  /** Hentikan penjadwalan lalu tunggu poll yang sedang berjalan selesai (maks. `timeoutMs`). */
  async stop(timeoutMs = 25_000): Promise<void> {
    this.#stopping = true;
    clearTimeout(this.#timer);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.idle(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
  }

  /** Tunggu semua poll yang sedang berjalan selesai (untuk tes & shutdown). */
  async idle(): Promise<void> {
    while (this.#inflight.size > 0) await Promise.allSettled([...this.#inflight]);
  }

  /** Satu langkah penjadwalan. Poll dijalankan di latar; pakai idle() untuk menunggunya. */
  async tick(): Promise<TickSummary> {
    const summary: TickSummary = { enabled: false, launchedOlts: [], trafficLaunched: false };
    if (this.#stopping) return summary;
    const now = this.#now();
    this.#o.onBeat?.();

    const loaded = await this.#getSettings(now);
    const { settings } = loaded;
    summary.enabled = settings.enabled;
    await this.#o.store.heartbeat(
      { enabled: settings.enabled, at: iso(now), startedAt: this.#startedAt },
      Math.max(60, (3 * this.#tickMs) / 1000),
    );

    if (!settings.enabled) {
      if (this.#announced !== false) {
        this.#o.log.info(loaded.problem ?? "Poller NOC nonaktif (Pengaturan > NOC); tidak ada perangkat yang dihubungi");
        this.#announced = false;
      }
      return summary;
    }
    if (this.#announced !== true) {
      this.#o.log.info("Poller NOC aktif", {
        onuStateIntervalSec: settings.onuStateIntervalSec,
        opticalIntervalSec: settings.opticalIntervalSec,
        trafficIntervalSec: settings.trafficIntervalSec,
        maxConcurrentDevices: settings.maxConcurrentDevices,
      });
      // Baru diaktifkan: semua perangkat langsung jatuh tempo
      for (const st of this.#devices.values()) {
        st.nextStateAt = 0;
        st.nextOpticalAt = 0;
      }
      this.#nextTrafficAt = 0;
      this.#announced = true;
    }

    const inventory = await this.#getInventory(now);
    for (const olt of inventory.olts) {
      if (this.#maybeLaunchOlt(olt, settings, now)) summary.launchedOlts.push(olt.name);
    }
    if (inventory.routers.length > 0 && !this.#trafficRunning && now >= this.#nextTrafficAt) {
      this.#nextTrafficAt = now + settings.trafficIntervalSec * 1000;
      this.#trafficRunning = true;
      summary.trafficLaunched = true;
      this.#track(this.#trafficCycle(inventory.routers, settings).finally(() => (this.#trafficRunning = false)));
    }
    return summary;
  }

  // ---------------------------------------------------------------------------

  async #getSettings(now: number): Promise<LoadedNocSettings> {
    if (!this.#settings || now - this.#settingsAt >= (this.#o.settingsRefreshMs ?? 30_000)) {
      try {
        this.#settings = await loadNocSettings(this.#o.db);
        this.#settingsAt = now;
        await this.#refreshProfiles();
      } catch (error) {
        this.#o.log.error("Gagal membaca pengaturan NOC", { error });
        // Tanpa pengaturan yang terbaca, jangan menghubungi perangkat
        if (!this.#settings) return { settings: { ...DEFAULT_NOC_SETTINGS, enabled: false } };
      }
    }
    return this.#settings!;
  }

  /** Override profil OID SNMP (pengaturan "noc_snmp_profile"); dilewati bila profil disuntik lewat opsi (tes). */
  async #refreshProfiles(): Promise<void> {
    if (this.#o.zteProfile) return;
    try {
      const { overrides, problem } = await loadSnmpOverrides(this.#o.db);
      if (problem !== this.#profileProblem) {
        this.#profileProblem = problem;
        if (problem) this.#o.log.warn(problem);
      }
      this.#ctx.zteProfile = profileResolver(overrides);
    } catch (error) {
      this.#o.log.error("Gagal membaca override profil SNMP", { error });
    }
  }

  async #getInventory(now: number): Promise<DeviceInventory> {
    if (!this.#inventory || now - this.#inventoryAt >= (this.#o.devicesRefreshMs ?? 60_000)) {
      this.#inventory = await loadDevices(this.#o.db, this.#o.box, this.#o.redactor);
      this.#inventoryAt = now;
      const problems = JSON.stringify(this.#inventory.problems);
      if (problems !== this.#problemsLogged) {
        this.#problemsLogged = problems;
        for (const p of this.#inventory.problems) {
          this.#o.log.warn("Perangkat dilewati", { kind: p.kind, device: p.name, reason: p.message });
          await this.#o.store.setStatus(p.kind, p.id, {
            status: "error",
            message: p.message,
            at: iso(now),
            durationMs: 0,
            failures: 0,
            retryAt: null,
            lastOkAt: null,
          });
        }
        this.#o.log.info("Daftar perangkat NOC", { olts: this.#inventory.olts.length, routers: this.#inventory.routers.length });
      }
    }
    return this.#inventory;
  }

  #unknownChanged(key: string, count: number): boolean {
    const changed = this.#lastUnknown.get(key) !== count;
    this.#lastUnknown.set(key, count);
    return changed;
  }

  #state(kind: NocDeviceKind, id: string): DeviceState {
    const key = `${kind}:${id}`;
    let st = this.#devices.get(key);
    if (!st) {
      st = { running: false, failures: 0, retryAt: 0, lastOkAt: null, nextStateAt: 0, nextOpticalAt: 0 };
      this.#devices.set(key, st);
    }
    return st;
  }

  #track(p: Promise<void>): void {
    const tracked = p.catch((error) => this.#o.log.error("Pekerjaan poller gagal", { error }));
    this.#inflight.add(tracked);
    void tracked.finally(() => this.#inflight.delete(tracked));
  }

  #maybeLaunchOlt(olt: OltTarget, settings: NocSettings, now: number): boolean {
    const st = this.#state("olt", olt.id);
    if (st.running || now < st.retryAt) return false;
    const plan = { state: now >= st.nextStateAt, optical: now >= st.nextOpticalAt };
    if (!plan.state && !plan.optical) return false;
    if (plan.state) st.nextStateAt = now + settings.onuStateIntervalSec * 1000;
    if (plan.optical) st.nextOpticalAt = now + settings.opticalIntervalSec * 1000;
    st.running = true;
    this.#track(
      this.#limiter
        .run(() => this.#pollOlt(olt, plan, settings, st))
        .finally(() => {
          st.running = false;
        }),
    );
    return true;
  }

  async #recordFailure(kind: NocDeviceKind, id: string, st: DeviceState, started: number, error: unknown): Promise<string> {
    const end = this.#now();
    st.failures++;
    const backoff = deviceBackoffMs(st.failures);
    st.retryAt = end + backoff;
    const message = errorText(error, this.#o.redactor);
    await this.#o.store.setStatus(kind, id, {
      status: "error",
      message,
      at: iso(end),
      durationMs: end - started,
      failures: st.failures,
      retryAt: iso(st.retryAt),
      lastOkAt: st.lastOkAt,
    });
    return message;
  }

  async #recordSuccess(kind: NocDeviceKind, id: string, st: DeviceState, started: number, message: string): Promise<void> {
    const end = this.#now();
    st.failures = 0;
    st.retryAt = 0;
    st.lastOkAt = iso(end);
    const status: NocPollStatus = { status: "ok", message, at: iso(end), durationMs: end - started, failures: 0, retryAt: null, lastOkAt: st.lastOkAt };
    await this.#o.store.setStatus(kind, id, status);
  }

  async #pollOlt(olt: OltTarget, plan: { state: boolean; optical: boolean }, settings: NocSettings, st: DeviceState): Promise<void> {
    const started = this.#now();
    const log = this.#o.log.child({ kind: "olt", device: olt.name });
    try {
      const r = await runOltJob(this.#ctx, olt, plan, settings, { write: true });
      await this.#o.store.setHealth("olt", olt.id, r.health, Math.max(3 * settings.onuStateIntervalSec, 600));
      const parts = [`${r.stats.mapped} ONU terpetakan`];
      if (plan.state) parts.push(`${r.written.state} status`);
      if (plan.optical) parts.push(`${r.written.optical} redaman`);
      if (r.stats.unknownOnus) parts.push(`${r.stats.unknownOnus} ONU tanpa layanan`);
      if (r.stats.missingOnus) parts.push(`${r.stats.missingOnus} layanan tidak terlihat di OLT`);
      if (r.stats.failedWalks) parts.push(`${r.stats.failedWalks} walk gagal`);
      if (!r.profile.verified) parts.push("OID belum terverifikasi");
      await this.#recordSuccess("olt", olt.id, st, started, parts.join(", "));
      log.info("Poll OLT selesai", { plan, durationMs: this.#now() - started, ...r.stats, written: r.written });
      if (this.#unknownChanged(`olt:${olt.id}`, r.stats.unknownOnus) && r.stats.unknownOnus > 0) {
        log.warn("ONU tanpa layanan terdeteksi", { count: r.stats.unknownOnus, sample: r.unknownSample });
      }
      if (r.walkErrors.length > 0) log.warn("Sebagian walk SNMP gagal", { errors: r.walkErrors });
      if (!r.profile.verified && !this.#warnedUnverified.has(olt.id)) {
        this.#warnedUnverified.add(olt.id);
        log.warn("Profil OID SNMP ZTE belum terverifikasi dengan OLT asli; cocokkan dengan snmpwalk sebelum data dipakai", {
          model: r.profile.model,
        });
      }
    } catch (error) {
      const message = await this.#recordFailure("olt", olt.id, st, started, error);
      log.warn("Poll OLT gagal", { error: message, failures: st.failures, retryInSec: Math.round((st.retryAt - this.#now()) / 1000) });
    }
  }

  async #trafficCycle(routers: readonly RouterTarget[], settings: NocSettings): Promise<void> {
    const time = new Date(this.#now());
    const outcomes: RouterOutcome[] = await Promise.all(
      routers.map(async (router): Promise<RouterOutcome> => {
        const st = this.#state("router", router.id);
        // Patokan counter dimuat sebelum cek backoff: router gagal tetap punya riwayat username-nya
        if (!this.#countersLoaded.has(router.id)) {
          try {
            const saved = await this.#o.store.loadCounters(router.id);
            if (saved && !this.#counters.has(router.id)) this.#counters.set(router.id, saved);
            this.#countersLoaded.add(router.id);
          } catch (error) {
            this.#o.log.warn("Patokan counter router gagal dimuat", { device: router.name, error: errorText(error, this.#o.redactor) });
          }
        }
        // Router yang sedang backoff dianggap gagal pada siklus ini (layanannya tidak dicatat offline)
        if (time.getTime() < st.retryAt) return { routerId: router.id, reading: null };
        return this.#limiter.run(async () => {
          const started = this.#now();
          const log = this.#o.log.child({ kind: "router", device: router.name });
          try {
            const reading = await runRouterRead(this.#ctx, router);
            await this.#o.store.setHealth("router", router.id, reading.health, Math.max(3 * settings.trafficIntervalSec, 900));
            await this.#recordSuccess("router", router.id, st, started, `${reading.sessions.length} sesi PPPoE online`);
            log.info("Baca router selesai", { sessions: reading.sessions.length, durationMs: this.#now() - started });
            return { routerId: router.id, reading };
          } catch (error) {
            const message = await this.#recordFailure("router", router.id, st, started, error);
            log.warn("Baca router gagal", { error: message, failures: st.failures, retryInSec: Math.round((st.retryAt - this.#now()) / 1000) });
            return { routerId: router.id, reading: null };
          }
        });
      }),
    );

    if (outcomes.every((o) => o.reading === null)) return;
    try {
      const built = await runTrafficBuild(
        this.#ctx,
        outcomes,
        { counters: this.#counters, lastRouterByUser: this.#lastRouterByUser },
        settings,
        { write: true, time },
      );
      const ttl = Math.max(3 * settings.trafficIntervalSec, 900);
      for (const o of outcomes) {
        const saved = this.#counters.get(o.routerId);
        if (o.reading && saved) await this.#o.store.saveCounters(o.routerId, saved, ttl);
      }
      this.#o.log.info("Siklus traffic selesai", { written: built.written, ...built.stats });
      if (this.#unknownChanged("traffic", built.stats.unknownSessions) && built.stats.unknownSessions > 0) {
        this.#o.log.warn("Sesi PPPoE tanpa layanan terdeteksi", { count: built.stats.unknownSessions, sample: built.unknownSample });
      }
    } catch (error) {
      this.#o.log.error("Gagal menyimpan traffic", { error: errorText(error, this.#o.redactor) });
    }
  }
}
