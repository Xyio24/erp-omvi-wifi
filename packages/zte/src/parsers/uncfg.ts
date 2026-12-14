import { OLT_IF, ONU_IF, SN_TOKEN, outputLines } from "./common";

export interface UncfgOnu {
  /** Port PON "1/1/1". */
  pon: string;
  /**
   * Nomor sementara dari OLT (gpon-onu_1/1/1:N). BUKAN nomor ONU untuk registrasi:
   * nomor registrasi dihitung dari nomor terpakai (nextFreeOnuIndex).
   */
  tempIndex: number | null;
  sn: string;
  /** Model/tipe yang dilaporkan ONU (kolom Model/Type), bila ada. */
  model: string | null;
  /** Kolom State (biasanya "unknown"), bila ada. */
  state: string | null;
}

/**
 * Parser "show gpon onu uncfg". Mendukung beberapa format firmware:
 *   OnuIndex  Sn  State                      (C320/C300 umum)
 *   OnuIndex  Type  Sn  Pw  State            (firmware lama)
 *   OltIndex  Model  SN  PW                  ("show pon onu uncfg", firmware baru)
 * Kolom password registrasi (PW) tidak pernah dikembalikan.
 * Output "No related information to show" menghasilkan daftar kosong.
 */
export function parseUncfgOnus(output: string): UncfgOnu[] {
  let hasModel = false;
  let hasState = false;
  const out: UncfgOnu[] = [];

  for (const line of outputLines(output)) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    const first = tokens[0];
    if (first === undefined) continue;

    if (/^(OnuIndex|OltIndex)$/i.test(first)) {
      const header = tokens.map((t) => t.toLowerCase());
      hasModel = header.includes("model") || header.includes("type");
      hasState = header.includes("state");
      continue;
    }

    const onu = ONU_IF.exec(first);
    const olt = onu ? null : OLT_IF.exec(first);
    const pon = onu?.[1] ?? olt?.[1];
    if (pon === undefined) continue;

    const snIdx = tokens.findIndex((t, i) => i > 0 && SN_TOKEN.test(t.toUpperCase()));
    if (snIdx === -1) continue;

    const between = tokens.slice(1, snIdx);
    const after = tokens.slice(snIdx + 1);
    out.push({
      pon,
      tempIndex: onu ? Number(onu[2]) : null,
      sn: tokens[snIdx]!.toUpperCase(),
      model: hasModel && between.length > 0 ? between.join(" ") : null,
      state: hasState && after.length > 0 ? after[after.length - 1]! : null,
    });
  }
  return out;
}
