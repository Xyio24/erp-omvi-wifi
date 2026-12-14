/**
 * Peta OID SNMP ZTE C320/C300 (enterprise 1.3.6.1.4.1.3902) untuk poller NOC.
 *
 * ============================================================================================
 *  PERLU VERIFIKASI dengan snmpwalk ke OLT asli.
 *  OID, rumus konversi, dan encoding ifIndex di bawah berasal dari referensi komunitas untuk
 *  ZXA10 C3xx dan BELUM dicocokkan dengan OLT OMVI. Firmware berbeda (V1.x / V2.0 / V2.1) bisa
 *  memakai tabel atau skala berbeda. Sebelum dipakai poller, jalankan dari server NOC:
 *    snmpwalk -v2c -c <community> <ip-olt> 1.3.6.1.4.1.3902.1012.3.28.2.1.4      (phase state)
 *    snmpwalk -v2c -c <community> <ip-olt> 1.3.6.1.4.1.3902.1012.3.50.12.1.1.10  (Rx di ONU)
 *    snmpwalk -v2c -c <community> <ip-olt> 1.3.6.1.4.1.3902.1015.1010.11.2.1.2   (Rx di OLT per ONU)
 *  lalu cocokkan dengan "show gpon onu state" dan "show pon power attenuation" untuk ONU yang
 *  sama. Setelah cocok, set `verified: true` lewat override (tanpa ubah kode).
 * ============================================================================================
 *
 * Semua nilai adalah KONFIGURASI (ZteSnmpProfile), bukan konstanta yang tersebar: poller cukup
 * memanggil getZteSnmpProfile(model, override) lalu fungsi-fungsi di bawah.
 */
import { ZteValidationError } from "./errors";
import { MAX_ONU_INDEX, formatPon, parsePon, type PonAddress } from "./pon";
import type { OnuPhase } from "./parsers/common";

export type ZteOltModel = "C320" | "C300";

export const ZTE_ENTERPRISE_OID = "1.3.6.1.4.1.3902";

/**
 * ifIndex port gpon-olt = base + (shelf - shelfBase) * shelfStep + slot * slotStep + port * portStep.
 * Contoh default: gpon-olt_1/1/1 -> 268501248 (0x10010100), gpon-olt_1/2/1 -> 268566784.
 */
export interface IfIndexEncoding {
  base: number;
  shelfBase: number;
  shelfStep: number;
  slotStep: number;
  portStep: number;
}

/** Suffix index OID: "pon.onu" = .<ifIndex>.<nomorOnu>, "pon.onu.1" = ditambah sub-index .1 */
export type OnuIndexSuffix = "pon.onu" | "pon.onu.1";

export interface OpticalPowerMetric {
  oid: string;
  index: OnuIndexSuffix;
  /** dBm = mentah * scale + offset */
  scale: number;
  offset: number;
  /** Nilai mentah yang berarti "tidak ada data" (mis. ONU offline). */
  invalidRaw: number[];
  /** Hasil konversi di luar rentang ini dianggap tidak valid (null). */
  validRangeDbm: [number, number];
}

export interface PhaseStateMetric {
  oid: string;
  index: OnuIndexSuffix;
  /** Nilai mentah (sebagai teks, supaya bisa disimpan sebagai JSON) -> status ONU. */
  values: Record<string, OnuPhase>;
}

export interface ZteSnmpProfile {
  model: ZteOltModel;
  enterpriseOid: string;
  /** false sampai dicocokkan dengan snmpwalk ke OLT asli. */
  verified: boolean;
  ifIndex: IfIndexEncoding;
  /** Phase state ONU (working / LOS / DyingGasp / OffLine ...). */
  onuPhaseState: PhaseStateMetric;
  /** Daya terima di ONU (downstream). */
  onuRxPower: OpticalPowerMetric;
  /** Daya pancar ONU (upstream). */
  onuTxPower: OpticalPowerMetric;
  /** Daya terima di OLT dari ONU tersebut (upstream). */
  oltRxPower: OpticalPowerMetric;
}

