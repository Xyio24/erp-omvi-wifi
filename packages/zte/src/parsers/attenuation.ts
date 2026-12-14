import { outputLines, parseNumber } from "./common";

export interface OnuAttenuation {
  /** Arah upstream: ONU memancar (Tx), OLT menerima (Rx). */
  up: { oltRxDbm: number | null; onuTxDbm: number | null; attenuationDb: number | null };
  /** Arah downstream: OLT memancar (Tx), ONU menerima (Rx). */
  down: { oltTxDbm: number | null; onuRxDbm: number | null; attenuationDb: number | null };
}

const VAL = String.raw`(-?\d+(?:\.\d+)?|N\/A)`;
const UP = new RegExp(String.raw`^up\s+Rx\s*:\s*${VAL}\s*\(dbm\)\s+Tx\s*:\s*${VAL}\s*\(dbm\)(?:\s+${VAL}\s*\(dB\))?`, "i");
const DOWN = new RegExp(String.raw`^down\s+Tx\s*:\s*${VAL}\s*\(dbm\)\s+Rx\s*:\s*${VAL}\s*\(dbm\)(?:\s+${VAL}\s*\(dB\))?`, "i");

/**
 * Parser "show pon power attenuation gpon-onu_x/y/z:n". Nilai "N/A" (ONU offline) menjadi null.
 * Mengembalikan null bila baris up/down tidak ditemukan.
 */
export function parseAttenuation(output: string): OnuAttenuation | null {
  let up: OnuAttenuation["up"] | null = null;
  let down: OnuAttenuation["down"] | null = null;
  for (const raw of outputLines(output)) {
    const line = raw.trim();
    const u = UP.exec(line);
    if (u) {
      up = { oltRxDbm: parseNumber(u[1]), onuTxDbm: parseNumber(u[2]), attenuationDb: parseNumber(u[3]) };
      continue;
    }
    const d = DOWN.exec(line);
    if (d) down = { oltTxDbm: parseNumber(d[1]), onuRxDbm: parseNumber(d[2]), attenuationDb: parseNumber(d[3]) };
  }
  if (!up && !down) return null;
  return {
    up: up ?? { oltRxDbm: null, onuTxDbm: null, attenuationDb: null },
    down: down ?? { oltTxDbm: null, onuRxDbm: null, attenuationDb: null },
  };
}
