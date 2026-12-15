/**
 * Alarm NOC (aturan murni, tanpa I/O): kondisi per ONU dari sampel poller, debounce, korelasi
 * root cause sepanjang topologi (ONU -> ODP -> RK -> PON -> OLT) dan aturan tiket/notifikasi otomatis.
 * Dipakai apps/worker (mesin alarm), apps/api (daftar & detail) dan apps/web. Dokumentasi: docs/alarm-noc.md.
 *
 * Ringkas:
 * - Kondisi ONU: los, dying_gasp (listrik pelanggan mati, BUKAN putus kabel), offline dari status ONU;
 *   low_rx / high_rx / degraded dari redaman (ambang optical_thresholds + turun > baselineDropDb dari baseline).
 * - Debounce: alarm muncul setelah `debounceCycles` sampel BARU berturut-turut bermasalah dan padam setelah
 *   `clearCycles` sampel baik. Satu sampel dihitung sekali (lastSampleAt), jadi mesin yang berjalan lebih
 *   sering dari poller tidak menghitung sampel yang sama dua kali. Sampel basi = tidak diketahui: tidak
 *   menambah dan tidak mereset hitungan, dan tidak pernah memunculkan alarm.
 * - Korelasi: sebuah simpul (ODP/RK/PON) dianggap putus bila >= correlationPercent ONU AKTIF di bawahnya
 *   (termasuk ODP terusan) berstatus alarm LOS yang sudah lolos debounce, dengan minimal minOnus ONU.
 *   Satu alarm simpul menggantikan puluhan alarm ONU (anak). Simpul dipilih yang TERENDAH yang menjelaskan
 *   gangguan: alarm RK/PON baru muncul bila minimal dua cabang di bawahnya terdampak.
 */
import { z } from "zod";
import { assessOnuOptical, type OpticalThresholds } from "./optical";
import type { NocSettings } from "./noc";
import type { TicketPriority } from "./tickets";

// ---------------------------------------------------------------------------
// Master data
// ---------------------------------------------------------------------------

export const ALARM_SCOPE_TYPES = ["subscription", "odp", "rk", "pon", "olt", "router", "system"] as const;
export type AlarmScopeType = (typeof ALARM_SCOPE_TYPES)[number];
export const ALARM_SCOPE_LABELS: Record<AlarmScopeType, string> = {
  subscription: "ONU / pelanggan",
  odp: "ODP",
  rk: "RK",
  pon: "PON",
  olt: "OLT",
  router: "Router",
  system: "Sistem",
};

export const ALARM_TYPES = ["los", "dying_gasp", "offline", "low_rx", "high_rx", "degraded", "unreachable", "stale_data"] as const;
export type AlarmType = (typeof ALARM_TYPES)[number];
export const ALARM_TYPE_LABELS: Record<AlarmType, string> = {
  los: "LOS (putus optik)",
  dying_gasp: "Listrik mati (dying gasp)",
  offline: "Offline",
  low_rx: "Redaman terlalu besar",
  high_rx: "Daya terima terlalu kuat",
  degraded: "Redaman memburuk",
  unreachable: "Tidak terjangkau",
  stale_data: "Data NOC basi",
};

export const ALARM_SEVERITIES = ["info", "minor", "major", "critical"] as const;
export type AlarmSeverity = (typeof ALARM_SEVERITIES)[number];
export const ALARM_SEVERITY_LABELS: Record<AlarmSeverity, string> = { info: "Info", minor: "Minor", major: "Mayor", critical: "Kritis" };
export const ALARM_SEVERITY_RANK: Record<AlarmSeverity, number> = { info: 0, minor: 1, major: 2, critical: 3 };

/** scopeId untuk alarm tingkat sistem (mis. "data NOC basi"): UUID nol, tidak merujuk ke baris mana pun. */
export const SYSTEM_SCOPE_ID = "00000000-0000-0000-0000-000000000000";

/** Nama antrean BullMQ mesin alarm. */
export const ALARM_ENGINE_QUEUE = "alarm-engine";
/** Kunci advisory lock PostgreSQL yang menjaga satu siklus mesin alarm (dua worker tidak pernah bersamaan). */
export const ALARM_ENGINE_LOCK_KEY = 7_204_001;

export const alarmKey = (scopeType: AlarmScopeType, scopeId: string, type: AlarmType): string => `${scopeType}:${scopeId}:${type}`;
export const nodeKey = (scopeType: AlarmScopeType, scopeId: string): string => `${scopeType}:${scopeId}`;

// ---------------------------------------------------------------------------
// Pengaturan "alarms"
// ---------------------------------------------------------------------------

/** Lingkup yang boleh dibuatkan tiket / diumumkan (alarm sistem tidak pernah). */
export const ALARM_ACTION_SCOPES = ["subscription", "odp", "rk", "pon", "olt", "router"] as const satisfies readonly AlarmScopeType[];
const actionScope = z.enum(ALARM_ACTION_SCOPES);

export const alarmSettingsSchema = z.object({
  /** Saklar mesin alarm. Poller NOC juga harus aktif (pengaturan noc.enabled). */
  enabled: z.boolean(),
  /** Berapa sampel baru berturut-turut yang bermasalah sebelum alarm ONU/perangkat muncul. */
  debounceCycles: z.number().int().min(1).max(10),
  /** Berapa sampel baik berturut-turut sebelum alarm padam. */
  clearCycles: z.number().int().min(1).max(10),
  /** Persentase ONU aktif yang LOS bersamaan agar simpul (ODP/RK/PON) dinyatakan putus. */
  correlationPercent: z.number().int().min(50).max(100),
  /** Jumlah ONU aktif minimum di bawah simpul agar korelasi berlaku. */
  minOnus: z.number().int().min(2).max(50),
  /** Lingkup alarm yang otomatis dibuatkan satu tiket. */
  autoTicketScopes: z.array(actionScope).max(ALARM_ACTION_SCOPES.length),
  /** Alarm harus terbuka selama ini (menit) sebelum tiket dibuat. */
  autoTicketDelayMinutes: z.number().int().min(0).max(1440),
  /** Tiket otomatis ikut diselesaikan saat semua alarmnya pulih (bawaan tidak: staf menutup sendiri). */
  autoResolveTicket: z.boolean(),
  /** Lingkup alarm yang diumumkan ke grup WhatsApp NOC. */
  notifyScopes: z.array(actionScope).max(ALARM_ACTION_SCOPES.length),
  /** Paling banyak satu pesan per lingkup (mis. satu ODP) dalam jeda ini (menit). */
  notifyMinIntervalMinutes: z.number().int().min(1).max(1440),
  /** Bila sebanyak ini alarm (atau lebih) perlu diumumkan sekaligus, dikirim satu pesan ringkasan. */
  digestThreshold: z.number().int().min(2).max(50),
});
export type AlarmSettings = z.infer<typeof alarmSettingsSchema>;

