/**
 * Verifikasi OID SNMP ZTE (READ-ONLY, hanya GET/GETBULK): walk tabel profil pada satu OLT lalu
 * cetak per ONU nilai MENTAH dan hasil KONVERSI, berdampingan dengan perintah CLI OLT
 * ("show gpon onu state", "show pon power attenuation") yang dipakai NOC untuk mencocokkannya.
 * Bila ada yang tidak cocok, koreksi profil lewat pengaturan "noc_snmp_profile" (tanpa ubah kode).
 *
 * Fungsi ini murni di atas SnmpClient: tidak menyentuh database dan tidak menulis apa pun.
 */
import {
  convertOpticalPower,
  convertPhaseState,
  decodePonIfIndex,
  encodePonIfIndex,
  formatPon,
  parseOnuMetricOid,
  parsePon,
  showAttenuationCommand,
  showOnuStateCommand,
  type OnuMetricName,
  type ZteSnmpProfile,
} from "@omvi/zte";
import { SYS_DESCR_OID, SYS_UPTIME_OID } from "./olt";
import type { SnmpClient, SnmpValue } from "./session";

const OPTICAL_METRICS = ["onuRxPower", "oltRxPower", "onuTxPower"] as const;
const ALL_METRICS: readonly OnuMetricName[] = ["onuPhaseState", ...OPTICAL_METRICS];

export interface VerifyOnuRow {
  pon: string;
  onuIndex: number;
  /** Nilai mentah per metrik (null = tidak ada barisnya di tabel). */
  raw: Partial<Record<OnuMetricName, SnmpValue>>;
  /** Hasil konversi profil. */
  state: string | null;
  onuRxDbm: number | null;
  oltRxDbm: number | null;
  onuTxDbm: number | null;
  /** Layanan terdaftar di ERP untuk (PON, nomor ONU) ini; null bila daftar tidak diberikan. */
  registered: boolean | null;
}

export interface VerifyPonReport {
  pon: string;
  ifIndex: number;
  /** Perintah CLI OLT untuk mencocokkan status seluruh PON. */
  cliStateCommand: string;
  rows: VerifyOnuRow[];
  /** OID hasil walk yang tidak bisa didekode dengan profil (ifIndex/format indeks salah?). */
  unparsedOids: string[];
  walkErrors: string[];
}

export interface DiscoveredIfIndex {
  ifIndex: number;
  /** "shelf/slot/port" bila ifIndex dikenali oleh encoding profil. */
  pon: string | null;
  rows: number;
}

export interface VerifyReport {
  sysDescr: string | null;
  sysUptimeSeconds: number | null;
  pons: VerifyPonReport[];
  /** Hanya bila discover = true: ifIndex yang muncul di tabel phase state. */
  discovered: DiscoveredIfIndex[] | null;
  /** Temuan otomatis (dugaan masalah profil), untuk dibaca NOC. */
  findings: string[];
}

export interface VerifyOptions {
  profile: ZteSnmpProfile;
  /** Port PON "shelf/slot/port" yang diperiksa. */
  pons: readonly string[];
  /** Walk seluruh tabel phase state untuk melihat ifIndex mana saja yang ada. */
  discover?: boolean;
  /** Maks. ONU per PON yang dilaporkan (bawaan semua). */
  limitPerPon?: number;
  /** Penanda "layanan terdaftar" per (PON, nomor ONU). */
  isRegistered?: (pon: string, onuIndex: number) => boolean;
}

const ticksToSeconds = (v: SnmpValue | undefined) => (typeof v === "number" && v >= 0 ? Math.floor(v / 100) : null);

