import { outputLines } from "./common";

export interface OnuWanIpConfig {
  index: number;
  mode: string | null;
  username: string | null;
  /** RAHASIA: hanya untuk dibandingkan di worker, jangan disimpan/di-log. */
  password: string | null;
}

export interface OnuRunningConfig {
  /** Baris konfigurasi apa adanya (tanpa baris kosong dan pemisah "!"). Berisi password: samarkan sebelum disimpan. */
  lines: string[];
  wanIps: OnuWanIpConfig[];
  /** Nama SSID per port WiFi, mis. { "wifi_0/1": "NamaWifi" }. */
  ssids: Record<string, string>;
}

const WAN_IP = /^wan-ip\s+(\d+)\s+mode\s+(\S+)(?:\s+username\s+(\S+))?(?:\s+password\s+(\S+))?/i;
const SSID_NAME = /^ssid\s+ctrl\s+(\S+)\s+name\s+(\S+)/i;

/**
 * Parser "show onu running config gpon-onu_x/y/z:n". Bila perintah yang sama muncul dua kali (mis. wan-ip 1
 * ditulis ulang), yang terakhir yang berlaku.
 */
export function parseOnuRunningConfig(output: string): OnuRunningConfig {
  const lines: string[] = [];
  const wan = new Map<number, OnuWanIpConfig>();
  const ssids: Record<string, string> = {};
  for (const raw of outputLines(output)) {
    const line = raw.trim().replace(/\s+/g, " ");
    if (line === "" || line === "!" || /^building configuration/i.test(line)) continue;
    lines.push(line);
    const w = WAN_IP.exec(line);
    if (w) {
      const index = Number(w[1]);
      wan.set(index, { index, mode: w[2] ?? null, username: w[3] ?? null, password: w[4] ?? null });
      continue;
    }
    const s = SSID_NAME.exec(line);
    if (s) ssids[s[1]!] = s[2]!;
  }
  return { lines, wanIps: [...wan.values()], ssids };
}
