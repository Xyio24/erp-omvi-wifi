import { ONU_IF, normalizeOnuPhase, outputLines, type OnuPhase } from "./common";

export interface OnuOfflineRecord {
  /** Waktu ONU lolos autentikasi/online, jam lokal OLT "YYYY-MM-DD HH:mm:ss"; null bila kosong. */
  authpassAt: string | null;
  /** Waktu ONU offline, jam lokal OLT; null bila masih online / kosong. */
  offlineAt: string | null;
  /** Penyebab offline, mis. "DyingGasp" atau "LOS". */
  cause: string | null;
}

export interface OnuDetailInfo {
  interface: string | null;
  pon: string | null;
  onuIndex: number | null;
  name: string | null;
  type: string | null;
  state: string | null;
  adminState: string | null;
  phase: OnuPhase | null;
  phaseRaw: string | null;
  configState: string | null;
  authMode: string | null;
  sn: string | null;
  description: string | null;
  vportMode: string | null;
  /** Jarak fiber OLT-ONU dalam meter. */
  distanceM: number | null;
  /** Lama online sejak autentikasi terakhir, dalam detik. */
  onlineDurationSec: number | null;
  /** Riwayat online/offline terbaru (baris dengan kedua waktu kosong dibuang). */
  history: OnuOfflineRecord[];
  /** Semua pasangan "Kunci: nilai" mentah, KECUALI kolom password. */
  fields: Record<string, string>;
}

const KV = /^([A-Za-z0-9][A-Za-z0-9 +/()._-]*?):\s*(.*)$/;
const TIME = String.raw`(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})`;
const HISTORY_ROW = new RegExp(String.raw`^(\d{1,3})\s+${TIME}\s+${TIME}(?:\s+(\S+))?$`);
const ZERO_TIME = /^0000-00-00/;

/** "3h 25m 10s" / "2d 1h 0m 5s" -> detik; format lain -> null. */
export function parseZteDuration(text: string): number | null {
  const m = /^(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?$/i.exec(text.trim());
  if (!m || m.slice(1).every((g) => g === undefined)) return null;
  const [d, h, min, s] = m.slice(1).map((g) => Number(g ?? 0)) as [number, number, number, number];
  return ((d * 24 + h) * 60 + min) * 60 + s;
}

const time = (t: string): string | null => (ZERO_TIME.test(t) ? null : t.replace(/\s+/, " "));
const text = (v: string | undefined): string | null => (v === undefined || v === "" || v === "N/A" ? null : v);

/** Parser bagian penting "show gpon onu detail-info gpon-onu_x/y/z:n". */
export function parseOnuDetailInfo(output: string): OnuDetailInfo {
  const fields: Record<string, string> = {};
  const history: OnuOfflineRecord[] = [];
  let inHistory = false;

  for (const raw of outputLines(output)) {
    const line = raw.trim();
    if (line === "") continue;
    if (/^-{5,}$/.test(line)) {
      inHistory = true;
      continue;
    }
    if (inHistory) {
      const h = HISTORY_ROW.exec(line);
      if (!h) continue;
      const rec = { authpassAt: time(h[2]!), offlineAt: time(h[3]!), cause: h[4] ?? null };
      if (rec.authpassAt !== null || rec.offlineAt !== null) history.push(rec);
      continue;
    }
    const kv = KV.exec(line);
    if (!kv) continue;
    const key = kv[1]!.trim();
    if (/pass\s*word|^pw$/i.test(key)) continue; // password registrasi tidak pernah disimpan
    fields[key] = kv[2]!.trim();
  }

  const iface = text(fields["ONU interface"]);
  const ifMatch = iface === null ? null : ONU_IF.exec(iface);
  const phaseRaw = text(fields["Phase state"]);
  const distance = /^(\d+(?:\.\d+)?)\s*m$/i.exec(fields["ONU Distance"] ?? "");
  const duration = text(fields["Online Duration"]);

  return {
    interface: iface,
    pon: ifMatch?.[1] ?? null,
    onuIndex: ifMatch ? Number(ifMatch[2]) : null,
    name: text(fields["Name"]),
    type: text(fields["Type"]),
    state: text(fields["State"]),
    adminState: text(fields["Admin state"]),
    phase: phaseRaw === null ? null : normalizeOnuPhase(phaseRaw),
    phaseRaw,
    configState: text(fields["Config state"]),
    authMode: text(fields["Authentication mode"]),
    sn: text(fields["Serial number"])?.toUpperCase() ?? null,
    description: text(fields["Description"]),
    vportMode: text(fields["Vport mode"]),
    distanceM: distance ? Number(distance[1]) : null,
    onlineDurationSec: duration === null ? null : parseZteDuration(duration),
    history,
    fields,
  };
}
