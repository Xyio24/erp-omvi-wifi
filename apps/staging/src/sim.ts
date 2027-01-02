/**
 * Simulator perangkat staging QA: router MikroTik (API TLS), OLT ZTE (telnet) dan agen SNMP OLT dalam satu proses.
 * HANYA untuk stack staging (infra/docker-compose.staging.yml): berjalan di jaringan Docker internal tanpa akses
 * keluar, jadi ERP staging tidak pernah bisa menjangkau router atau OLT asli. Semua data sintetis.
 *
 * Keadaan awal dibangun dari database staging saat proses mulai (profil paket, secret PPPoE, ONU terpasang).
 * Setelah itu ERP yang mengubahnya lewat perintah biasa (buat secret, isolir, daftar ONU). Setiap SYNC_MS:
 *   - profil paket baru dan ONU yang tercatat di database tetapi belum ada di OLT ditambahkan (teknisi memasang),
 *   - phase, redaman, dan sesi PPPoE mengikuti src/behavior.ts (stabil, lemah, putus-sambung, LOS, ODP gangguan),
 *   - beberapa ONU belum terdaftar (uncfg) dijaga tersedia untuk menguji aktivasi ONU.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createDb, sql } from "@omvi/db";
import { RouterOsSimulator, createTestCertificate } from "@omvi/mikrotik/testing";
import { getZteSnmpProfile } from "@omvi/zte";
import { ZteOltSimulator } from "@omvi/zte/testing";
import { cliPhase, snmpPhase, subscriberState, toRaw } from "./behavior";
import { startSnmpAgent, type SnmpOnuRow } from "./snmp-agent";

const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`${name} wajib diisi`);
  return v;
};

const LISTEN = env("STAGING_SIM_LISTEN", "0.0.0.0");
const DATA_DIR = env("STAGING_SIM_DATA_DIR", "/data");
const ROUTER_PORT = Number(env("STAGING_SIM_ROUTER_PORT", "8729"));
const OLT_TELNET_PORT = Number(env("STAGING_SIM_OLT_TELNET_PORT", "2323"));
const SNMP_PORT = Number(env("STAGING_SIM_SNMP_PORT", "161"));
const SYNC_MS = Number(env("STAGING_SIM_SYNC_MS", "20000"));
/** Jumlah ONU belum terdaftar yang dijaga tersedia di PON pertama. */
const UNCFG_TARGET = 3;

const log = (msg: string) => console.log(`[sim] ${msg}`);