export type OnuMetricName = "onuPhaseState" | "onuRxPower" | "onuTxPower" | "oltRxPower";

const E = ZTE_ENTERPRISE_OID;

/** PERLU VERIFIKASI: lihat komentar di atas file. C300 & C320 sama-sama platform ZXA10. */
function defaultProfile(model: ZteOltModel): ZteSnmpProfile {
  return {
    model,
    enterpriseOid: E,
    verified: false,
    ifIndex: { base: 0x10000000, shelfBase: 1, shelfStep: 0x01000000, slotStep: 0x10000, portStep: 0x100 },
    onuPhaseState: {
      oid: `${E}.1012.3.28.2.1.4`,
      index: "pon.onu",
      values: {
        "1": "logging",
        "2": "los",
        "3": "sync_mib",
        "4": "working",
        "5": "dying_gasp",
        "6": "auth_failed",
        "7": "offline",
      },
    },
    onuRxPower: {
      oid: `${E}.1012.3.50.12.1.1.10`,
      index: "pon.onu.1",
      scale: 0.002,
      offset: -30,
      invalidRaw: [65535],
      validRangeDbm: [-50, 10],
    },
    onuTxPower: {
      oid: `${E}.1012.3.50.12.1.1.14`,
      index: "pon.onu.1",
      scale: 0.002,
      offset: -30,
      invalidRaw: [65535],
      validRangeDbm: [-50, 10],
    },
    oltRxPower: {
      oid: `${E}.1015.1010.11.2.1.2`,
      index: "pon.onu",
      scale: 0.001,
      offset: 0,
      invalidRaw: [-80000, 65535, 2147483647],
      validRangeDbm: [-50, 10],
    },
  };
}

export const ZTE_SNMP_PROFILES: Readonly<Record<ZteOltModel, Readonly<ZteSnmpProfile>>> = {
  C320: defaultProfile("C320"),
  C300: defaultProfile("C300"),
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type ZteSnmpProfileOverride = DeepPartial<Omit<ZteSnmpProfile, "model">>;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) return (override === undefined ? base : override) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = isPlainObject(out[k]) && isPlainObject(v) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

const OID = /^\d+(\.\d+)+$/;

function checkProfile(p: ZteSnmpProfile): void {
  const issues: string[] = [];
  const posInt = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n > 0;
  const { ifIndex: enc } = p;
  if (!Number.isInteger(enc.base) || enc.base < 0) issues.push("ifIndex.base harus bilangan bulat >= 0");
  if (!Number.isInteger(enc.shelfBase)) issues.push("ifIndex.shelfBase harus bilangan bulat");
  if (!posInt(enc.shelfStep) || !posInt(enc.slotStep) || !posInt(enc.portStep)) issues.push("ifIndex.*Step harus bilangan bulat > 0");
  for (const name of ["onuPhaseState", "onuRxPower", "onuTxPower", "oltRxPower"] as const) {
    const m = p[name];
    if (typeof m.oid !== "string" || !OID.test(m.oid)) issues.push(`${name}.oid harus OID numerik`);
    if (m.index !== "pon.onu" && m.index !== "pon.onu.1") issues.push(`${name}.index harus "pon.onu" atau "pon.onu.1"`);
  }
  for (const name of ["onuRxPower", "onuTxPower", "oltRxPower"] as const) {
    const m = p[name];
    if (!Number.isFinite(m.scale) || m.scale === 0 || !Number.isFinite(m.offset)) issues.push(`${name}.scale/offset tidak valid`);
    if (!Array.isArray(m.invalidRaw) || !Array.isArray(m.validRangeDbm) || m.validRangeDbm.length !== 2) {
      issues.push(`${name}.invalidRaw/validRangeDbm tidak valid`);
    }
  }
  if (issues.length > 0) throw new ZteValidationError(issues.map((message) => ({ param: "snmp", message })));
}