export const DEFAULT_ALARM_SETTINGS: Readonly<AlarmSettings> = {
  enabled: true,
  debounceCycles: 2,
  clearCycles: 2,
  correlationPercent: 80,
  minOnus: 2,
  autoTicketScopes: ["odp", "rk", "pon", "olt"],
  autoTicketDelayMinutes: 5,
  autoResolveTicket: false,
  notifyScopes: ["odp", "rk", "pon", "olt", "router"],
  notifyMinIntervalMinutes: 15,
  digestThreshold: 3,
};

// ---------------------------------------------------------------------------
// Kesegaran data
// ---------------------------------------------------------------------------

export interface AlarmFreshness {
  /** Status ONU lebih tua dari ini = tidak diketahui. */
  stateMaxAgeMs: number;
  opticalMaxAgeMs: number;
  /** Status poll OLT/router "ok" lebih tua dari ini = tidak diketahui. */
  oltMaxAgeMs: number;
  routerMaxAgeMs: number;
}

/** Batas basi = 3x interval poller (minimal 3/15/5/15 menit supaya satu siklus terlewat tidak langsung basi). */
export function alarmFreshness(noc: Pick<NocSettings, "onuStateIntervalSec" | "opticalIntervalSec" | "trafficIntervalSec">): AlarmFreshness {
  return {
    stateMaxAgeMs: Math.max(3 * noc.onuStateIntervalSec * 1000, 3 * 60_000),
    opticalMaxAgeMs: Math.max(3 * noc.opticalIntervalSec * 1000, 15 * 60_000),
    oltMaxAgeMs: Math.max(3 * noc.onuStateIntervalSec * 1000, 5 * 60_000),
    routerMaxAgeMs: Math.max(3 * noc.trafficIntervalSec * 1000, 15 * 60_000),
  };
}

// ---------------------------------------------------------------------------
// Kondisi ONU
// ---------------------------------------------------------------------------

export const ONU_STATE_ALARM_TYPES = ["los", "dying_gasp", "offline"] as const satisfies readonly AlarmType[];
export const ONU_OPTICAL_ALARM_TYPES = ["low_rx", "high_rx", "degraded"] as const satisfies readonly AlarmType[];
export type OnuStateAlarmType = (typeof ONU_STATE_ALARM_TYPES)[number];
export type OnuOpticalAlarmType = (typeof ONU_OPTICAL_ALARM_TYPES)[number];

/** Hasil penilaian satu keluarga data: "ok" = baik, "unknown" = basi/belum ada/peralihan (tidak dihitung). */
export type StateKind = OnuStateAlarmType | "ok" | "unknown";
export type OpticalKind = OnuOpticalAlarmType | "ok" | "unknown";

/**
 * Status ONU (kolom onu_state_samples.state) -> kondisi alarm. "working" baik; los/dying_gasp/offline bermasalah.
 * sync_mib, logging (ONU sedang registrasi ulang), auth_failed dan unknown tidak dinilai (masalah konfigurasi / peralihan).
 */
export function classifyOnuState(state: string | null | undefined): StateKind {
  switch (state) {
    case "working":
      return "ok";
    case "los":
    case "dying_gasp":
    case "offline":
      return state;
    default:
      return "unknown";
  }
}

export interface OnuInput {
  subscriptionId: string;
  /** Status ONU terakhir (onu_state_samples) dan waktunya. */
  state: string | null;
  stateAt: Date | null;
  /** RX ONU terakhir (dBm) dan waktunya. */
  rxDbm: number | null;
  opticalAt: Date | null;
  /** Baseline RX saat instalasi (power_readings), bila ada. */
  baselineDbm: number | null;
}

export interface OnuObservation {
  /** fresh = ada sampel status yang cukup baru (walau kondisinya "unknown", mis. ONU sedang registrasi). */
  state: { kind: StateKind; at: Date | null; fresh: boolean };
  optical: { kind: OpticalKind; at: Date | null; severity: AlarmSeverity; rxDbm: number | null; dropDb: number | null };
}

const isFresh = (at: Date | null, now: Date, maxAgeMs: number): at is Date => at !== null && now.getTime() - at.getTime() <= maxAgeMs && at.getTime() <= now.getTime() + 60_000;

/**
 * Nilai satu ONU dari sampel terakhirnya. Redaman hanya dinilai bila status ONU tidak sedang LOS/dying gasp/offline
 * (angka redaman ONU yang mati hanya sisa bacaan lama).
 */
export function observeOnu(input: OnuInput, thresholds: OpticalThresholds, now: Date, fresh: Pick<AlarmFreshness, "stateMaxAgeMs" | "opticalMaxAgeMs">): OnuObservation {
  const stateFresh = isFresh(input.stateAt, now, fresh.stateMaxAgeMs);
  const stateKind: StateKind = stateFresh ? classifyOnuState(input.state) : "unknown";
  const state = { kind: stateKind, at: stateFresh && stateKind !== "unknown" ? input.stateAt : null, fresh: stateFresh };

  const unknownOptical = { kind: "unknown" as const, at: null, severity: "info" as AlarmSeverity, rxDbm: null, dropDb: null };
  const stateBad = stateKind === "los" || stateKind === "dying_gasp" || stateKind === "offline";
  if (stateBad || input.rxDbm === null || !Number.isFinite(input.rxDbm) || !isFresh(input.opticalAt, now, fresh.opticalMaxAgeMs)) {
    return { state, optical: unknownOptical };
  }
  const a = assessOnuOptical(input.rxDbm, input.baselineDbm, thresholds);
  let kind: OpticalKind = "ok";
  let severity: AlarmSeverity = "info";
  if (a.reasons.includes("rx_critical") || a.reasons.includes("rx_warning")) {
    kind = "low_rx";
    severity = a.level === "critical" ? "major" : "minor";
  } else if (a.reasons.includes("rx_high")) {
    kind = "high_rx";
    severity = "minor";
  } else if (a.reasons.includes("baseline_drop")) {
    kind = "degraded";
    severity = "info";
  }
  return { state, optical: { kind, at: input.opticalAt, severity, rxDbm: input.rxDbm, dropDb: a.dropDb } };
}

