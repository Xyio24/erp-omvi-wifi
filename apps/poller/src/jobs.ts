/**
 * Satu kali poll per perangkat (dipakai layanan berkala dan mode "poll sekali"): buka sesi, baca,
 * petakan ke layanan, lalu (opsional) simpan ke database. Tidak ada perintah tulis ke perangkat.
 */
import type { NocSettings } from "@omvi/core";
import type { Db } from "@omvi/db";
import { getZteSnmpProfile, type ZteSnmpProfile } from "@omvi/zte";
import type { OltTarget, RouterTarget } from "./devices";
import { withDeadline } from "./limiter";
import { insertOpticalRows, insertStateRows, insertTrafficRows, loadOnuMapping, loadTrafficSubscriptions } from "./repo";
import type { RouterReader, RouterReading } from "./router";
import { pollOlt, type OltPollPlan, type OltPollResult } from "./snmp/olt";
import type { SnmpClientFactory } from "./snmp/session";
import { buildTrafficRows, type BuildTrafficResult, type CounterState, type RouterOutcome } from "./traffic";

/** Batas waktu total satu poll perangkat (di luar batas per permintaan SNMP/RouterOS). */
export const DEVICE_DEADLINE_MS = 120_000;
export const ROUTER_CONNECT_TIMEOUT_MS = 10_000;
export const ROUTER_COMMAND_TIMEOUT_MS = 15_000;

export interface JobContext {
  db: Db;
  snmpFactory: SnmpClientFactory;
  routerReader: RouterReader;
  /** Profil SNMP per model OLT (bawaan getZteSnmpProfile). */
  zteProfile?: (model: string) => ZteSnmpProfile;
  deviceDeadlineMs?: number;
  routerConnectTimeoutMs?: number;
  routerCommandTimeoutMs?: number;
  now?: () => number;
}

export interface OltJobResult extends OltPollResult {
  profile: ZteSnmpProfile;
  written: { state: number; optical: number };
}

/** Error saat OLT terjangkau tetapi tidak satu pun tabel ONU bisa dibaca. */
export class OltTablesUnreadableError extends Error {
  override readonly name = "OltTablesUnreadableError";
}

export async function runOltJob(
  ctx: JobContext,
  olt: OltTarget,
  plan: OltPollPlan,
  settings: NocSettings,
  options: { write: boolean },
): Promise<OltJobResult> {
  const now = new Date((ctx.now ?? Date.now)());
  const profile = (ctx.zteProfile ?? getZteSnmpProfile)(olt.model);
  const mapping = await loadOnuMapping(ctx.db, olt.ponPorts);
  const client = ctx.snmpFactory({ host: olt.host, port: olt.port, community: olt.community, timeoutMs: settings.snmpTimeoutMs, retries: 1 });
  let result: OltPollResult;
  try {
    result = await withDeadline(pollOlt(client, olt, mapping, plan, profile, now), ctx.deviceDeadlineMs ?? DEVICE_DEADLINE_MS, () =>
      client.close(),
    );
  } finally {
    client.close();
  }
  const metricsPerPon = (plan.state ? 1 : 0) + (plan.optical ? 3 : 0);
  const totalWalks = olt.ponPorts.length * metricsPerPon;
  if (totalWalks > 0 && result.stats.failedWalks === totalWalks) {
    throw new OltTablesUnreadableError(`Tabel SNMP ONU tidak terbaca: ${result.walkErrors[0] ?? "semua walk gagal"}`);
  }
  const written = { state: 0, optical: 0 };
  if (options.write) {
    written.state = await insertStateRows(ctx.db, result.stateRows);
    written.optical = await insertOpticalRows(ctx.db, result.opticalRows);
  }
  return { ...result, profile, written };
}

export async function runRouterRead(ctx: JobContext, router: RouterTarget): Promise<RouterReading> {
  return withDeadline(
    ctx.routerReader(router, {
      connectTimeoutMs: ctx.routerConnectTimeoutMs ?? ROUTER_CONNECT_TIMEOUT_MS,
      commandTimeoutMs: ctx.routerCommandTimeoutMs ?? ROUTER_COMMAND_TIMEOUT_MS,
      ...(ctx.now ? { now: ctx.now } : {}),
    }),
    ctx.deviceDeadlineMs ?? DEVICE_DEADLINE_MS,
  );
}

/** Bacaan counter lebih lama dari ini tidak dipakai menghitung bps (minimal 15 menit). */
export function trafficMaxGapMs(settings: NocSettings): number {
  return Math.max(3 * settings.trafficIntervalSec * 1000, 15 * 60_000);
}

export async function runTrafficBuild(
  ctx: JobContext,
  outcomes: readonly RouterOutcome[],
  state: { counters: CounterState; lastRouterByUser: Map<string, string> },
  settings: NocSettings,
  options: { write: boolean; time: Date },
): Promise<BuildTrafficResult & { written: number }> {
  const subscriptions = await loadTrafficSubscriptions(ctx.db);
  const built = buildTrafficRows({
    now: options.time,
    subscriptions,
    outcomes,
    counters: state.counters,
    lastRouterByUser: state.lastRouterByUser,
    maxGapMs: trafficMaxGapMs(settings),
  });
  const written = options.write ? await insertTrafficRows(ctx.db, built.rows) : 0;
  return { ...built, written };
}
