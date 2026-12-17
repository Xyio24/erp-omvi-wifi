/**
 * Pemuat data mesin alarm: pengaturan, topologi ONU aktif, sampel terakhir poller (onu_state_samples,
 * onu_optical), baseline instalasi dan status poll perangkat. Hanya membaca; aturannya ada di @omvi/core (alarms.ts).
 * Worker tidak mengimpor kode API, jadi skema pengaturan dibaca ulang di sini dengan nilai bawaan yang aman.
 */
import {
  alarmSettingsSchema,
  DEFAULT_ALARM_SETTINGS,
  DEFAULT_HELPDESK_SETTINGS,
  DEFAULT_NOC_SETTINGS,
  DEFAULT_OPTICAL_THRESHOLDS,
  nocKeys,
  type AlarmSettings,
  type DeviceInput,
  type NocDeviceKind,
  type NocPollStatus,
  type NocSettings,
  type OnuInput,
  type OpticalThresholds,
  type TicketSlaHours,
  type TopologyData,
} from "@omvi/core";
import { sql, type DbOrTx } from "@omvi/db";
import { settings as settingsTable } from "@omvi/db/schema";
import type { Redis } from "ioredis";
import { z } from "zod";

export interface AlarmRuntimeSettings {
  noc: Pick<NocSettings, "enabled" | "onuStateIntervalSec" | "opticalIntervalSec" | "trafficIntervalSec">;
  alarms: AlarmSettings;
  thresholds: OpticalThresholds;
  slaHours: TicketSlaHours;
  whatsapp: { autoEnabled: boolean };
  company: { name: string; bankInfo: string };
}

const NocSchema = z.object({
  enabled: z.boolean(),
  onuStateIntervalSec: z.number().int().min(30).max(3600),
  opticalIntervalSec: z.number().int().min(60).max(86_400),
  trafficIntervalSec: z.number().int().min(60).max(3600),
});
const ThresholdSchema = z.object({ rxWarnDbm: z.number(), rxCritDbm: z.number(), rxHighDbm: z.number(), baselineDropDb: z.number() });
const SlaSchema = z.object({ slaHours: z.object({ urgent: z.number(), high: z.number(), normal: z.number(), low: z.number() }) });
const WhatsappSchema = z.object({ autoEnabled: z.boolean() });
const CompanySchema = z.object({ name: z.string().min(1), bankInfo: z.string() });

/**
 * Baca pengaturan. Pengaturan "noc" tidak valid atau belum ada = poller mati = mesin diam (bawaan nonaktif);
 * pengaturan "alarms" tidak valid jatuh ke bawaan yang aman (tiket & notifikasi mengikuti bawaan, bukan lebih agresif).
 */
export async function readAlarmSettings(db: DbOrTx): Promise<AlarmRuntimeSettings> {
  const rows = await db.select().from(settingsTable);
  const raw = new Map(rows.map((r) => [r.key, r.value]));
  const parse = <T>(schema: z.ZodType<T>, key: string, fallback: T): T => {
    const r = schema.safeParse(raw.get(key));
    return r.success ? r.data : fallback;
  };
  const noc = parse(NocSchema, "noc", { ...DEFAULT_NOC_SETTINGS });
  return {
    noc,
    alarms: parse(alarmSettingsSchema, "alarms", { ...DEFAULT_ALARM_SETTINGS }),
    thresholds: parse(ThresholdSchema, "optical_thresholds", { ...DEFAULT_OPTICAL_THRESHOLDS }),
    slaHours: parse(SlaSchema, "helpdesk", { ...DEFAULT_HELPDESK_SETTINGS }).slaHours,
    whatsapp: parse(WhatsappSchema, "whatsapp", { autoEnabled: false }),
    company: parse(CompanySchema, "company", { name: "OMVI NET", bankInfo: "" }),
  };
}

/** Layanan yang dianggap "ONU aktif": berlangganan aktif atau terisolir (ONU-nya tetap menyala) dan sudah terpetakan ke PON. */
const ACTIVE_STATUSES = sql`('active', 'isolated')`;

/** Topologi FTTH + ONU aktif. Query kecil (ratusan baris), dibaca penuh setiap siklus. */
export async function loadTopology(db: DbOrTx): Promise<TopologyData> {
  // Berurutan, bukan Promise.all: handle ini bisa berupa transaksi (satu koneksi); query serentak pada satu koneksi
  // dilarang di pg 9 dan hanya diantrekan di pg 8
  const onus = await db.execute<{ id: string; label: string; odp_id: string | null; pon_port_id: string | null }>(sql`
      select s.id, c.code as label, op.odp_id, s.pon_port_id
      from subscriptions s
      join customers c on c.id = s.customer_id
      left join odp_ports op on op.id = s.odp_port_id
      where s.status in ${ACTIVE_STATUSES} and (s.pon_port_id is not null or s.odp_port_id is not null)`);
  const odps = await db.execute<{ id: string; code: string; parent_odp_id: string | null; rk_id: string | null }>(sql`
      select d.id, d.code, d.parent_odp_id, rp.rk_id
      from odps d left join rk_ports rp on rp.id = d.rk_port_id`);
  const rks = await db.execute<{ id: string; code: string; pon_port_id: string | null }>(sql`
      select r.id, r.code, a.pon_port_id from rks r join areas a on a.id = r.area_id`);
  const pons = await db.execute<{ id: string; code: string; olt_id: string }>(sql`select id, code, olt_id from pon_ports`);
  const olts = await db.execute<{ id: string; name: string }>(sql`select id, name from olts`);
  return {
    onus: onus.rows.map((r) => ({ subscriptionId: r.id, label: r.label, odpId: r.odp_id, ponPortId: r.pon_port_id })),
    odps: odps.rows.map((r) => ({ id: r.id, code: r.code, parentOdpId: r.parent_odp_id, rkId: r.rk_id })),
    rks: rks.rows.map((r) => ({ id: r.id, code: r.code, ponPortId: r.pon_port_id })),
    pons: pons.rows.map((r) => ({ id: r.id, code: r.code, oltId: r.olt_id })),
    olts: olts.rows.map((r) => ({ id: r.id, name: r.name })),
  };
}