// ---------------------------------------------------------------------------
// Perangkat (OLT / router)
// ---------------------------------------------------------------------------

export interface DeviceInput {
  scopeType: "olt" | "router";
  scopeId: string;
  name: string;
  /** Hasil poll terakhir dari Valkey (noc:status:*); unknown = belum pernah di-poll / Valkey tidak terbaca. */
  status: "ok" | "error" | "unknown";
  /** Waktu hasil poll tersebut. */
  at: Date | null;
  /** Gagal berturut-turut menurut poller. Status "error" dengan failures 0 = perangkat dilewati (salah konfigurasi), bukan putus. */
  failures: number;
}

export interface DeviceObservation {
  kind: "bad" | "ok" | "unknown";
  at: Date | null;
}

/** Perangkat tidak terjangkau = poll terakhir gagal (sedikitnya sekali). Hasil "ok" yang basi tidak dihitung. */
export function observeDevice(d: DeviceInput, now: Date, maxAgeMs: number): DeviceObservation {
  if (d.status === "error" && d.failures >= 1 && d.at) return { kind: "bad", at: d.at };
  if (d.status === "ok" && isFresh(d.at, now, maxAgeMs)) return { kind: "ok", at: d.at };
  return { kind: "unknown", at: null };
}

// ---------------------------------------------------------------------------
// Debounce
// ---------------------------------------------------------------------------

export interface ConditionCounters {
  badCycles: number;
  goodCycles: number;
  lastSampleAt: Date | null;
}

export interface ConditionRow extends ConditionCounters {
  scopeType: AlarmScopeType;
  scopeId: string;
  type: AlarmType;
}

const COUNTER_CAP = 1000;

/**
 * Majukan hitungan satu kondisi dengan satu sampel. `matched` = kondisi bermasalah terdeteksi pada sampel ini.
 * Tanpa sampel (at null / basi) atau sampel yang sudah pernah dihitung (at <= lastSampleAt) hitungan tidak berubah.
 */
export function advanceCounters(prev: ConditionCounters | undefined, matched: boolean, at: Date | null): ConditionCounters {
  const base: ConditionCounters = prev ?? { badCycles: 0, goodCycles: 0, lastSampleAt: null };
  if (!at) return base;
  if (base.lastSampleAt && at.getTime() <= base.lastSampleAt.getTime()) return base;
  return matched
    ? { badCycles: Math.min(base.badCycles + 1, COUNTER_CAP), goodCycles: 0, lastSampleAt: at }
    : { badCycles: 0, goodCycles: Math.min(base.goodCycles + 1, COUNTER_CAP), lastSampleAt: at };
}

/** Alarm dianggap aktif: sudah terbuka dan belum cukup sampel baik, atau belum terbuka tetapi sudah cukup sampel buruk. */
export function conditionActive(c: ConditionCounters | undefined, isOpen: boolean, raiseCycles: number, clearCycles: number): boolean {
  if (!c) return isOpen;
  return isOpen ? c.goodCycles < clearCycles : c.badCycles >= raiseCycles;
}

// ---------------------------------------------------------------------------
// Topologi
// ---------------------------------------------------------------------------

export interface TopologyOnu {
  subscriptionId: string;
  /** Kode pelanggan (untuk judul alarm; tanpa nama). */
  label: string;
  odpId: string | null;
  /** PON port layanan (cadangan bila ONU belum terhubung ke ODP). */
  ponPortId: string | null;
}
export interface TopologyOdp {
  id: string;
  code: string;
  /** ODP induk untuk ODP terusan. */
  parentOdpId: string | null;
  /** RK yang mencatu ODP ini langsung (null untuk ODP terusan). */
  rkId: string | null;
}
export interface TopologyRk {
  id: string;
  code: string;
  /** PON yang mencatu area RK ini. */
  ponPortId: string | null;
}
export interface TopologyPon {
  id: string;
  code: string;
  oltId: string;
}
export interface TopologyOlt {
  id: string;
  name: string;
}
export interface TopologyData {
  /** Hanya ONU AKTIF (layanan active/isolated yang terpetakan ke PON & nomor ONU). */
  onus: readonly TopologyOnu[];
  odps: readonly TopologyOdp[];
  rks: readonly TopologyRk[];
  pons: readonly TopologyPon[];
  olts: readonly TopologyOlt[];
}

export interface NodeRef {
  scopeType: "odp" | "rk" | "pon" | "olt";
  scopeId: string;
}

export interface TopologyIndex {
  readonly onus: readonly TopologyOnu[];
  /** Node di atas ONU, terdekat dulu: ODP (+ODP induk), RK, PON, OLT. */
  onuAncestors(subscriptionId: string): NodeRef[];
  /** Node di atas node ini, terdekat dulu. */
  ancestors(scopeType: NodeRef["scopeType"], scopeId: string): NodeRef[];
  /** Semua ONU aktif di bawah node (termasuk ODP terusan). */
  nodeOnus(scopeType: NodeRef["scopeType"], scopeId: string): readonly string[];
  /** Cabang langsung node yang punya ONU: RK -> ODP langsung, PON -> RK, OLT -> PON, ODP -> kosong. */
  branches(scopeType: NodeRef["scopeType"], scopeId: string): NodeRef[];
  /** Label node: kode ODP/RK/PON atau nama OLT. */
  label(scopeType: AlarmScopeType, scopeId: string): string;
  /** Semua node yang punya minimal satu ONU aktif. */
  nodes(): NodeRef[];
  onuLabel(subscriptionId: string): string;
  /** Kode ODP langsung ONU, bila ada. */
  onuOdpCode(subscriptionId: string): string | null;
}