export async function verifyOlt(client: SnmpClient, options: VerifyOptions): Promise<VerifyReport> {
  const { profile } = options;
  const [descr, uptime] = await client.get([SYS_DESCR_OID, SYS_UPTIME_OID]);
  const report: VerifyReport = {
    sysDescr: typeof descr?.value === "string" ? descr.value.slice(0, 300) : null,
    sysUptimeSeconds: ticksToSeconds(uptime?.value),
    pons: [],
    discovered: null,
    findings: [],
  };

  for (const pon of options.pons) {
    const address = parsePon(pon);
    const label = formatPon(address);
    const ifIndex = encodePonIfIndex(address, profile.ifIndex);
    const byOnu = new Map<number, VerifyOnuRow>();
    const unparsed: string[] = [];
    const walkErrors: string[] = [];

    for (const metric of ALL_METRICS) {
      let varbinds;
      try {
        varbinds = await client.walk(`${profile[metric].oid}.${ifIndex}`);
      } catch (error) {
        walkErrors.push(`${metric}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      for (const vb of varbinds) {
        const parsed = parseOnuMetricOid(profile, metric, vb.oid);
        if (!parsed || parsed.pon !== label) {
          if (unparsed.length < 10) unparsed.push(vb.oid);
          continue;
        }
        let row = byOnu.get(parsed.onuIndex);
        if (!row) {
          row = {
            pon: label,
            onuIndex: parsed.onuIndex,
            raw: {},
            state: null,
            onuRxDbm: null,
            oltRxDbm: null,
            onuTxDbm: null,
            registered: options.isRegistered ? options.isRegistered(label, parsed.onuIndex) : null,
          };
          byOnu.set(parsed.onuIndex, row);
        }
        row.raw[metric] = vb.value;
        if (vb.value === null) continue;
        if (metric === "onuPhaseState") row.state = convertPhaseState(profile.onuPhaseState, vb.value);
        else if (metric === "onuRxPower") row.onuRxDbm = convertOpticalPower(profile.onuRxPower, vb.value);
        else if (metric === "oltRxPower") row.oltRxDbm = convertOpticalPower(profile.oltRxPower, vb.value);
        else row.onuTxDbm = convertOpticalPower(profile.onuTxPower, vb.value);
      }
    }

    const rows = [...byOnu.values()].sort((a, b) => a.onuIndex - b.onuIndex);
    report.pons.push({
      pon: label,
      ifIndex,
      cliStateCommand: showOnuStateCommand(label),
      rows: options.limitPerPon ? rows.slice(0, options.limitPerPon) : rows,
      unparsedOids: unparsed,
      walkErrors,
    });
    report.findings.push(...diagnose(label, profile, rows, unparsed, walkErrors));
  }

  if (options.discover) {
    try {
      const all = await client.walk(profile.onuPhaseState.oid);
      const counts = new Map<number, number>();
      const prefix = `${profile.onuPhaseState.oid}.`;
      for (const vb of all) {
        if (!vb.oid.startsWith(prefix)) continue;
        const ifIndex = Number(vb.oid.slice(prefix.length).split(".")[0]);
        if (Number.isInteger(ifIndex)) counts.set(ifIndex, (counts.get(ifIndex) ?? 0) + 1);
      }
      report.discovered = [...counts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([ifIndex, rows]) => {
          const address = decodePonIfIndex(ifIndex, profile.ifIndex);
          return { ifIndex, pon: address ? formatPon(address) : null, rows };
        });
      if (report.discovered.length === 0) report.findings.push("Tabel phase state kosong: OID phase state salah atau community tidak berhak membaca.");
      for (const d of report.discovered) {
        if (d.pon === null) report.findings.push(`ifIndex ${d.ifIndex} (${d.rows} baris) tidak dikenali encoding ifIndex profil: periksa ifIndex.base/step.`);
      }
    } catch (error) {
      report.findings.push(`Walk seluruh tabel phase state gagal: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return report;
}

/** Dugaan masalah profil dari bentuk data (bukan pengganti pencocokan manual dengan CLI). */
function diagnose(pon: string, profile: ZteSnmpProfile, rows: readonly VerifyOnuRow[], unparsed: readonly string[], walkErrors: readonly string[]): string[] {
  const out: string[] = [];
  for (const e of walkErrors) out.push(`PON ${pon}: walk gagal (${e})`);
  if (unparsed.length > 0) out.push(`PON ${pon}: ${unparsed.length}+ OID tidak bisa didekode (contoh ${unparsed[0]}): periksa ifIndex.*/index pada profil.`);
  if (rows.length === 0 && walkErrors.length < ALL_METRICS.length) {
    out.push(`PON ${pon}: tidak ada baris. Cocokkan nomor port PON dan ifIndex.base, atau PON ini memang kosong.`);
    return out;
  }
  const withState = rows.filter((r) => r.raw.onuPhaseState !== undefined);
  const unknownState = withState.filter((r) => r.state === "unknown");
  if (withState.length > 0 && unknownState.length === withState.length) {
    out.push(`PON ${pon}: semua nilai phase state (${String(unknownState[0]!.raw.onuPhaseState)}) tidak ada di tabel nilai profil: koreksi onuPhaseState.values.`);
  } else if (unknownState.length > 0) {
    out.push(`PON ${pon}: ${unknownState.length} ONU memakai nilai phase state di luar tabel profil (contoh ${String(unknownState[0]!.raw.onuPhaseState)}).`);
  }
  for (const metric of OPTICAL_METRICS) {
    const present = rows.filter((r) => r.raw[metric] !== undefined && r.raw[metric] !== null);
    const converted = present.filter((r) => (metric === "onuRxPower" ? r.onuRxDbm : metric === "oltRxPower" ? r.oltRxDbm : r.onuTxDbm) !== null);
    if (present.length > 0 && converted.length === 0) {
      out.push(`PON ${pon}: ${metric} terbaca (${present.length} ONU) tetapi tidak ada yang lolos konversi (${profile[metric].validRangeDbm.join(" s/d ")} dBm): periksa scale/offset.`);
    }
  }
  return out;
}

const pad = (v: string | number | null, width: number) => String(v ?? "-").padEnd(width);
const dbm = (v: number | null) => (v === null ? "-" : v.toFixed(2));

/** Teks laporan untuk terminal NOC. */
export function formatVerifyReport(report: VerifyReport, profile: ZteSnmpProfile, oltLabel: string): string[] {
  const lines: string[] = [];
  lines.push(`Verifikasi SNMP OLT ${oltLabel} (hanya membaca; tidak ada perintah tulis)`);
  lines.push(`sysDescr : ${report.sysDescr ?? "-"}`);
  lines.push(`uptime   : ${report.sysUptimeSeconds === null ? "-" : `${report.sysUptimeSeconds} detik`}`);
  lines.push("");
  lines.push(`Profil model ${profile.model} (verified=${profile.verified})`);
  lines.push(`  phase state : ${profile.onuPhaseState.oid}.<ifIndex>.<onu>  nilai: ${Object.entries(profile.onuPhaseState.values).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  for (const metric of OPTICAL_METRICS) {
    const m = profile[metric];
    lines.push(`  ${metric.padEnd(11)} : ${m.oid}.<ifIndex>.<onu>${m.index === "pon.onu.1" ? ".1" : ""}  dBm = mentah * ${m.scale} + ${m.offset}  (tidak valid: ${m.invalidRaw.join(", ")})`);
  }
  lines.push(`  ifIndex     : base ${profile.ifIndex.base}, shelf ${profile.ifIndex.shelfBase}+${profile.ifIndex.shelfStep}, slot*${profile.ifIndex.slotStep}, port*${profile.ifIndex.portStep}`);

  if (report.discovered) {
    lines.push("");
    lines.push("ifIndex yang ada di tabel phase state:");
    if (report.discovered.length === 0) lines.push("  (kosong)");
    for (const d of report.discovered) lines.push(`  ${pad(d.ifIndex, 12)} ${d.pon ? `= PON ${d.pon}` : "= TIDAK DIKENALI"} (${d.rows} baris)`);
  }

  for (const p of report.pons) {
    lines.push("");
    lines.push(`=== PON ${p.pon} (ifIndex ${p.ifIndex}) | ${p.rows.length} ONU ===`);
    lines.push(`Bandingkan di OLT: ${p.cliStateCommand}`);
    lines.push(
      [
        pad("ONU", 4), pad("terdaftar", 9), pad("state mentah", 12), pad("state", 12),
        pad("onuRx mentah", 12), pad("onuRx dBm", 9), pad("oltRx mentah", 12), pad("oltRx dBm", 9), pad("onuTx mentah", 12), pad("onuTx dBm", 9),
      ].join(" | "),
    );
    for (const r of p.rows) {
      lines.push(
        [
          pad(r.onuIndex, 4), pad(r.registered === null ? "-" : r.registered ? "ya" : "tidak", 9),
          pad(raw(r.raw.onuPhaseState), 12), pad(r.state, 12),
          pad(raw(r.raw.onuRxPower), 12), pad(dbm(r.onuRxDbm), 9),
          pad(raw(r.raw.oltRxPower), 12), pad(dbm(r.oltRxDbm), 9),
          pad(raw(r.raw.onuTxPower), 12), pad(dbm(r.onuTxDbm), 9),
        ].join(" | "),
      );
    }
    const sample = p.rows.slice(0, 3);
    if (sample.length > 0) {
      lines.push("Cocokkan redaman di OLT (bandingkan Rx/Tx dengan kolom dBm di atas):");
      for (const r of sample) lines.push(`  ${showAttenuationCommand(p.pon, r.onuIndex)}`);
    }
    for (const oid of p.unparsedOids.slice(0, 3)) lines.push(`  ! OID tidak bisa didekode: ${oid}`);
    for (const e of p.walkErrors) lines.push(`  ! walk gagal: ${e}`);
  }

  lines.push("");
  if (report.findings.length === 0) lines.push("Temuan otomatis: tidak ada. Tetap cocokkan nilainya dengan CLI OLT sebelum profil ditandai verified.");
  else {
    lines.push("Temuan otomatis:");
    for (const f of report.findings) lines.push(`  - ${f}`);
  }
  return lines;
}

function raw(v: SnmpValue | undefined): string {
  if (v === undefined) return "-";
  if (v === null) return "null";
  return typeof v === "string" ? JSON.stringify(v.slice(0, 20)) : String(v);
}
