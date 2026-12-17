/**
 * Skenario alarm NOC dengan jam terkendali. Menjalankan mesin alarm NYATA (apps/worker/src/alarm-engine.ts) terhadap
 * database E2E, dengan sampel status ONU palsu yang kita sisipkan sendiri (poller/SNMP/OLT sungguhan tidak dipakai).
 *
 * Dua fase supaya spec bisa memeriksa UI di tengah:
 *   raise: siklus 0..3 (menit ke-0..3): ONU "los" -> setelah debounce (2 sampel baru) muncul SATU alarm ODP + anak ONU.
 *   delay: siklus 4..8: lewat jeda tiket otomatis (5 menit) -> tiket dibuat untuk alarm akar.
 *   reset: kosongkan alarm, hitungan debounce, sampel ONU milik skenario, dan batalkan tiket alarm yang masih aktif (supaya bisa diulang).
 *   clear: siklus 9..11, ONU "working" -> alarm ONU padam setelah 2 siklus, alarm ODP (kondisi turunan) satu siklus sesudahnya.
 * Pengaturan noc.enabled dinyalakan hanya selama siklus berjalan lalu dimatikan lagi, supaya siklus waktu-nyata worker
 * tidak ikut menghitung sampel sintetis ini.
 */
import { createDb, sql } from "@omvi/db";
import { createAlarmEngine, type CycleReport } from "../../../worker/src/alarm-engine";

const MIN = 60_000;

interface Args {
  phase: "reset" | "raise" | "delay" | "clear";
  base?: number;
  subscriptionIds: string[];
}

async function putSetting(db: ReturnType<typeof createDb>["db"], key: string, value: unknown) {
  await db.execute(sql`insert into settings (key, value) values (${key}, ${JSON.stringify(value)}::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()`);
}

export async function runAlarmScenario(args: Args) {
  const { db, pool } = createDb({ max: 2, applicationName: "omvi-e2e-alarm" });
  try {
    if (args.phase === "reset") {
      await db.execute(sql`delete from alarm_conditions`);
      await db.execute(sql`delete from alarms`);
      await db.execute(sql`update tickets set status = 'cancelled', cancel_reason = 'reset skenario E2E' where channel = 'alarm' and status in ('open', 'in_progress', 'waiting_customer')`);
      for (const subscriptionId of args.subscriptionIds) await db.execute(sql`delete from onu_state_samples where subscription_id = ${subscriptionId}`);
      return { reset: true };
    }
    // Dasar waktu: 9 menit lalu, supaya siklus terakhir (menit ke-8) masih sebelum "sekarang"
    const base = args.base ?? Math.floor((Date.now() - 9 * MIN) / MIN) * MIN;
    const range = args.phase === "raise" ? [0, 3] : args.phase === "delay" ? [4, 8] : [9, 11];
    const state = args.phase === "clear" ? "working" : "los";

    await putSetting(db, "noc", { enabled: true, onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300, snmpTimeoutMs: 3000, maxConcurrentDevices: 2 });
    await putSetting(db, "alarms", {
      enabled: true,
      debounceCycles: 2,
      clearCycles: 2,
      correlationPercent: 80,
      minOnus: 2,
      autoTicketScopes: ["odp", "rk", "pon", "olt"],
      autoTicketDelayMinutes: 5,
      autoResolveTicket: false,
      notifyScopes: ["odp", "rk", "pon", "olt", "router"],
      notifyMinIntervalMinutes: 15,
      digestThreshold: 3,
    });

    let clock = base;
    const engine = createAlarmEngine({
      db,
      readDeviceStatus: async () => new Map(),
      waha: { configured: false, reason: "WAHA tidak dikonfigurasi di E2E" },
      now: () => new Date(clock),
    });

    const reports: CycleReport[] = [];
    try {
      for (let i = range[0]!; i <= range[1]!; i++) {
        clock = base + i * MIN;
        const at = new Date(clock - 5_000);
        for (const subscriptionId of args.subscriptionIds) {
          await db.execute(sql`insert into onu_state_samples (time, subscription_id, state) values (${at}, ${subscriptionId}, ${state})`);
        }
        reports.push(await engine.runCycle());
      }
    } finally {
      await putSetting(db, "noc", { enabled: false, onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300, snmpTimeoutMs: 3000, maxConcurrentDevices: 2 });
    }
    return { base, cycles: reports.map((r) => (r.status === "ok" ? { raised: r.raised, cleared: r.cleared, tickets: r.tickets } : { status: r.status })) };
  } finally {
    await pool.end();
  }
}