/** Bangun indeks topologi. Siklus ODP induk (data rusak) diputus, bukan menggantung. */
export function buildTopologyIndex(data: TopologyData): TopologyIndex {
  const odpById = new Map(data.odps.map((o) => [o.id, o]));
  const rkById = new Map(data.rks.map((r) => [r.id, r]));
  const ponById = new Map(data.pons.map((p) => [p.id, p]));
  const oltById = new Map(data.olts.map((o) => [o.id, o]));
  const onuById = new Map(data.onus.map((o) => [o.subscriptionId, o]));

  /** [odp, induk, induk-induk, ...] */
  const odpChain = (odpId: string | null): TopologyOdp[] => {
    const chain: TopologyOdp[] = [];
    const seen = new Set<string>();
    let cur = odpId ? odpById.get(odpId) : undefined;
    while (cur && !seen.has(cur.id)) {
      chain.push(cur);
      seen.add(cur.id);
      cur = cur.parentOdpId ? odpById.get(cur.parentOdpId) : undefined;
    }
    return chain;
  };

  const upperFrom = (rkId: string | null, fallbackPon: string | null): NodeRef[] => {
    const out: NodeRef[] = [];
    let ponId = fallbackPon;
    if (rkId && rkById.has(rkId)) {
      out.push({ scopeType: "rk", scopeId: rkId });
      ponId = rkById.get(rkId)!.ponPortId ?? ponId;
    }
    const pon = ponId ? ponById.get(ponId) : undefined;
    if (pon) {
      out.push({ scopeType: "pon", scopeId: pon.id });
      if (oltById.has(pon.oltId)) out.push({ scopeType: "olt", scopeId: pon.oltId });
    }
    return out;
  };

  const rkOfChain = (chain: TopologyOdp[]): string | null => chain.find((o) => o.rkId)?.rkId ?? null;

  const onuAnc = new Map<string, NodeRef[]>();
  const members = new Map<string, string[]>();
  const add = (n: NodeRef, sub: string) => {
    const k = nodeKey(n.scopeType, n.scopeId);
    const list = members.get(k);
    if (list) list.push(sub);
    else members.set(k, [sub]);
  };
  for (const onu of data.onus) {
    const chain = odpChain(onu.odpId);
    const anc: NodeRef[] = [
      ...chain.map((o): NodeRef => ({ scopeType: "odp", scopeId: o.id })),
      ...upperFrom(rkOfChain(chain), onu.ponPortId),
    ];
    onuAnc.set(onu.subscriptionId, anc);
    for (const n of anc) add(n, onu.subscriptionId);
  }

  const ancestors = (scopeType: NodeRef["scopeType"], scopeId: string): NodeRef[] => {
    if (scopeType === "odp") {
      const chain = odpChain(scopeId);
      return [...chain.slice(1).map((o): NodeRef => ({ scopeType: "odp", scopeId: o.id })), ...upperFrom(rkOfChain(chain), null)];
    }
    if (scopeType === "rk") return upperFrom(null, rkById.get(scopeId)?.ponPortId ?? null);
    if (scopeType === "pon") {
      const pon = ponById.get(scopeId);
      return pon && oltById.has(pon.oltId) ? [{ scopeType: "olt", scopeId: pon.oltId }] : [];
    }
    return [];
  };

  const nodeOnus = (scopeType: NodeRef["scopeType"], scopeId: string): readonly string[] => members.get(nodeKey(scopeType, scopeId)) ?? [];
  const hasOnus = (scopeType: NodeRef["scopeType"], scopeId: string) => nodeOnus(scopeType, scopeId).length > 0;

  const branches = (scopeType: NodeRef["scopeType"], scopeId: string): NodeRef[] => {
    switch (scopeType) {
      case "rk":
        return data.odps.filter((o) => o.rkId === scopeId && hasOnus("odp", o.id)).map((o): NodeRef => ({ scopeType: "odp", scopeId: o.id }));
      case "pon":
        return data.rks.filter((r) => r.ponPortId === scopeId && hasOnus("rk", r.id)).map((r): NodeRef => ({ scopeType: "rk", scopeId: r.id }));
      case "olt":
        return data.pons.filter((p) => p.oltId === scopeId && hasOnus("pon", p.id)).map((p): NodeRef => ({ scopeType: "pon", scopeId: p.id }));
      default:
        return [];
    }
  };

  const labelOf = (scopeType: AlarmScopeType, scopeId: string): string => {
    switch (scopeType) {
      case "odp":
        return odpById.get(scopeId)?.code ?? scopeId;
      case "rk":
        return rkById.get(scopeId)?.code ?? scopeId;
      case "pon":
        return ponById.get(scopeId)?.code ?? scopeId;
      case "olt":
        return oltById.get(scopeId)?.name ?? scopeId;
      case "subscription":
        return onuById.get(scopeId)?.label ?? scopeId;
      default:
        return scopeId;
    }
  };

  return {
    onus: data.onus,
    onuAncestors: (id) => onuAnc.get(id) ?? [],
    ancestors,
    nodeOnus,
    branches,
    label: labelOf,
    nodes: () =>
      [...members.keys()].map((k) => {
        const i = k.indexOf(":");
        return { scopeType: k.slice(0, i) as NodeRef["scopeType"], scopeId: k.slice(i + 1) };
      }),
    onuLabel: (id) => onuById.get(id)?.label ?? id,
    onuOdpCode: (id) => {
      const odpId = onuById.get(id)?.odpId;
      return odpId ? (odpById.get(odpId)?.code ?? null) : null;
    },
  };
}

// ---------------------------------------------------------------------------
// Mesin korelasi
// ---------------------------------------------------------------------------

export interface OpenAlarmRef {
  scopeType: AlarmScopeType;
  scopeId: string;
  type: AlarmType;
}

export interface EngineInput {
  now: Date;
  settings: AlarmSettings;
  thresholds: OpticalThresholds;
  freshness: AlarmFreshness;
  topology: TopologyIndex;
  /** Sampel terakhir per ONU aktif (ONU tanpa sampel boleh dihilangkan / berisi null). */
  onus: readonly OnuInput[];
  devices: readonly DeviceInput[];
  /** Hitungan debounce yang tersimpan. */
  conditions: readonly ConditionRow[];
  /** Alarm yang sedang terbuka (cleared_at null). */
  openAlarms: readonly OpenAlarmRef[];
}

/** Alarm yang seharusnya terbuka SEKARANG. */
export interface DesiredAlarm {
  key: string;
  scopeType: AlarmScopeType;
  scopeId: string;
  type: AlarmType;
  severity: AlarmSeverity;
  title: string;
  detail: string | null;
  affectedCount: number;
  /** Kunci alarm induk (anak disembunyikan dari daftar utama), null = alarm akar. */
  parentKey: string | null;
}

export interface EngineOutput {
  desired: DesiredAlarm[];
  /** Hitungan debounce baru: simpan `upsert`, hapus `remove`. */
  conditions: { upsert: ConditionRow[]; remove: ConditionRow[] };
  /** Ringkasan untuk log. */
  stats: { onus: number; freshOnus: number; staleOnus: number; activeOnuAlarms: number; nodeAlarms: number; suppressedByOlt: number };
}