/**
 * Profil SNMP untuk model OLT (default C320), opsional ditimpa sebagian dari pengaturan,
 * mis. { onuRxPower: { scale: 0.01 }, verified: true }.
 */
export function getZteSnmpProfile(model: string = "C320", override?: ZteSnmpProfileOverride): ZteSnmpProfile {
  const key: ZteOltModel = model.toUpperCase().includes("C300") ? "C300" : "C320";
  const merged = deepMerge(structuredClone(ZTE_SNMP_PROFILES[key]) as ZteSnmpProfile, override ?? {});
  merged.model = key;
  checkProfile(merged);
  return merged;
}

const OVERRIDE_KEYS = ["enterpriseOid", "verified", "ifIndex", "onuPhaseState", "onuRxPower", "onuTxPower", "oltRxPower"] as const;

/** Override profil SNMP per model OLT, disimpan di pengaturan "noc_snmp_profile". */
export type ZteSnmpProfileOverrides = Partial<Record<ZteOltModel, ZteSnmpProfileOverride>>;

/**
 * Validasi nilai pengaturan "noc_snmp_profile": { "C320": { onuRxPower: { scale: 0.01 }, verified: true } }.
 * Hanya model C320/C300 dan kunci profil yang dikenal; hasil gabungan dengan profil bawaan harus lolos
 * validasi profil. Melempar ZteValidationError (pesan Indonesia) bila tidak valid.
 */
export function parseSnmpProfileOverrides(value: unknown): ZteSnmpProfileOverrides {
  const issues: { param: string; message: string }[] = [];
  const out: ZteSnmpProfileOverrides = {};
  if (!isPlainObject(value)) throw new ZteValidationError([{ param: "snmp", message: "harus berupa objek { C320: {...}, C300: {...} }" }]);
  for (const [model, override] of Object.entries(value)) {
    if (model !== "C320" && model !== "C300") {
      issues.push({ param: model, message: "model OLT harus C320 atau C300" });
      continue;
    }
    if (!isPlainObject(override)) {
      issues.push({ param: model, message: "override harus berupa objek" });
      continue;
    }
    const unknownKeys = Object.keys(override).filter((k) => !(OVERRIDE_KEYS as readonly string[]).includes(k));
    if (unknownKeys.length > 0) {
      issues.push({ param: model, message: `kunci tidak dikenal: ${unknownKeys.join(", ")}` });
      continue;
    }
    if ("verified" in override && typeof override.verified !== "boolean") {
      issues.push({ param: model, message: "verified harus true atau false" });
      continue;
    }
    try {
      getZteSnmpProfile(model, override as ZteSnmpProfileOverride);
      out[model] = override as ZteSnmpProfileOverride;
    } catch (error) {
      if (error instanceof ZteValidationError) issues.push(...error.issues.map((i) => ({ param: model, message: i.message })));
      else throw error;
    }
  }
  if (issues.length > 0) throw new ZteValidationError(issues);
  return out;
}

export function encodePonIfIndex(pon: string | PonAddress, enc: IfIndexEncoding): number {
  const a = typeof pon === "string" ? parsePon(pon) : pon;
  return enc.base + (a.shelf - enc.shelfBase) * enc.shelfStep + a.slot * enc.slotStep + a.port * enc.portStep;
}

/** Kebalikan encodePonIfIndex; null bila ifIndex bukan port gpon-olt menurut encoding ini. */
export function decodePonIfIndex(ifIndex: number, enc: IfIndexEncoding): PonAddress | null {
  if (!Number.isInteger(ifIndex) || ifIndex < enc.base) return null;
  let rest = ifIndex - enc.base;
  const shelf = Math.floor(rest / enc.shelfStep) + enc.shelfBase;
  rest %= enc.shelfStep;
  const slot = Math.floor(rest / enc.slotStep);
  rest %= enc.slotStep;
  const port = Math.floor(rest / enc.portStep);
  rest %= enc.portStep;
  if (rest !== 0 || shelf < 0 || slot < 0 || port < 1) return null;
  const address = { shelf, slot, port };
  return encodePonIfIndex(address, enc) === ifIndex ? address : null;
}

