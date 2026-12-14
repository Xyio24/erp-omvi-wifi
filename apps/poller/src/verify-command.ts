/**
 * Perintah verifikasi OID SNMP ZTE untuk NOC (read-only):
 *
 *   corepack pnpm --filter @omvi/poller verify-snmp -- --olt <nama|id> [--pon 1/1/1 ...] [--discover] [--limit 20] [--json]
 *
 * Membaca OLT terdaftar (alamat & community dari database), walk tabel profil SNMP, lalu mencetak
 * nilai mentah + hasil konversi per ONU untuk dicocokkan dengan "show gpon onu state" dan
 * "show pon power attenuation". Tidak menulis ke database/Valkey maupun ke OLT.
 */
import type { Db, SecretBox } from "@omvi/db";
import { formatPon, parsePon } from "@omvi/zte";
import { loadDevices } from "./devices";
import { errorText, type SecretRedactor } from "./log";
import { loadOnuMapping } from "./repo";
import { loadNocSettings, loadSnmpOverrides, profileResolver } from "./settings";
import { onuKey } from "./snmp/olt";
import { createNetSnmpClient, type SnmpClientFactory } from "./snmp/session";
import { formatVerifyReport, verifyOlt, type VerifyReport } from "./snmp/verify";

export interface VerifyCommandOptions {
  db: Db;
  box: SecretBox;
  redactor: SecretRedactor;
  /** Nama atau id OLT. */
  olt: string;
  /** Port PON "shelf/slot/port"; kosong = semua PON OLT di database. */
  pons?: readonly string[];
  discover?: boolean;
  limitPerPon?: number;
  json?: boolean;
  snmpFactory?: SnmpClientFactory;
  print: (line: string) => void;
}

/** Hasil: kode keluar proses (0 = laporan tercetak, 1 = gagal). */
export async function runVerifySnmp(options: VerifyCommandOptions): Promise<number> {
  const { print } = options;
  const inventory = await loadDevices(options.db, options.box, options.redactor, { oltFilter: options.olt });
  for (const p of inventory.problems) print(`! OLT ${p.name}: dilewati (${p.message})`);
  const olt = inventory.olts[0];
  if (!olt) {
    print(`OLT "${options.olt}" tidak ditemukan atau belum lengkap (butuh alamat manajemen + SNMP community v2c di Topologi).`);
    return 1;
  }

  let pons: string[];
  try {
    pons = (options.pons?.length ? [...options.pons] : olt.ponPorts.map((p) => `${p.shelf}/${p.slot}/${p.port}`)).map((p) => formatPon(parsePon(p)));
  } catch (error) {
    print(`Port PON tidak valid: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (pons.length === 0 && !options.discover) {
    print("OLT belum punya port PON di database. Beri --pon <shelf/slot/port> atau pakai --discover.");
    return 1;
  }

  const { settings } = await loadNocSettings(options.db);
  const { overrides, problem } = await loadSnmpOverrides(options.db);
  if (problem) print(`! ${problem}`);
  const profile = profileResolver(overrides)(olt.model);
  const mapping = await loadOnuMapping(options.db, olt.ponPorts);
  const idByPon = new Map(olt.ponPorts.map((p) => [`${p.shelf}/${p.slot}/${p.port}`, p.id]));

  const client = (options.snmpFactory ?? createNetSnmpClient)({
    host: olt.host,
    port: olt.port,
    community: olt.community,
    timeoutMs: settings.snmpTimeoutMs,
    retries: 1,
  });
  let report: VerifyReport;
  try {
    report = await verifyOlt(client, {
      profile,
      pons,
      ...(options.discover ? { discover: true } : {}),
      ...(options.limitPerPon ? { limitPerPon: options.limitPerPon } : {}),
      isRegistered: (pon, onuIndex) => {
        const ponId = idByPon.get(pon);
        return ponId !== undefined && mapping.has(onuKey(ponId, onuIndex));
      },
    });
  } catch (error) {
    print(`OLT ${olt.name} (${olt.host}:${olt.port}): GAGAL - ${errorText(error, options.redactor)}`);
    return 1;
  } finally {
    client.close();
  }

  if (options.json) print(options.redactor.redact(JSON.stringify({ olt: olt.name, profile, report }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)));
  else for (const line of formatVerifyReport(report, profile, `${olt.name} (${olt.host}:${olt.port})`)) print(line);
  return 0;
}