const condKey = (scopeType: AlarmScopeType, scopeId: string, type: AlarmType) => alarmKey(scopeType, scopeId, type);

interface NodeAlarmSpec {
  severity: AlarmSeverity;
  title: string;
}

/** Judul & tingkat alarm simpul karena LOS massal. */
const NODE_LOS: Record<"odp" | "rk" | "pon", NodeAlarmSpec & { prefix: string }> = {
  odp: { severity: "major", title: "terputus (LOS massal)", prefix: "ODP" },
  rk: { severity: "critical", title: "terputus (LOS massal)", prefix: "RK" },
  pon: { severity: "critical", title: "terputus (LOS massal)", prefix: "PON" },
};

const ONU_ALARM_TITLES: Record<OnuStateAlarmType | OnuOpticalAlarmType, string> = {
  los: "LOS",
  dying_gasp: "Listrik mati (dying gasp)",
  offline: "Offline",
  low_rx: "Redaman terlalu besar",
  high_rx: "Daya terima terlalu kuat",
  degraded: "Redaman memburuk",
};

const ONU_STATE_SEVERITY: Record<OnuStateAlarmType, AlarmSeverity> = { los: "minor", dying_gasp: "info", offline: "minor" };

const OPTICAL_DEFAULT_SEVERITY: Record<OnuOpticalAlarmType, AlarmSeverity> = { low_rx: "minor", high_rx: "minor", degraded: "info" };

const fmtDb = (n: number) => n.toFixed(1).replace("-0.0", "0.0");

export function describeOnuAlarm(type: OnuStateAlarmType | OnuOpticalAlarmType, label: string, odpCode: string | null, obs?: OnuObservation["optical"]): { title: string; detail: string | null } {
  const where = odpCode ? `ODP ${odpCode}` : null;
  const parts: string[] = [];
  if (where) parts.push(where);
  if (obs && obs.rxDbm !== null) {
    parts.push(`RX ${fmtDb(obs.rxDbm)} dBm${obs.dropDb !== null && obs.dropDb > 0 ? `, turun ${fmtDb(obs.dropDb)} dB dari baseline` : ""}`);
  }
  return { title: `${ONU_ALARM_TITLES[type]}: ${label}`, detail: parts.length ? parts.join(" · ") : null };
}

/**
 * Jalankan satu siklus korelasi. Murni: seluruh masukan (sampel, hitungan debounce, alarm terbuka) datang dari
 * pemanggil dan hasilnya (`desired`, hitungan baru) diterapkan pemanggil ke database.
 */
