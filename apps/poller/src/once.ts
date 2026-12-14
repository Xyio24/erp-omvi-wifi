/**
 * Mode diagnosa "poll sekali": baca setiap perangkat yang TERDAFTAR di database satu kali lalu
 * cetak ringkasannya. Tanpa --write tidak ada yang disimpan (database maupun Valkey); dengan
 * --write hasilnya disimpan seperti poll berkala. Hanya perintah baca (SNMP GET/GETBULK, RouterOS
 * print) yang dikirim. Pengaturan "noc".enabled tidak diperiksa karena dijalankan manual, tetapi
 * batas waktunya tetap mengikuti pengaturan.
 *
 *   corepack pnpm --filter @omvi/poller poll-once [--olt <nama|id>] [--router <nama|id>] [--write]
 */
import type { NocPollStatus } from "@omvi/core";
import type { Db, SecretBox } from "@omvi/db";
import { loadDevices } from "./devices";
import { runOltJob, runRouterRead, runTrafficBuild, type JobContext } from "./jobs";
import { errorText, type SecretRedactor } from "./log";
import type { CounterState, RouterOutcome } from "./traffic";
import { loadNocSettings, loadSnmpOverrides, profileResolver } from "./settings";
import type { NocStore } from "./store";

export interface PollOnceOptions {
  db: Db;
  box: SecretBox;
  redactor: SecretRedactor;
  ctx: Omit<JobContext, "db">;
  /** Dipakai hanya bila write = true. */
  store: NocStore;
  write: boolean;
  oltFilter?: string;
  routerFilter?: string;
  print: (line: string) => void;
}

export interface PollOnceResult {
  ok: boolean;
  olts: number;
  routers: number;
  failures: number;
}

