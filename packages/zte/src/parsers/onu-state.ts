import { PON_PATTERN, normalizeOnuPhase, outputLines, type OnuPhase } from "./common";

export interface OnuStateRow {
  pon: string;
  onuIndex: number;
  adminState: string;
  omccState: string;
  phase: OnuPhase;
  /** Teks asli kolom Phase State, mis. "DyingGasp". */
  phaseRaw: string;
  /** Kolom Channel, mis. "1(GPON)". */
  channel: string | null;
}

const INDEX = new RegExp(String.raw`^(?:gpon-onu_)?${PON_PATTERN}:(\d{1,3})$`);

/**
 * Parser "show gpon onu state gpon-olt_x/y/z". Mendukung dua format firmware:
 *   OnuIndex  Admin State  OMCC State  Phase State  Channel      (V2.x)
 *   OnuIndex  Admin State  OMCC State  O7 State  Phase State     (V1.x, ada kolom O7)
 * Kolom ditentukan dari header; tanpa header, kolom phase dicari dari nilai yang dikenal.
 */
export function parseOnuStates(output: string): OnuStateRow[] {
  const out: OnuStateRow[] = [];
  /** null = belum ada header (tebak dari isi baris). */
  let hasO7: boolean | null = null;

  for (const raw of outputLines(output)) {
    const line = raw.trim();
    if (/^OnuIndex\b/i.test(line)) {
      hasO7 = /\bO7\b/i.test(line);
      continue;
    }
    const tokens = line.split(/\s+/);
    const m = INDEX.exec(tokens[0] ?? "");
    if (!m || tokens.length < 4) continue;

    let phaseAt = hasO7 ? 4 : 3;
    if (hasO7 === null && tokens.length >= 5 && normalizeOnuPhase(tokens[3]!) === "unknown" && normalizeOnuPhase(tokens[4]!) !== "unknown") {
      phaseAt = 4;
    }
    const phaseRaw = tokens[phaseAt];
    if (phaseRaw === undefined) continue;
    out.push({
      pon: m[1]!,
      onuIndex: Number(m[2]),
      adminState: tokens[1]!,
      omccState: tokens[2]!,
      phase: normalizeOnuPhase(phaseRaw),
      phaseRaw,
      channel: tokens[phaseAt + 1] ?? null,
    });
  }
  return out;
}