export function evaluateAlarms(input: EngineInput): EngineOutput {
  const { now, settings, topology, freshness } = input;
  const openKeys = new Set(input.openAlarms.map((a) => condKey(a.scopeType, a.scopeId, a.type)));
  const rows = new Map<string, ConditionRow>();
  for (const r of input.conditions) rows.set(condKey(r.scopeType, r.scopeId, r.type), r);
  const next = new Map<string, ConditionRow>();
  const touched = new Set<string>();

  const step = (scopeType: AlarmScopeType, scopeId: string, type: AlarmType, matched: boolean, at: Date | null): ConditionRow => {
    const k = condKey(scopeType, scopeId, type);
    touched.add(k);
    const prev = next.get(k) ?? rows.get(k);
    const counters = advanceCounters(prev, matched, at);
    const row: ConditionRow = { scopeType, scopeId, type, ...counters };
    next.set(k, row);
    return row;
  };
  /** Pastikan alarm yang terbuka punya baris (mis. tabel debounce dikosongkan) supaya bisa padam normal. */
  const ensureOpenRow = (scopeType: AlarmScopeType, scopeId: string, type: AlarmType) => {
    const k = condKey(scopeType, scopeId, type);
    if (!openKeys.has(k) || next.has(k) || rows.has(k)) return;
    next.set(k, { scopeType, scopeId, type, badCycles: settings.debounceCycles, goodCycles: 0, lastSampleAt: null });
  };

  const desired = new Map<string, DesiredAlarm>();
  const put = (a: Omit<DesiredAlarm, "key" | "parentKey">) => {
    const key = condKey(a.scopeType, a.scopeId, a.type);
    desired.set(key, { ...a, key, parentKey: null });
    return key;
  };

  // --- 1. Perangkat (OLT & router) ---------------------------------------
  const unreachableOlts = new Set<string>();
  for (const d of input.devices) {
    const obs = observeDevice(d, now, d.scopeType === "olt" ? freshness.oltMaxAgeMs : freshness.routerMaxAgeMs);
    const k = condKey(d.scopeType, d.scopeId, "unreachable");
    if (obs.kind !== "unknown") step(d.scopeType, d.scopeId, "unreachable", obs.kind === "bad", obs.at);
    ensureOpenRow(d.scopeType, d.scopeId, "unreachable");
    if (!conditionActive(next.get(k) ?? rows.get(k), openKeys.has(k), settings.debounceCycles, settings.clearCycles)) continue;
    if (d.scopeType === "olt") {
      unreachableOlts.add(d.scopeId);
      put({
        scopeType: "olt",
        scopeId: d.scopeId,
        type: "unreachable",
        severity: "critical",
        title: `OLT ${d.name} tidak terjangkau`,
        detail: "OLT tidak menjawab SNMP. Semua alarm di bawahnya disembunyikan sampai OLT terjangkau lagi.",
        affectedCount: topology.nodeOnus("olt", d.scopeId).length,
      });
    } else {
      put({
        scopeType: "router",
        scopeId: d.scopeId,
        type: "unreachable",
        severity: "critical",
        title: `Router ${d.name} tidak terjangkau`,
        detail: "Router tidak menjawab API. Sesi PPPoE yang dilayaninya mungkin ikut terputus (jumlah belum diketahui).",
        affectedCount: 0,
      });
    }
  }

  // --- 2. ONU ---------------------------------------------------------------
  const onuByInput = new Map(input.onus.map((o) => [o.subscriptionId, o]));
  /** subscriptionId -> alarm ONU aktif per tipe */
  const activeOnu = new Map<string, Map<OnuStateAlarmType | OnuOpticalAlarmType, { severity: AlarmSeverity; optical?: OnuObservation["optical"] }>>();
  let freshOnus = 0;
  let suppressedByOlt = 0;
  for (const onu of topology.onus) {
    const sub = onu.subscriptionId;
    const ancestors = topology.onuAncestors(sub);
    const oltId = ancestors.find((a) => a.scopeType === "olt")?.scopeId;
    const underDeadOlt = oltId !== undefined && unreachableOlts.has(oltId);
    const raw = onuByInput.get(sub);
    const obs = raw && !underDeadOlt ? observeOnu(raw, input.thresholds, now, freshness) : null;
    if (underDeadOlt) suppressedByOlt++;
    if (obs?.state.fresh) freshOnus++;

    for (const type of [...ONU_STATE_ALARM_TYPES, ...ONU_OPTICAL_ALARM_TYPES] as const) {
      const isState = (ONU_STATE_ALARM_TYPES as readonly string[]).includes(type);
      const family = obs ? (isState ? obs.state : obs.optical) : null;
      const k = condKey("subscription", sub, type);
      // Baris baru hanya dibuat saat kondisi cocok (atau baris/alarm sudah ada), supaya tabel tidak berisi semua ONU sehat
      if (family && family.kind !== "unknown" && (family.kind === type || rows.has(k) || openKeys.has(k))) {
        step("subscription", sub, type, family.kind === type, family.at);
      }
      ensureOpenRow("subscription", sub, type);
      if (!conditionActive(next.get(k) ?? rows.get(k), openKeys.has(k), settings.debounceCycles, settings.clearCycles)) continue;
      const map = activeOnu.get(sub) ?? new Map();
      activeOnu.set(sub, map);
      const severity = isState ? ONU_STATE_SEVERITY[type as OnuStateAlarmType] : obs && obs.optical.kind === type ? obs.optical.severity : OPTICAL_DEFAULT_SEVERITY[type as OnuOpticalAlarmType];
      map.set(type, { severity, ...(obs && !isState ? { optical: obs.optical } : {}) });
    }
  }

  // --- 3. Korelasi simpul ----------------------------------------------------
  const nodeAlarmKeys = new Set<string>();
  for (const k of desired.keys()) nodeAlarmKeys.add(k);
  const countActive = (ids: readonly string[], type: OnuStateAlarmType) => ids.reduce((n, id) => (activeOnu.get(id)?.has(type) ? n + 1 : n), 0);

  const nodeTypes = (scopeType: NodeRef["scopeType"]): ("los" | "dying_gasp")[] => (scopeType === "odp" || scopeType === "rk" ? ["los", "dying_gasp"] : scopeType === "pon" ? ["los"] : []);

  for (const node of topology.nodes()) {
    for (const type of nodeTypes(node.scopeType)) {
      const ids = topology.nodeOnus(node.scopeType, node.scopeId);
      const total = ids.length;
      const bad = total > 0 ? countActive(ids, type) : 0;
      let qualifies = total >= settings.minOnus && bad > 0 && bad * 100 >= settings.correlationPercent * total;
      if (qualifies && (node.scopeType === "rk" || node.scopeType === "pon")) {
        // Cabang terendah yang menjelaskan: perlu bukti dari minimal dua cabang
        const affected = topology.branches(node.scopeType, node.scopeId).filter((b) => countActive(topology.nodeOnus(b.scopeType, b.scopeId), type) > 0);
        qualifies = affected.length >= 2;
      }
      const k = condKey(node.scopeType, node.scopeId, type);
      const isOpen = openKeys.has(k);
      if (!qualifies && !rows.has(k) && !isOpen) continue;
      // Simpul diturunkan dari alarm ONU yang sudah lolos debounce: naik langsung (1 siklus), padam setelah clearCycles siklus tidak memenuhi syarat
      const row = step(node.scopeType, node.scopeId, type, qualifies, now);
      ensureOpenRow(node.scopeType, node.scopeId, type);
      const live = next.get(k) ?? row;
      if (!conditionActive(live, isOpen, 1, settings.clearCycles)) continue;
      const label = topology.label(node.scopeType, node.scopeId);
      const pct = total > 0 ? Math.round((bad * 100) / total) : 0;
      if (type === "los") {
        const spec = NODE_LOS[node.scopeType as "odp" | "rk" | "pon"];
        nodeAlarmKeys.add(
          put({
            scopeType: node.scopeType,
            scopeId: node.scopeId,
            type: "los",
            severity: spec.severity,
            title: `${spec.prefix} ${label} ${spec.title}`,
            detail: `${bad} dari ${total} ONU aktif LOS (${pct}%). Periksa kabel/splitter di atas ${spec.prefix} ini.`,
            affectedCount: bad,
          }),
        );
      } else {
        nodeAlarmKeys.add(
          put({
            scopeType: node.scopeType,
            scopeId: node.scopeId,
            type: "dying_gasp",
            severity: "minor",
            title: `Pemadaman listrik area ${node.scopeType === "odp" ? "ODP" : "RK"} ${label}`,
            detail: `${bad} dari ${total} ONU aktif dying gasp (${pct}%): listrik pelanggan padam, bukan gangguan kabel.`,
            affectedCount: bad,
          }),
        );
      }
    }
  }

  // --- 4. Alarm ONU yang tersisa + induk ------------------------------------
  /** Alarm induk terdekat yang menjelaskan alarm bertipe `type` di bawah daftar leluhur ini. */
  const findParent = (ancestors: readonly NodeRef[], type: AlarmType): string | null => {
    for (const a of ancestors) {
      if (type === "los" || type === "dying_gasp") {
        const own = condKey(a.scopeType, a.scopeId, type);
        if (nodeAlarmKeys.has(own)) return own;
      }
      const dead = condKey(a.scopeType, a.scopeId, "unreachable");
      if (a.scopeType === "olt" && nodeAlarmKeys.has(dead)) return dead;
    }
    return null;
  };

  let activeOnuAlarms = 0;
  for (const [sub, types] of activeOnu) {
    for (const [type, meta] of types) {
      const d = describeOnuAlarm(type, topology.onuLabel(sub), topology.onuOdpCode(sub), meta.optical);
      const key = put({ scopeType: "subscription", scopeId: sub, type, severity: meta.severity, title: d.title, detail: d.detail, affectedCount: 1 });
      desired.get(key)!.parentKey = findParent(topology.onuAncestors(sub), type);
      activeOnuAlarms++;
    }
  }
  for (const a of [...desired.values()]) {
    if (a.scopeType === "subscription" || a.scopeType === "router" || a.scopeType === "system") continue;
    a.parentKey = findParent(topology.ancestors(a.scopeType, a.scopeId), a.type);
  }

  // --- 5. Data NOC basi --------------------------------------------------------
  const expected = topology.onus.length - suppressedByOlt;
  const staleMatched = expected > 0 && freshOnus === 0 && unreachableOlts.size === 0;
  const staleRow = expected > 0 || rows.has(condKey("system", SYSTEM_SCOPE_ID, "stale_data")) ? step("system", SYSTEM_SCOPE_ID, "stale_data", staleMatched, now) : undefined;
  ensureOpenRow("system", SYSTEM_SCOPE_ID, "stale_data");
  const staleLive = next.get(condKey("system", SYSTEM_SCOPE_ID, "stale_data")) ?? staleRow;
  if (conditionActive(staleLive, openKeys.has(condKey("system", SYSTEM_SCOPE_ID, "stale_data")), settings.debounceCycles, settings.clearCycles)) {
    put({
      scopeType: "system",
      scopeId: SYSTEM_SCOPE_ID,
      type: "stale_data",
      severity: "minor",
      title: "Data NOC basi",
      detail: "Tidak ada sampel status ONU yang baru dari poller. Alarm ONU/ODP/RK/PON tidak diperbarui sampai data masuk lagi; periksa poller NOC dan koneksi ke OLT.",
      affectedCount: 0,
    });
  }

  // --- 6. Hitungan debounce yang disimpan ---------------------------------------
  const upsert: ConditionRow[] = [];
  const remove: ConditionRow[] = [];
  const settle = (r: ConditionRow, before: ConditionRow | undefined) => {
    const k = condKey(r.scopeType, r.scopeId, r.type);
    const isOpen = openKeys.has(k) || desired.has(k);
    // Tidak ada yang perlu diingat: tidak ada alarm dan tidak ada hitungan buruk berjalan
    if (!isOpen && r.badCycles === 0) {
      if (before) remove.push(before);
      return;
    }
    const changed =
      !before || before.badCycles !== r.badCycles || before.goodCycles !== r.goodCycles || before.lastSampleAt?.getTime() !== r.lastSampleAt?.getTime();
    if (changed) upsert.push(r);
  };
  for (const [k, r] of next) settle(r, rows.get(k));
  // Baris lama yang tidak tersentuh dan tidak lagi berguna (mis. layanan sudah tidak aktif): bersihkan
  const knownOnus = new Set(topology.onus.map((o) => o.subscriptionId));
  const knownNodes = new Set(topology.nodes().map((n) => nodeKey(n.scopeType, n.scopeId)));
  for (const [k, r] of rows) {
    if (touched.has(k) || next.has(k) || openKeys.has(k) || desired.has(k)) continue;
    const known = r.scopeType === "subscription" ? knownOnus.has(r.scopeId) : r.scopeType === "system" || r.scopeType === "router" || r.scopeType === "olt" ? true : knownNodes.has(nodeKey(r.scopeType, r.scopeId));
    if (r.badCycles === 0 || !known) remove.push(r);
  }

  return {
    desired: [...desired.values()],
    conditions: { upsert, remove },
    stats: {
      onus: topology.onus.length,
      freshOnus,
      staleOnus: topology.onus.length - freshOnus - suppressedByOlt,
      activeOnuAlarms,
      nodeAlarms: [...desired.values()].filter((a) => a.scopeType !== "subscription").length,
      suppressedByOlt,
    },
  };
}

