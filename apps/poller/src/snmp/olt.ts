/**
 * Pengumpul data OLT ZTE lewat SNMP: phase state & redaman optik per ONU, plus snapshot kesehatan.
 *
 * Walk dilakukan per port PON yang terdaftar di database (subtree <tabel>.<ifIndex PON>), sehingga
 * PON yang gagal dibaca tidak menggagalkan PON lain. OID hasil walk didekode lewat @omvi/zte
 * (ifIndex -> shelf/slot/port + nomor ONU) lalu dicocokkan ke layanan lewat (pon_port, onu_index).
 * ONU yang tidak punya layanan dihitung sebagai "tidak dikenal" dan hanya dicatat di log.
 *
 * PERLU VERIFIKASI: peta OID ZTE (getZteSnmpProfile) belum dicocokkan dengan OLT asli.
 */
import type { NocDeviceHealth, OnuState } from "@omvi/core";
import {
  convertOpticalPower,
  convertPhaseState,
  encodePonIfIndex,
  parseOnuMetricOid,
  type OnuMetricName,
  type ZteSnmpProfile,
} from "@omvi/zte";
import type { OltTarget, PonPortRef } from "../devices";
import type { SnmpClient, SnmpValue } from "./session";

export const SYS_DESCR_OID = "1.3.6.1.2.1.1.1.0";
export const SYS_UPTIME_OID = "1.3.6.1.2.1.1.3.0";

export interface OltPollPlan {
  state: boolean;
  optical: boolean;
}

export interface OnuStateRow {
  time: Date;
  subscriptionId: string;
  state: OnuState;
}

export interface OnuOpticalRow {
  time: Date;
  subscriptionId: string;
  onuRxDbm: number | null;
  onuTxDbm: number | null;
  oltRxDbm: number | null;
}

export interface OltPollStats {
  ponPorts: number;
  /** ONU yang terlihat di OLT (status atau redaman). */
  onusSeen: number;
  /** ONU yang terpetakan ke layanan. */
  mapped: number;
  /** ONU di OLT tanpa layanan yang cocok (pon_port + onu_index). */
  unknownOnus: number;
  /** Layanan yang punya pon_port + onu_index tetapi ONU-nya tidak terlihat di OLT. */
  missingOnus: number;
  /** OID hasil walk yang tidak bisa didekode. */
  unparsedOids: number;
  /** Walk yang gagal (per PON per metrik). */
  failedWalks: number;
}

export interface OltPollResult {
  health: NocDeviceHealth;
  stateRows: OnuStateRow[];
  opticalRows: OnuOpticalRow[];
  stats: OltPollStats;
  /** Contoh ONU tidak dikenal, mis. "1/1/1:5" (maks. 10, untuk log). */
  unknownSample: string[];
  /** Pesan error walk yang gagal (untuk log/status). */
  walkErrors: string[];
}

/** Layanan per (pon_port_id, onu_index). */
export type OnuMapping = ReadonlyMap<string, string>;
export const onuKey = (ponPortId: string, onuIndex: number) => `${ponPortId}:${onuIndex}`;

/** sysUpTime (TimeTicks, 1/100 detik) -> detik. */
function ticksToSeconds(value: SnmpValue): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value / 100);
  if (typeof value === "bigint" && value >= 0n) return Number(value / 100n);
  return null;
}

/** Snapshot kesehatan OLT (sysDescr & sysUpTime). Gagal = OLT tidak terjangkau (dilempar). */
export async function readOltHealth(client: SnmpClient, now: Date): Promise<NocDeviceHealth> {
  const [descr, uptime] = await client.get([SYS_DESCR_OID, SYS_UPTIME_OID]);
  return {
    at: now.toISOString(),
    uptimeSeconds: ticksToSeconds(uptime?.value ?? null),
    description: typeof descr?.value === "string" ? descr.value.slice(0, 300) : null,
    version: null,
    cpuLoad: null,
    freeMemory: null,
    totalMemory: null,
    boardName: null,
  };
}

const ponLabel = (p: PonPortRef) => `${p.shelf}/${p.slot}/${p.port}`;

interface WalkOutcome {
  /** nomor ONU -> nilai mentah */
  values: Map<number, SnmpValue>;
  unparsed: number;
}

