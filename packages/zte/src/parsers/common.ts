import { cleanTerminalOutput } from "../output";

/**
 * Status (phase state) ONU yang dinormalisasi. Nilai ini juga dipakai kolom
 * onu_state_samples.state dan pemetaan SNMP.
 */
export type OnuPhase = "working" | "los" | "dying_gasp" | "offline" | "sync_mib" | "logging" | "auth_failed" | "unknown";

const PHASES: Record<string, OnuPhase> = {
  working: "working",
  los: "los",
  dyinggasp: "dying_gasp",
  offline: "offline",
  syncmib: "sync_mib",
  logging: "logging",
  authfailed: "auth_failed",
  authfail: "auth_failed",
};

/** "DyingGasp" -> "dying_gasp", "OffLine" -> "offline", teks lain -> "unknown". */
export function normalizeOnuPhase(raw: string): OnuPhase {
  return PHASES[raw.toLowerCase().replace(/[\s_-]/g, "")] ?? "unknown";
}

/** Baris output yang sudah dibersihkan dari artefak terminal (paging, backspace, ANSI). */
export function outputLines(output: string): string[] {
  return cleanTerminalOutput(output).split("\n");
}

/** SN GPON: 4 huruf vendor + 8 hex (ZTEG00000001). */
export const SN_TOKEN = /^[A-Z]{4}[0-9A-F]{8}$/;
const PON = String.raw`(\d{1,2}\/\d{1,2}\/\d{1,2})`;
export const ONU_IF = new RegExp(String.raw`^gpon-onu_${PON}:(\d{1,3})$`);
export const OLT_IF = new RegExp(String.raw`^gpon-olt_${PON}$`);
export const PON_PATTERN = PON;

/** "-21.549" -> -21.549; "N/A" atau teks lain -> null. */
export function parseNumber(token: string | undefined): number | null {
  if (token === undefined) return null;
  const t = token.trim();
  return /^[-+]?\d+(?:\.\d+)?$/.test(t) ? Number(t) : null;
}