// ---------------------------------------------------------------------------
// Rencana perubahan terhadap alarm yang terbuka
// ---------------------------------------------------------------------------

export interface OpenAlarmState extends OpenAlarmRef {
  id: string;
  severity: AlarmSeverity;
  title: string;
  detail: string | null;
  affectedCount: number;
  /** Kunci alarm induk sekarang (null bila tidak punya induk). */
  parentKey: string | null;
}

export interface AlarmPlan {
  raise: DesiredAlarm[];
  clear: OpenAlarmState[];
  /** Alarm terbuka yang isinya berubah (judul, jumlah terdampak, induk, ...). */
  update: { open: OpenAlarmState; next: DesiredAlarm }[];
}

/** Bandingkan alarm yang seharusnya terbuka dengan yang sedang terbuka. Satu alarm terbuka per (lingkup, id, tipe). */
export function planAlarmChanges(desired: readonly DesiredAlarm[], open: readonly OpenAlarmState[]): AlarmPlan {
  const openByKey = new Map(open.map((o) => [condKey(o.scopeType, o.scopeId, o.type), o]));
  const desiredKeys = new Set(desired.map((d) => d.key));
  const plan: AlarmPlan = { raise: [], clear: [], update: [] };
  for (const d of desired) {
    const o = openByKey.get(d.key);
    if (!o) plan.raise.push(d);
    else if (o.severity !== d.severity || o.title !== d.title || (o.detail ?? null) !== (d.detail ?? null) || o.affectedCount !== d.affectedCount || (o.parentKey ?? null) !== (d.parentKey ?? null)) {
      plan.update.push({ open: o, next: d });
    }
  }
  for (const [k, o] of openByKey) if (!desiredKeys.has(k)) plan.clear.push(o);
  return plan;
}

// ---------------------------------------------------------------------------
// Tiket otomatis, pemeliharaan terencana, notifikasi
// ---------------------------------------------------------------------------

export const ALARM_TICKET_PRIORITY: Record<AlarmSeverity, TicketPriority> = { info: "low", minor: "normal", major: "high", critical: "urgent" };

export interface ScopeRef {
  scopeType: AlarmScopeType;
  scopeId: string;
}

export interface MaintenanceWindow extends ScopeRef {
  startsAt: Date;
  endsAt: Date;
  cancelledAt?: Date | null;
}

/** Jendela pemeliharaan yang sedang berlaku untuk lingkup alarm ini atau salah satu leluhurnya (mis. pemeliharaan RK menutup ODP di bawahnya). */
export function activeMaintenance<W extends MaintenanceWindow>(windows: readonly W[], chain: readonly ScopeRef[], now: Date): W | undefined {
  return windows.find(
    (w) =>
      !w.cancelledAt &&
      w.startsAt.getTime() <= now.getTime() &&
      now.getTime() < w.endsAt.getTime() &&
      chain.some((c) => c.scopeType === w.scopeType && c.scopeId === w.scopeId),
  );
}

export interface TicketCandidate {
  scopeType: AlarmScopeType;
  startedAt: Date;
  parentAlarmId: string | null;
  ticketId: string | null;
  clearedAt: Date | null;
}