async function walkPon(client: SnmpClient, profile: ZteSnmpProfile, metric: OnuMetricName, pon: PonPortRef): Promise<WalkOutcome> {
  const ifIndex = encodePonIfIndex({ shelf: pon.shelf, slot: pon.slot, port: pon.port }, profile.ifIndex);
  const varbinds = await client.walk(`${profile[metric].oid}.${ifIndex}`);
  const values = new Map<number, SnmpValue>();
  let unparsed = 0;
  const label = ponLabel(pon);
  for (const vb of varbinds) {
    const parsed = parseOnuMetricOid(profile, metric, vb.oid);
    if (!parsed || parsed.pon !== label) {
      unparsed++;
      continue;
    }
    values.set(parsed.onuIndex, vb.value);
  }
  return { values, unparsed };
}

/**
 * Poll satu OLT. Melempar error bila OLT tidak terjangkau (GET kesehatan gagal); walk yang gagal
 * per PON dicatat di `walkErrors`/`stats.failedWalks` tanpa menggagalkan PON lain.
 */
export async function pollOlt(
  client: SnmpClient,
  target: OltTarget,
  mapping: OnuMapping,
  plan: OltPollPlan,
  profile: ZteSnmpProfile,
  now: Date,
): Promise<OltPollResult> {
  const health = await readOltHealth(client, now);
  const stats: OltPollStats = {
    ponPorts: target.ponPorts.length,
    onusSeen: 0,
    mapped: 0,
    unknownOnus: 0,
    missingOnus: 0,
    unparsedOids: 0,
    failedWalks: 0,
  };
  const stateRows: OnuStateRow[] = [];
  const opticalRows: OnuOpticalRow[] = [];
  const unknownSample: string[] = [];
  const walkErrors: string[] = [];
  const expectedPerPon = new Map<string, Set<number>>();
  for (const key of mapping.keys()) {
    const sep = key.lastIndexOf(":");
    const ponId = key.slice(0, sep);
    const set = expectedPerPon.get(ponId) ?? new Set<number>();
    set.add(Number(key.slice(sep + 1)));
    expectedPerPon.set(ponId, set);
  }

  const metrics: OnuMetricName[] = [
    ...(plan.state ? (["onuPhaseState"] as const) : []),
    ...(plan.optical ? (["onuRxPower", "oltRxPower", "onuTxPower"] as const) : []),
  ];

  for (const pon of target.ponPorts) {
    const results = new Map<OnuMetricName, WalkOutcome>();
    for (const metric of metrics) {
      try {
        const outcome = await walkPon(client, profile, metric, pon);
        stats.unparsedOids += outcome.unparsed;
        results.set(metric, outcome);
      } catch (error) {
        stats.failedWalks++;
        if (walkErrors.length < 5) walkErrors.push(`PON ${ponLabel(pon)} ${metric}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (results.size === 0) continue;

    // Semua nomor ONU yang terlihat di PON ini (dari metrik apa pun yang berhasil dibaca)
    const seen = new Set<number>();
    for (const r of results.values()) for (const n of r.values.keys()) seen.add(n);
    stats.onusSeen += seen.size;

    for (const onuIndex of seen) {
      const subscriptionId = mapping.get(onuKey(pon.id, onuIndex));
      if (!subscriptionId) {
        stats.unknownOnus++;
        if (unknownSample.length < 10) unknownSample.push(`${ponLabel(pon)}:${onuIndex}`);
        continue;
      }
      stats.mapped++;
      const phase = results.get("onuPhaseState")?.values.get(onuIndex);
      if (plan.state && phase !== undefined) {
        stateRows.push({ time: now, subscriptionId, state: convertPhaseState(profile.onuPhaseState, phase ?? "") as OnuState });
      }
      if (plan.optical) {
        const power = (metric: "onuRxPower" | "oltRxPower" | "onuTxPower") => {
          const raw = results.get(metric)?.values.get(onuIndex);
          return raw === undefined || raw === null ? null : convertOpticalPower(profile[metric], raw);
        };
        const row = { time: now, subscriptionId, onuRxDbm: power("onuRxPower"), oltRxDbm: power("oltRxPower"), onuTxDbm: power("onuTxPower") };
        // ONU offline tidak punya bacaan daya: baris kosong tidak disimpan
        if (row.onuRxDbm !== null || row.oltRxDbm !== null || row.onuTxDbm !== null) opticalRows.push(row);
      }
    }

    // Layanan yang seharusnya ada di PON ini tetapi tidak terlihat (hanya bila tabel status terbaca)
    if (results.has("onuPhaseState") || (!plan.state && results.size > 0)) {
      for (const n of expectedPerPon.get(pon.id) ?? []) if (!seen.has(n)) stats.missingOnus++;
    }
  }

  return { health, stateRows, opticalRows, stats, unknownSample, walkErrors };
}