export async function pollOnce(options: PollOnceOptions): Promise<PollOnceResult> {
  const { db, print } = options;
  const ctx: JobContext = { ...options.ctx, db };
  if (!ctx.zteProfile) {
    const { overrides, problem: profileProblem } = await loadSnmpOverrides(db);
    if (profileProblem) print(`! ${profileProblem}`);
    ctx.zteProfile = profileResolver(overrides);
  }
  const now = ctx.now ?? Date.now;
  const { settings, problem } = await loadNocSettings(db);
  if (problem) print(`! ${problem}`);
  if (!settings.enabled) print("Catatan: poller berkala sedang NONAKTIF (Pengaturan > NOC); poll sekali tetap dijalankan.");
  print(options.write ? "Mode: --write (hasil DISIMPAN ke database & Valkey)" : "Mode: dry (hasil TIDAK disimpan)");

  const filters = {
    ...(options.oltFilter !== undefined ? { oltFilter: options.oltFilter } : {}),
    ...(options.routerFilter !== undefined ? { routerFilter: options.routerFilter } : {}),
  };
  const onlyRouters = options.routerFilter !== undefined && options.oltFilter === undefined;
  const onlyOlts = options.oltFilter !== undefined && options.routerFilter === undefined;
  const inventory = await loadDevices(db, options.box, options.redactor, filters);
  const olts = onlyRouters ? [] : inventory.olts;
  const routers = onlyOlts ? [] : inventory.routers;
  for (const p of inventory.problems) print(`- ${p.kind === "olt" ? "OLT" : "Router"} ${p.name}: dilewati (${p.message})`);
  if (olts.length === 0 && routers.length === 0) {
    print("Tidak ada perangkat yang cocok/siap di-poll.");
    // Dengan filter, perangkat yang tidak ditemukan dianggap gagal (salah ketik nama/id)
    return { ok: (options.oltFilter ?? options.routerFilter) === undefined, olts: 0, routers: 0, failures: 0 };
  }

  let failures = 0;
  const status = async (kind: "olt" | "router", id: string, ok: boolean, message: string, started: number) => {
    if (!options.write) return;
    const at = new Date(now()).toISOString();
    const s: NocPollStatus = { status: ok ? "ok" : "error", message, at, durationMs: now() - started, failures: ok ? 0 : 1, retryAt: null, lastOkAt: ok ? at : null };
    await options.store.setStatus(kind, id, s);
  };

  for (const olt of olts) {
    const started = now();
    try {
      const r = await runOltJob(ctx, olt, { state: true, optical: true }, settings, { write: options.write });
      if (options.write) await options.store.setHealth("olt", olt.id, r.health, Math.max(3 * settings.onuStateIntervalSec, 600));
      print(`OLT ${olt.name} (${olt.host}:${olt.port}): OK dalam ${now() - started} ms`);
      print(`  sysDescr: ${r.health.description ?? "-"} | uptime: ${r.health.uptimeSeconds ?? "-"} detik`);
      print(
        `  PON ${r.stats.ponPorts}, ONU terlihat ${r.stats.onusSeen}, terpetakan ${r.stats.mapped}, tanpa layanan ${r.stats.unknownOnus}, ` +
          `layanan tidak terlihat ${r.stats.missingOnus}, OID tak terbaca ${r.stats.unparsedOids}, walk gagal ${r.stats.failedWalks}`,
      );
      print(`  baris status ${r.stateRows.length}, baris redaman ${r.opticalRows.length}${options.write ? " (disimpan)" : ""}`);
      if (r.unknownSample.length) print(`  contoh ONU tanpa layanan: ${r.unknownSample.join(", ")}`);
      for (const e of r.walkErrors) print(`  ! ${e}`);
      if (!r.profile.verified) print("  ! Profil OID SNMP ZTE belum terverifikasi: cocokkan dengan snmpwalk sebelum datanya dipakai.");
      await status("olt", olt.id, true, `${r.stats.mapped} ONU terpetakan (poll sekali)`, started);
    } catch (error) {
      failures++;
      const message = errorText(error, options.redactor);
      print(`OLT ${olt.name} (${olt.host}:${olt.port}): GAGAL - ${message}`);
      await status("olt", olt.id, false, message, started);
    }
  }

  const outcomes: RouterOutcome[] = [];
  for (const router of routers) {
    const started = now();
    try {
      const reading = await runRouterRead(ctx, router);
      outcomes.push({ routerId: router.id, reading });
      if (options.write) await options.store.setHealth("router", router.id, reading.health, Math.max(3 * settings.trafficIntervalSec, 900));
      const h = reading.health;
      print(`Router ${router.name}: OK dalam ${now() - started} ms`);
      print(`  RouterOS ${h.version ?? "-"} | CPU ${h.cpuLoad ?? "-"}% | uptime ${h.uptimeSeconds ?? "-"} detik`);
      print(`  sesi PPPoE online ${reading.sessions.length}, interface PPPoE ${reading.counters.size}`);
      await status("router", router.id, true, `${reading.sessions.length} sesi PPPoE online (poll sekali)`, started);
    } catch (error) {
      failures++;
      outcomes.push({ routerId: router.id, reading: null });
      const message = errorText(error, options.redactor);
      print(`Router ${router.name}: GAGAL - ${message}`);
      await status("router", router.id, false, message, started);
    }
  }

  if (outcomes.some((o) => o.reading)) {
    // Patokan counter: dari Valkey bila --write (melanjutkan poll berkala), selain itu kosong -> bps null
    const counters: CounterState = new Map();
    if (options.write) {
      for (const o of outcomes) {
        const saved = await options.store.loadCounters(o.routerId);
        if (saved) counters.set(o.routerId, saved);
      }
    }
    // Router yang tidak ikut di-poll (filter) dianggap gagal supaya layanannya tidak dicatat offline
    const skipped = onlyOlts || options.routerFilter !== undefined;
    const allOutcomes = skipped ? [...outcomes, { routerId: "(router lain)", reading: null }] : outcomes;
    const built = await runTrafficBuild(ctx, allOutcomes, { counters, lastRouterByUser: new Map() }, settings, {
      write: options.write,
      time: new Date(now()),
    });
    const s = built.stats;
    print(
      `Traffic: online ${s.online}, offline ${s.offline}, tidak pasti ${s.uncertain}, sesi tanpa layanan ${s.unknownSessions}, ` +
        `bps terhitung ${s.rates}${options.write ? `, ${built.written} baris disimpan` : ""}`,
    );
    if (built.unknownSample.length) print(`  contoh sesi tanpa layanan: ${built.unknownSample.join(", ")}`);
    if (options.write) {
      for (const o of outcomes) {
        const saved = counters.get(o.routerId);
        if (o.reading && saved) await options.store.saveCounters(o.routerId, saved, Math.max(3 * settings.trafficIntervalSec, 900));
      }
    }
  }

  return { ok: failures === 0, olts: olts.length, routers: routers.length, failures };
}