/** OID lengkap satu metrik untuk satu ONU, mis. "1.3.6.1.4.1.3902.1012.3.28.2.1.4.268501248.5". */
export function onuMetricOid(profile: ZteSnmpProfile, metric: OnuMetricName, pon: string, onuIndex: number): string {
  if (!Number.isInteger(onuIndex) || onuIndex < 1 || onuIndex > MAX_ONU_INDEX) {
    throw new ZteValidationError([{ param: "onu_index", message: `nomor ONU harus bilangan bulat 1-${MAX_ONU_INDEX}` }]);
  }
  const m = profile[metric];
  const suffix = m.index === "pon.onu.1" ? ".1" : "";
  return `${m.oid}.${encodePonIfIndex(pon, profile.ifIndex)}.${onuIndex}${suffix}`;
}

/** OID tabel (untuk snmpwalk/bulkwalk) satu metrik. */
export function metricTableOid(profile: ZteSnmpProfile, metric: OnuMetricName): string {
  return profile[metric].oid;
}

/** OID hasil walk -> { pon, onuIndex }; null bila bukan milik metrik ini. */
export function parseOnuMetricOid(
  profile: ZteSnmpProfile,
  metric: OnuMetricName,
  oid: string,
): { pon: string; onuIndex: number } | null {
  const m = profile[metric];
  const clean = oid.trim().replace(/^\./, "").replace(/^iso\./, "1.");
  if (!clean.startsWith(`${m.oid}.`)) return null;
  const parts = clean.slice(m.oid.length + 1).split(".");
  const expected = m.index === "pon.onu.1" ? 3 : 2;
  if (parts.length !== expected || parts.some((p) => !/^\d+$/.test(p))) return null;
  if (expected === 3 && parts[2] !== "1") return null;
  const address = decodePonIfIndex(Number(parts[0]), profile.ifIndex);
  const onuIndex = Number(parts[1]);
  if (!address || onuIndex < 1 || onuIndex > MAX_ONU_INDEX) return null;
  return { pon: formatPon(address), onuIndex };
}

/**
 * Nilai mentah SNMP -> bilangan bulat, atau null. Teks hanya diterima bila berupa bilangan bulat
 * desimal utuh: Number("") === 0, sehingga nilai kosong (ONU offline/OctetString kosong) tanpa
 * pengecekan ini menjadi daya optik palsu (0 dBm / -30 dBm).
 */
const toInt = (raw: number | string | bigint): number | null => {
  let n: number;
  if (typeof raw === "bigint") n = Number(raw);
  else if (typeof raw === "string") {
    const text = raw.trim();
    if (!/^[-+]?\d{1,15}$/.test(text)) return null;
    n = Number(text);
  } else n = raw;
  return Number.isSafeInteger(n) ? n : null;
};

/** Konversi nilai mentah SNMP daya optik -> dBm (3 desimal); null bila tidak ada data/tidak wajar. */
export function convertOpticalPower(metric: OpticalPowerMetric, raw: number | string | bigint): number | null {
  const n = toInt(raw);
  if (n === null || metric.invalidRaw.includes(n)) return null;
  const dbm = Math.round((n * metric.scale + metric.offset) * 1000) / 1000;
  const [min, max] = metric.validRangeDbm;
  return dbm >= min && dbm <= max ? dbm : null;
}

/** Konversi nilai mentah phase state -> status ONU ("unknown" bila tidak dikenal). */
export function convertPhaseState(metric: PhaseStateMetric, raw: number | string | bigint): OnuPhase {
  const n = toInt(raw);
  return n === null ? "unknown" : (metric.values[String(n)] ?? "unknown");
}