/** Alarm akar di lingkup yang dipilih, sudah terbuka lebih lama dari jeda, belum bertiket, tidak sedang dipelihara. */
export function autoTicketDue(a: TicketCandidate, settings: Pick<AlarmSettings, "autoTicketScopes" | "autoTicketDelayMinutes">, now: Date, underMaintenance: boolean): boolean {
  if (a.clearedAt || a.ticketId || a.parentAlarmId || underMaintenance) return false;
  if (!(settings.autoTicketScopes as readonly string[]).includes(a.scopeType)) return false;
  return now.getTime() - a.startedAt.getTime() >= settings.autoTicketDelayMinutes * 60_000;
}

/** "1 jam 25 menit", "40 detik", "2 hari 3 jam". */
export function formatAlarmDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} detik`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} menit`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} jam ${m % 60} menit` : `${h} jam`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} hari ${h % 24} jam` : `${d} hari`;
}

export interface TicketTexts {
  subject: string;
  description: string;
}

/** Subjek & deskripsi tiket otomatis: kode lingkup dan jumlah pelanggan terdampak (tanpa data pribadi). */
export function alarmTicketTexts(a: { scopeType: AlarmScopeType; title: string; detail: string | null; affectedCount: number; startedAt: Date }, scopeLabel: string, startedAtText: string): TicketTexts {
  return {
    subject: `[Alarm] ${a.title}`,
    description: [
      `Tiket dibuat otomatis oleh Sistem NOC.`,
      `Lingkup : ${ALARM_SCOPE_LABELS[a.scopeType]} ${scopeLabel}`,
      `Pelanggan terdampak : ${a.affectedCount}`,
      `Mulai : ${startedAtText}`,
      ...(a.detail ? [`Keterangan : ${a.detail}`] : []),
    ].join("\n"),
  };
}

export interface NotifyAlarm {
  title: string;
  severity: AlarmSeverity;
  scopeType: AlarmScopeType;
  scopeLabel: string;
  affectedCount: number;
  startedAt: Date;
  detail: string | null;
}

export interface AlarmMessageVariables {
  judul_alarm: string;
  severity: string;
  lokasi: string;
  jumlah_terdampak: string;
  waktu_mulai: string;
  detail: string;
}

const wib = (d: Date) => `${new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(d).replace(".", ":")} WIB`;
export const formatAlarmTime = wib;

/** Variabel template ALARM_NOC untuk satu alarm. */
export function alarmMessageVariables(a: NotifyAlarm): AlarmMessageVariables {
  return {
    judul_alarm: a.title,
    severity: ALARM_SEVERITY_LABELS[a.severity],
    lokasi: `${ALARM_SCOPE_LABELS[a.scopeType]} ${a.scopeLabel}`,
    jumlah_terdampak: a.scopeType === "router" ? "tidak diketahui" : String(a.affectedCount),
    waktu_mulai: wib(a.startedAt),
    detail: a.detail ?? "Pantau di ERP > NOC > Alarm.",
  };
}

/** Ringkasan satu pesan untuk banyak alarm yang naik dalam satu siklus. */
export function alarmDigestVariables(items: readonly NotifyAlarm[]): AlarmMessageVariables {
  const top = items.reduce((m, a) => (ALARM_SEVERITY_RANK[a.severity] > ALARM_SEVERITY_RANK[m] ? a.severity : m), "info" as AlarmSeverity);
  const earliest = items.reduce((m, a) => (a.startedAt.getTime() < m.getTime() ? a.startedAt : m), items[0]!.startedAt);
  const shown = items.slice(0, 10).map((a) => `- ${a.title} (${a.affectedCount} pelanggan)`);
  const more = items.length > shown.length ? [`- dan ${items.length - shown.length} alarm lain`] : [];
  return {
    judul_alarm: `${items.length} alarm baru terdeteksi`,
    severity: ALARM_SEVERITY_LABELS[top],
    lokasi: `${items.length} lokasi (lihat daftar di bawah)`,
    jumlah_terdampak: String(items.reduce((n, a) => n + (a.scopeType === "router" ? 0 : a.affectedCount), 0)),
    waktu_mulai: wib(earliest),
    detail: [...shown, ...more].join("\n"),
  };
}

export interface RecoveredAlarm {
  title: string;
  scopeType: AlarmScopeType;
  scopeLabel: string;
  affectedCount: number;
  startedAt: Date;
  clearedAt: Date;
}

export interface RecoveryMessageVariables {
  judul_alarm: string;
  lokasi: string;
  jumlah_terdampak: string;
  waktu_mulai: string;
  waktu_pulih: string;
  durasi: string;
}

/** Variabel template ALARM_NOC_PULIH; untuk banyak alarm sekaligus judulnya menjadi ringkasan dan lokasi berisi daftar. */
export function alarmRecoveryVariables(items: readonly RecoveredAlarm[]): RecoveryMessageVariables {
  if (items.length === 1) {
    const a = items[0]!;
    return {
      judul_alarm: a.title,
      lokasi: `${ALARM_SCOPE_LABELS[a.scopeType]} ${a.scopeLabel}`,
      jumlah_terdampak: a.scopeType === "router" ? "tidak diketahui" : String(a.affectedCount),
      waktu_mulai: wib(a.startedAt),
      waktu_pulih: wib(a.clearedAt),
      durasi: formatAlarmDuration(a.clearedAt.getTime() - a.startedAt.getTime()),
    };
  }
  const earliest = items.reduce((m, a) => (a.startedAt.getTime() < m.getTime() ? a.startedAt : m), items[0]!.startedAt);
  const latest = items.reduce((m, a) => (a.clearedAt.getTime() > m.getTime() ? a.clearedAt : m), items[0]!.clearedAt);
  const shown = items.slice(0, 10).map((a) => `${ALARM_SCOPE_LABELS[a.scopeType]} ${a.scopeLabel}`);
  if (items.length > shown.length) shown.push(`dan ${items.length - shown.length} lainnya`);
  return {
    judul_alarm: `${items.length} alarm sudah pulih`,
    lokasi: shown.join(", "),
    jumlah_terdampak: String(items.reduce((n, a) => n + (a.scopeType === "router" ? 0 : a.affectedCount), 0)),
    waktu_mulai: wib(earliest),
    waktu_pulih: wib(latest),
    durasi: formatAlarmDuration(latest.getTime() - earliest.getTime()),
  };
}
