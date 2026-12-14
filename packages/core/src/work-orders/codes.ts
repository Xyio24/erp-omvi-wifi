/**
 * Nomor work order: "WO-<JENIS>-<YYMM>-<NNNN>", mis. WO-PSB-2612-0001.
 * YYMM dihitung di zona Asia/Jakarta; nomor urut per jenis per bulan dari tabel counters
 * (dinaikkan di dalam transaksi pembuatan WO, jadi tidak ada nomor ganda).
 */
import { BUSINESS_TIMEZONE, todayLocal } from "../dates";
import { isWoType, type WoType } from "./status";

export const WO_CODE_PREFIX: Record<WoType, string> = {
  psb: "PSB",
  build_rk: "RK",
  build_odp: "ODP",
  open_area: "AREA",
  gangguan: "GGN",
  dismantle: "DSM",
  relocate: "PND",
  device_swap: "SWP",
};

const PREFIX_TO_TYPE = Object.fromEntries(Object.entries(WO_CODE_PREFIX).map(([t, p]) => [p, t])) as Record<string, WoType>;

const WO_CODE = /^WO-([A-Z]+)-(\d{4})-(\d{4,})$/;

/** "2612" untuk Desember 2026 (zona Asia/Jakarta). */
export function woYymm(now: Date = new Date(), timeZone = BUSINESS_TIMEZONE): string {
  const d = todayLocal(now, timeZone); // YYYY-MM-DD
  return `${d.slice(2, 4)}${d.slice(5, 7)}`;
}

/** Kunci baris di tabel counters, mis. "wo:PSB:2612". */
export function woCounterKey(type: WoType, yymm: string): string {
  return `wo:${WO_CODE_PREFIX[type]}:${yymm}`;
}

export function formatWoCode(type: WoType, yymm: string, seq: number): string {
  if (!/^\d{4}$/.test(yymm)) throw new Error(`YYMM tidak valid: ${yymm}`);
  if (!Number.isInteger(seq) || seq < 1) throw new Error(`Nomor urut WO harus bilangan bulat >= 1, didapat: ${seq}`);
  return `WO-${WO_CODE_PREFIX[type]}-${yymm}-${String(seq).padStart(4, "0")}`;
}

export function parseWoCode(code: string): { type: WoType; yymm: string; seq: number } | null {
  const m = WO_CODE.exec(code.trim());
  if (!m) return null;
  const type = PREFIX_TO_TYPE[m[1]!];
  if (!isWoType(type)) return null;
  return { type, yymm: m[2]!, seq: Number(m[3]) };
}
