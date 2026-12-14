import { MAX_ONU_INDEX } from "../pon";
import { PON_PATTERN, outputLines } from "./common";

export type OnuAuthMode = "sn" | "pw" | "loid" | "other";

export interface ConfiguredOnu {
  /** Port PON dari baris "interface gpon-olt_x/y/z" terdekat di atasnya. */
  pon: string | null;
  onuIndex: number;
  /** Tipe ONU di OLT, mis. "ALL" atau "ZTE-F609". */
  type: string;
  authMode: OnuAuthMode;
  /** SN bila registrasi memakai SN. Password/LOID registrasi tidak pernah dikembalikan. */
  sn: string | null;
}

const IFACE_LINE = new RegExp(String.raw`^interface\s+gpon-olt_${PON_PATTERN}$`, "i");
const ONU_LINE = /^onu\s+(\d{1,3})\s+type\s+(\S+)\s+(\S+)\s+(\S+)/i;

/** Parser "show running-config interface gpon-olt_x/y/z": ONU terdaftar + SN-nya. */
export function parseOltRunningConfig(output: string): ConfiguredOnu[] {
  let pon: string | null = null;
  const out: ConfiguredOnu[] = [];
  for (const raw of outputLines(output)) {
    const line = raw.trim();
    const iface = IFACE_LINE.exec(line);
    if (iface) {
      pon = iface[1]!;
      continue;
    }
    const m = ONU_LINE.exec(line);
    if (!m) continue;
    const onuIndex = Number(m[1]);
    if (onuIndex < 1 || onuIndex > MAX_ONU_INDEX) continue;
    const mode = m[3]!.toLowerCase();
    const authMode: OnuAuthMode = mode === "sn" ? "sn" : mode === "pw" ? "pw" : mode.startsWith("loid") ? "loid" : "other";
    out.push({ pon, onuIndex, type: m[2]!, authMode, sn: authMode === "sn" ? m[4]!.toUpperCase() : null });
  }
  return out;
}

/** Nomor ONU terpakai (unik, urut). `pon` opsional untuk menyaring output multi-port. */
export function usedOnuIndexes(onus: readonly ConfiguredOnu[], pon?: string): number[] {
  const set = new Set<number>();
  for (const o of onus) if (pon === undefined || o.pon === null || o.pon === pon) set.add(o.onuIndex);
  return [...set].sort((a, b) => a - b);
}
