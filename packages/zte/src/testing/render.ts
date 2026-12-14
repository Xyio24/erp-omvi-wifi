/**
 * Penyusun output CLI tiruan ZTE C320/C300 dari state simulator. Formatnya meniru output OLT
 * asli (kolom, pemisah, satuan) supaya parser diuji terhadap bentuk yang sama.
 */

export interface SimulatedOnuHistory {
  /** "YYYY-MM-DD HH:mm:ss" atau null (ditulis 0000-00-00 00:00:00). */
  authpassAt: string | null;
  offlineAt: string | null;
  cause?: string;
}

export interface SimulatedOnu {
  /** Port PON format CLI, mis. "1/1/1". */
  pon: string;
  onuIndex: number;
  sn: string;
  /** Tipe ONU di OLT, mis. "ALL". */
  type: string;
  name: string | null;
  description: string | null;
  adminState: "enable" | "disable";
  /** Phase seperti tertulis di OLT: working, LOS, DyingGasp, OffLine, syncMib, logging. */
  phase: string;
  /** Daya optik (dBm); null = N/A (ONU offline). */
  onuRxDbm: number | null;
  onuTxDbm: number | null;
  oltRxDbm: number | null;
  oltTxDbm: number | null;
  distanceM: number;
  onlineDurationSec: number;
  history: SimulatedOnuHistory[];
  /**
   * Perintah konfigurasi yang diterima di interface gpon-onu dan pon-onu-mng, apa adanya
   * (termasuk password PPPoE fiktif dari tes). Hanya untuk asersi tes.
   */
  config: string[];
  /** Berapa kali ONU di-reboot lewat perintah "reboot" di pon-onu-mng (untuk asersi tes). */
  rebootCount?: number;
}

export interface SimulatedUncfgOnu {
  pon: string;
  sn: string;
  /** Model yang dilaporkan ONU (opsional). */
  model?: string;
}

const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s.padEnd(n));
const dbm = (v: number | null) => (v === null ? "N/A" : v.toFixed(3));
const ZERO_TIME = "0000-00-00 00:00:00";

export const NO_INFORMATION = "%Code 32310-GPONSRV : No related information to show.";

export function renderUncfg(list: readonly SimulatedUncfgOnu[]): string[] {
  if (list.length === 0) return [NO_INFORMATION];
  const lines = [`${pad("OnuIndex", 25)}${pad("Sn", 20)}State`, "-".repeat(69)];
  const perPon = new Map<string, number>();
  for (const u of list) {
    const n = (perPon.get(u.pon) ?? 0) + 1;
    perPon.set(u.pon, n);
    lines.push(`${pad(`gpon-onu_${u.pon}:${n}`, 25)}${pad(u.sn, 20)}unknown`);
  }
  return lines;
}

export function renderOltRunningConfig(pon: string, onus: readonly SimulatedOnu[]): string[] {
  return [
    "Building configuration...",
    "!",
    `interface gpon-olt_${pon}`,
    "  no shutdown",
    "  linktrap disable",
    ...onus.map((o) => `  onu ${o.onuIndex} type ${o.type} sn ${o.sn}`),
    "!",
    "end",
  ];
}

export function renderOnuStates(onus: readonly SimulatedOnu[], total = 128): string[] {
  if (onus.length === 0) return [NO_INFORMATION];
  const lines = [
    `${pad("OnuIndex", 11)}${pad("Admin State", 13)}${pad("OMCC State", 12)}${pad("Phase State", 13)}Channel`,
    "-".repeat(62),
  ];
  for (const o of onus) {
    const omcc = o.phase.toLowerCase() === "working" ? "enable" : "disable";
    lines.push(`${pad(`${o.pon}:${o.onuIndex}`, 11)}${pad(o.adminState, 13)}${pad(omcc, 12)}${pad(o.phase, 13)}1(GPON)`);
  }
  lines.push(`ONU Number: ${onus.length}/${total}`);
  return lines;
}

export function renderAttenuation(o: SimulatedOnu): string[] {
  const att = (a: number | null, b: number | null) => (a === null || b === null ? "N/A" : Math.abs(a - b).toFixed(3));
  return [
    "           OLT                  ONU              Attenuation",
    "-".repeat(74),
    ` up      Rx :${pad(`${dbm(o.oltRxDbm)}(dbm)`, 18)}Tx:${pad(`${dbm(o.onuTxDbm)}(dbm)`, 18)}${att(o.onuTxDbm, o.oltRxDbm)}(dB)`,
    "",
    ` down    Tx :${pad(`${dbm(o.oltTxDbm)}(dbm)`, 18)}Rx:${pad(`${dbm(o.onuRxDbm)}(dbm)`, 18)}${att(o.oltTxDbm, o.onuRxDbm)}(dB)`,
  ];
}

function duration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${m}m ${sec % 60}s`;
}

export function renderOnuDetail(o: SimulatedOnu): string[] {
  const kv = (k: string, v: string) => `  ${pad(`${k}:`, 21)}${v}`;
  const online = o.phase.toLowerCase() === "working";
  const lines = [
    `${pad("ONU interface:", 23)}gpon-onu_${o.pon}:${o.onuIndex}`,
    kv("Name", o.name ?? `ONU-${o.pon}:${o.onuIndex}`),
    kv("Type", o.type),
    kv("State", "ready"),
    kv("Configured channel", "1(GPON)"),
    kv("Current channel", "1(GPON)"),
    kv("Admin state", o.adminState),
    kv("Phase state", o.phase),
    kv("Config state", "success"),
    kv("Authentication mode", "sn"),
    kv("SN Bind", "enable with SN check"),
    kv("Serial number", o.sn),
    kv("Password", ""),
    kv("Description", o.description ?? ""),
    kv("Vport mode", "gemport"),
    kv("DBA Mode", "Hybrid"),
    kv("ONU Status", "enable"),
    kv("OMCI BW Profile", "N/A"),
    kv("Line Profile", "N/A"),
    kv("Service Profile", "N/A"),
    kv("Alarm Profile", "N/A"),
    kv("Performance Profile", "N/A"),
    kv("ONU Distance", `${o.distanceM}m`),
    kv("Online Duration", online ? duration(o.onlineDurationSec) : "0h 0m 0s"),
    kv("FEC", "none"),
    kv("FEC actual mode", "none"),
    kv("1PPS+ToD", "disable"),
    kv("Auto replace", "disable"),
    "  Multicast promiscuous:disable",
    "-".repeat(42),
    "       Authpass Time          OfflineTime             Cause",
  ];
  for (let i = 0; i < 10; i++) {
    const h = o.history[i];
    const cols = `${pad(h?.authpassAt ?? ZERO_TIME, 23)}${pad(h?.offlineAt ?? ZERO_TIME, 24)}${h?.cause ?? ""}`;
    lines.push(`  ${String(i + 1).padStart(2)}   ${cols}`.trimEnd());
  }
  return lines;
}