/**
 * Sampel terakhir per ONU (status & redaman) dalam jendela kesegaran + baseline instalasi (urutan sumber sama dengan
 * halaman "ONU bermasalah": install, technician, lainnya). Sampel lebih tua dari jendela dihilangkan (= tidak diketahui).
 */
export async function loadOnuInputs(db: DbOrTx, now: Date, stateMaxAgeMs: number, opticalMaxAgeMs: number): Promise<OnuInput[]> {
  const stateSince = new Date(now.getTime() - stateMaxAgeMs);
  const opticalSince = new Date(now.getTime() - opticalMaxAgeMs);
  // Berurutan: lihat catatan di loadTopology (satu koneksi transaksi)
  const states = await db.execute<{ subscription_id: string; time: Date; state: string }>(sql`
      select distinct on (subscription_id) subscription_id, time, state
      from onu_state_samples where time >= ${stateSince} and time <= ${now}
      order by subscription_id, time desc`);
  const optical = await db.execute<{ subscription_id: string; time: Date; rx: number | null }>(sql`
      select distinct on (subscription_id) subscription_id, time, onu_rx_dbm::float8 as rx
      from onu_optical where time >= ${opticalSince} and time <= ${now} and onu_rx_dbm is not null
      order by subscription_id, time desc`);
  const baselines = await db.execute<{ node_id: string; value_dbm: number }>(sql`
      select distinct on (node_id) node_id, value_dbm::float8 as value_dbm
      from power_readings
      where node_type = 'subscription' and kind = 'onu_rx' and source in ('install', 'technician', 'migration')
      order by node_id, case source when 'install' then 0 when 'technician' then 1 else 2 end, measured_at asc`);
  const byId = new Map<string, OnuInput>();
  const get = (id: string): OnuInput => {
    let o = byId.get(id);
    if (!o) {
      o = { subscriptionId: id, state: null, stateAt: null, rxDbm: null, opticalAt: null, baselineDbm: null };
      byId.set(id, o);
    }
    return o;
  };
  for (const r of states.rows) {
    const o = get(r.subscription_id);
    o.state = r.state;
    o.stateAt = new Date(r.time);
  }
  for (const r of optical.rows) {
    const o = get(r.subscription_id);
    o.rxDbm = r.rx;
    o.opticalAt = new Date(r.time);
  }
  for (const r of baselines.rows) {
    const o = byId.get(r.node_id);
    if (o) o.baselineDbm = r.value_dbm;
  }
  return [...byId.values()];
}

export interface DeviceRow {
  kind: NocDeviceKind;
  id: string;
  name: string;
}

/** OLT yang dipantau poller (alamat manajemen + community terisi) dan router PPPoE aktif. */
export async function loadMonitoredDevices(db: DbOrTx): Promise<DeviceRow[]> {
  const olts = await db.execute<{ id: string; name: string }>(sql`select id, name from olts where mgmt_host is not null and snmp_community_enc is not null order by name`);
  const routers = await db.execute<{ id: string; name: string }>(sql`select id, name from network_devices where active = true and kind = 'mikrotik' and username is not null and password_enc is not null order by name`);
  return [
    ...olts.rows.map((r) => ({ kind: "olt" as const, id: r.id, name: r.name })),
    ...routers.rows.map((r) => ({ kind: "router" as const, id: r.id, name: r.name })),
  ];
}

/** Pembaca status poll perangkat dari Valkey; null = Valkey tidak terbaca (status tidak diketahui, bukan "mati"). */
export type DeviceStatusReader = (devices: readonly DeviceRow[]) => Promise<Map<string, NocPollStatus | null> | null>;

export const statusKey = (d: Pick<DeviceRow, "kind" | "id">) => `${d.kind}:${d.id}`;

export function createValkeyStatusReader(redis: Redis, prefix: string, timeoutMs = 2000): DeviceStatusReader {
  const keys = nocKeys(prefix);
  return async (devices) => {
    if (devices.length === 0) return new Map();
    let timer: NodeJS.Timeout | undefined;
    try {
      const values = await Promise.race([
        redis.mget(...devices.map((d) => keys.status(d.kind, d.id))),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Valkey tidak membalas")), timeoutMs);
        }),
      ]);
      const out = new Map<string, NocPollStatus | null>();
      devices.forEach((d, i) => {
        let parsed: NocPollStatus | null = null;
        try {
          parsed = values[i] ? (JSON.parse(values[i]!) as NocPollStatus) : null;
        } catch {
          parsed = null;
        }
        out.set(statusKey(d), parsed);
      });
      return out;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Gabungkan perangkat + status poll menjadi masukan mesin. Perangkat tanpa status valid = "unknown". */
export function toDeviceInputs(devices: readonly DeviceRow[], statuses: Map<string, NocPollStatus | null> | null): DeviceInput[] {
  return devices.map((d) => {
    const s = statuses?.get(statusKey(d)) ?? null;
    const at = s ? new Date(s.at) : null;
    const valid = s && at && !Number.isNaN(at.getTime());
    return {
      scopeType: d.kind,
      scopeId: d.id,
      name: d.name,
      status: valid ? s.status : "unknown",
      at: valid ? at : null,
      failures: valid ? s.failures : 0,
    };
  });
}