/** Sertifikat TLS router disimpan di volume: sidik jarinya tetap antar restart dan dibaca seeder. */
function loadOrCreateCertificate(): { key: string; cert: string; fingerprint256: string } {
  mkdirSync(DATA_DIR, { recursive: true });
  const file = join(DATA_DIR, "router-tls.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as { key: string; cert: string; fingerprint256: string };
  const c = createTestCertificate({ commonName: "sim", dnsNames: ["sim"], validDays: 3650 });
  const value = { key: c.key, cert: c.cert, fingerprint256: c.fingerprint256 };
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  writeFileSync(join(DATA_DIR, "router-fingerprint.txt"), `${c.fingerprint256}\n`);
  return value;
}

interface SubRow {
  pppoe_username: string;
  status: string;
  profile: string | null;
  pon_code: string | null;
  onu_index: number | null;
  gpon_sn: string | null;
  odp_code: string | null;
  [key: string]: unknown;
}

const { db, pool } = createDb({ url: env("DATABASE_URL"), max: 2, applicationName: "omvi-staging-sim" });

async function loadSubscriptions(): Promise<SubRow[]> {
  const r = await db.execute<SubRow>(sql`
    select s.pppoe_username, s.status, p.mikrotik_profile as profile, pp.code as pon_code, s.onu_index,
           od.gpon_sn, o.code as odp_code
    from subscriptions s
    left join packages p on p.id = s.package_id
    left join pon_ports pp on pp.id = s.pon_port_id
    left join onu_devices od on od.id = s.onu_device_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps o on o.id = op.odp_id
    where s.status <> 'terminated'`);
  return r.rows;
}

async function loadProfiles(): Promise<{ profiles: string[]; isolateProfile: string | null }> {
  const pk = await db.execute<{ p: string }>(sql`select distinct mikrotik_profile as p from packages where mikrotik_profile is not null`);
  const iso = await db.execute<{ v: { isolateProfile?: string } | null }>(sql`select value as v from settings where key = 'isolation'`);
  return { profiles: pk.rows.map((r) => r.p), isolateProfile: iso.rows[0]?.v?.isolateProfile ?? null };
}

/** "1.1.1" (kode PON di ERP) -> "1/1/1" (CLI ZTE). */
const cliPon = (code: string) => code.replaceAll(".", "/");

const cert = loadOrCreateCertificate();
const router = await RouterOsSimulator.start({
  host: LISTEN,
  port: ROUTER_PORT,
  tls: { key: cert.key, cert: cert.cert },
  users: [{ name: env("STAGING_SIM_ROUTER_USER", "omvi-erp"), password: env("STAGING_SIM_ROUTER_PASSWORD") }],
  // Modem pelanggan dial ulang setelah sesinya diputus ERP (mis. ganti profil saat isolir)
  autoReconnect: true,
  emptyReplies: true,
});
router.setIdentity("RO-STAGING");
const olt = new ZteOltSimulator({
  hostname: "ZXAN-STAGING",
  username: env("STAGING_SIM_OLT_USER", "omvi-noc"),
  password: env("STAGING_SIM_OLT_PASSWORD"),
  listenHost: LISTEN,
  telnetPort: OLT_TELNET_PORT,
});
await olt.listenTelnet();
const snmpAgent = startSnmpAgent({ host: LISTEN, port: SNMP_PORT, community: env("STAGING_SIM_SNMP_COMMUNITY"), sysDescr: "ZXA10 C320 (simulator staging)" });
log(`router TLS :${ROUTER_PORT} (sidik jari ${cert.fingerprint256}), OLT telnet :${OLT_TELNET_PORT}, SNMP udp :${SNMP_PORT}`);

// --- Keadaan awal dari database (router "sudah berisi" secret pelanggan yang ada) ---
{
  const { profiles, isolateProfile } = await loadProfiles();
  for (const p of new Set([...profiles, ...(isolateProfile ? [isolateProfile] : [])])) router.addProfile({ name: p });
  let secrets = 0;
  for (const s of await loadSubscriptions()) {
    if (!["active", "isolated", "suspended"].includes(s.status)) continue;
    const profile = s.status === "isolated" && isolateProfile ? isolateProfile : (s.profile ?? "default");
    router.addSecret({ name: s.pppoe_username, profile: router.items("/ppp/profile").some((p) => p.name === profile) ? profile : "default", disabled: s.status === "suspended" });
    secrets++;
  }
  log(`keadaan awal: ${secrets} secret PPPoE dari database`);
}

let uncfgSeq = 1;
function topUpUncfg(): void {
  const pon = "1/1/1";
  while (olt.uncfg.filter((u) => u.pon === pon).length < UNCFG_TARGET) {
    olt.uncfg.push({ pon, sn: `ZTEGA${String(uncfgSeq++).padStart(7, "0")}`, model: "F609V3" });
  }
}

async function sync(): Promise<void> {
  const now = new Date();
  const { profiles, isolateProfile } = await loadProfiles();
  const known = new Set(router.items("/ppp/profile").map((p) => p.name));
  for (const p of [...profiles, ...(isolateProfile ? [isolateProfile] : [])]) if (!known.has(p)) router.addProfile({ name: p });

  const subs = await loadSubscriptions();
  const byUser = new Map(subs.map((s) => [s.pppoe_username, s]));
  const byOnuSlot = new Map<string, SubRow>();
  for (const s of subs) if (s.pon_code && s.onu_index) byOnuSlot.set(`${cliPon(s.pon_code)}:${s.onu_index}`, s);

  // ONU yang tercatat terpasang di ERP tetapi belum ada di OLT: teknisi sudah memasangnya di lapangan
  for (const [slot, s] of byOnuSlot) {
    if (!olt.onus.has(slot) && s.gpon_sn) olt.putOnu({ pon: cliPon(s.pon_code!), onuIndex: s.onu_index!, sn: s.gpon_sn, name: s.pppoe_username });
  }
  topUpUncfg();

  // Phase & redaman ONU
  const profile = getZteSnmpProfile("C320");
  const rows: SnmpOnuRow[] = [];
  const onuOnline = new Map<string, boolean>();
  for (const [slot, onu] of olt.onus) {
    const sub = byOnuSlot.get(slot);
    const key = sub?.pppoe_username ?? onu.sn;
    const st = subscriberState(key, now, { odpCode: sub?.odp_code ?? null });
    const working = onu.adminState === "enable" && st.phase === "working";
    onu.phase = onu.adminState === "enable" ? cliPhase(st.phase) : "OffLine";
    onu.onuRxDbm = working ? st.onuRxDbm : null;
    onu.onuTxDbm = working ? st.onuTxDbm : null;
    onu.oltRxDbm = working ? st.oltRxDbm : null;
    onu.onlineDurationSec = working ? onu.onlineDurationSec + Math.round(SYNC_MS / 1000) : 0;
    if (sub) onuOnline.set(sub.pppoe_username, working);
    const [shelf, slotNo, port] = onu.pon.split("/").map(Number) as [number, number, number];
    rows.push({
      pon: { shelf, slot: slotNo, port },
      onu: onu.onuIndex,
      phase: onu.adminState === "enable" ? snmpPhase(st.phase) : snmpPhase("offline"),
      onuRxRaw: toRaw(onu.onuRxDbm, profile.onuRxPower.scale, profile.onuRxPower.offset, 65535),
      onuTxRaw: toRaw(onu.onuTxDbm, profile.onuTxPower.scale, profile.onuTxPower.offset, 65535),
      oltRxRaw: toRaw(onu.oltRxDbm, profile.oltRxPower.scale, profile.oltRxPower.offset, -80000),
    });
  }
  snmpAgent.replaceOnus(rows);

  // Sesi PPPoE & traffic
  const online = new Set(router.sessions().map((s) => s.name));
  let up = 0;
  for (const secret of router.items("/ppp/secret")) {
    const name = secret.name ?? "";
    const sub = byUser.get(name);
    const st = subscriberState(name, now, { odpCode: sub?.odp_code ?? null, adminDisabled: secret.disabled === "true" });
    // Pelanggan dengan ONU terdaftar mengikuti keadaan ONU-nya; tanpa ONU terpetakan mengikuti model perilaku saja
    const want = st.pppoeOnline && (onuOnline.get(name) ?? true);
    try {
      if (want && !online.has(name)) router.connectSession(name);
      if (!want && online.has(name)) router.disconnectSession(name, { reconnect: false });
      if (want) {
        up++;
        router.setTraffic(`<pppoe-${name}>`, { rxBps: st.rxBps, txBps: st.txBps });
      }
    } catch (e) {
      console.error(`[sim] sesi ${name}:`, e instanceof Error ? e.message : e);
    }
  }
  log(`sinkron: ${olt.onus.size} ONU, ${up}/${router.items("/ppp/secret").length} sesi PPPoE tersambung`);
}

let timer: NodeJS.Timeout | undefined;
let stopping = false;
async function loop(): Promise<void> {
  try {
    await sync();
  } catch (e) {
    console.error("[sim] sinkron gagal:", e instanceof Error ? e.message : e);
  }
  if (!stopping) timer = setTimeout(() => void loop(), SYNC_MS);
}
await loop();

async function shutdown(signal: string) {
  stopping = true;
  clearTimeout(timer);
  log(`${signal} diterima, berhenti`);
  await Promise.allSettled([router.close(), olt.stop(), snmpAgent.close(), pool.end()]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
