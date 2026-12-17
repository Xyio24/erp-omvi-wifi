/**
 * Ukur job latar worker pada data sintetis uji beban (scripts/load-test): siklus mesin alarm, job harian penagihan
 * dan retensi Kotak Masuk. Hanya jalan di database berakhiran `_load` (pengaman yang sama dengan pembangkit data).
 * Tidak menyentuh Valkey, router, maupun WAHA: status perangkat dan antrean jaringan diganti fungsi palsu.
 *
 *   DATABASE_URL=postgres://.../omvi_x_load corepack pnpm --filter @omvi/worker bench:jobs [--rounds 3]
 */
import { assertLoadDatabase } from "@omvi/core";
import { createDb, sql } from "@omvi/db";
import { performance } from "node:perf_hooks";
import { createAlarmEngine } from "../src/alarm-engine";
import { createBillingJobsProcessor } from "../src/billing-jobs";
import { runInboxRetention } from "../src/inbox-retention";

const url = process.env.DATABASE_URL ?? "";
assertLoadDatabase(url);
const args = process.argv.slice(2);
const flag = (name: string, fallback: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};
const rounds = flag("rounds", 3);
const backlog = flag("inbox-backlog", 100_000);

const { db, pool } = createDb({ url, max: 4, applicationName: "omvi-bench-jobs" });
const lines: string[] = [];
const out = (s: string) => {
  lines.push(s);
  console.log(s);
};
const ms = (t0: number) => Math.round(performance.now() - t0);
const stats = (xs: number[]) => `min ${Math.min(...xs)} / median ${[...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]} / maks ${Math.max(...xs)} ms`;

// Digabung dengan nilai yang ada (bukan ditimpa): bagian lain bawaan seed tetap utuh sehingga API tetap bisa memvalidasinya
async function putSetting(key: string, value: unknown) {
  await db.execute(sql`insert into settings (key, value) values (${key}, ${JSON.stringify(value)}::jsonb)
    on conflict (key) do update set value = settings.value || excluded.value`);
}

async function count(table: string): Promise<number> {
  const r = await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`));
  return r.rows[0]?.n ?? 0;
}

try {
  const subs = await count("subscriptions");
  out(`Data: ${subs} layanan, ${await count("customers")} pelanggan`);

  // 1. Mesin alarm: nyalakan NOC + alarm di database uji beban, perangkat dianggap tak terbaca (null)
  await putSetting("noc", { enabled: true, onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300 });
  await putSetting("alarms", { enabled: true });
  // Sampel poll segar untuk semua layanan (3% LOS, 3% redaman jelek) supaya mesin alarm menilai ONU yang "hidup",
  // bukan melewatinya sebagai basi. Dihapus lagi di akhir.
  const freshFrom = new Date();
  await db.execute(sql`
    insert into onu_state_samples (time, subscription_id, state)
    select ${freshFrom}, s.id, (case when abs(hashtext(s.id::text)) % 100 < 3 then 'los' else 'working' end)
    from subscriptions s where s.status in ('active', 'isolated') and s.onu_device_id is not null`);
  await db.execute(sql`
    insert into onu_optical (time, subscription_id, onu_rx_dbm, onu_tx_dbm, olt_rx_dbm)
    select ${freshFrom}, s.id, case when abs(hashtext(s.id::text || 'rx')) % 100 < 3 then -29.5 else -22.0 end, 2.1, -23.4
    from subscriptions s where s.status in ('active', 'isolated') and s.onu_device_id is not null`);
  const engine = createAlarmEngine({ db, readDeviceStatus: async () => null, waha: { configured: false, reason: "bench" } });
  const alarm: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    const r = await engine.runCycle();
    alarm.push(ms(t0));
    if (i === 0) out(`Siklus alarm pertama: ${JSON.stringify(r.status === "ok" ? { raised: r.raised, cleared: r.cleared, updated: r.updated, stats: r.stats } : r)}`);
  }
  out(`Mesin alarm (1 siklus, interval produksi 60 dtk): ${stats(alarm)}`);

  // 2. Job harian penagihan (manual: tanpa batas satu kali per hari); jaringan palsu yang hanya menghitung
  let networkCalls = 0;
  await putSetting("isolation", { mode: "auto", isolateProfile: "ISOLIR", graceDays: 0, graceMonths: 3, runAt: "00:05" });
  await putSetting("billing_jobs", { enabled: true, isolationRunAt: "00:10", dismantleCandidateMonths: 3 });
  await putSetting("reminders", { offsetsDays: [2, 1], sendAt: "09:00" });
  await putSetting("whatsapp", { autoEnabled: false, minDelaySec: 8, maxDelaySec: 25, dailyLimit: 150 });
  const processor = createBillingJobsProcessor({
    db,
    enqueueNetwork: async () => {
      networkCalls++;
    },
    waha: { configured: false, reason: "bench" },
  });
  for (const job of ["isolation", "reminders", "deadline"] as const) {
    const t: number[] = [];
    let counts: unknown = null;
    for (let i = 0; i < rounds; i++) {
      const t0 = performance.now();
      const reports = await processor.run({ job, trigger: "manual", requestedBy: null });
      t.push(ms(t0));
      counts = reports.map((r) => ({ job: r.job, outcome: r.outcome, counts: r.counts }));
    }
    out(`Job penagihan "${job}" (1 hari, jadwal harian): ${stats(t)}; hasil terakhir ${JSON.stringify(counts)}`);
  }
  out(`Aksi jaringan yang diantrekan palsu selama bench: ${networkCalls}`);

  await db.execute(sql`delete from inbox_messages where waha_id like 'ltbench-%'`);
  // 3. Retensi Kotak Masuk: buat tumpukan pesan lama (14 bulan, di luar retensi bawaan 12 bulan) lalu hapus
  await db.execute(sql`
    insert into inbox_messages (id, conversation_id, waha_id, body, received_at, created_at)
    select gen_random_uuid(), c.id, 'ltbench-' || g || '-' || c.id, 'Pesan contoh uji beban', now() - interval '14 months', now() - interval '14 months'
    from (select id, row_number() over () as rn from inbox_conversations) c
    cross join generate_series(1, ${Math.ceil(backlog / Math.max(1, await count("inbox_conversations")))}) g`);
  const before = await count("inbox_messages");
  const t0 = performance.now();
  const r = await runInboxRetention(db);
  out(`Retensi Kotak Masuk: ${before} pesan sebelum, ${r.messages} pesan + ${r.conversations} percakapan + ${r.replies} balasan dihapus dalam ${ms(t0)} ms`);
  await db.execute(sql`delete from onu_state_samples where time >= ${freshFrom}`);
  await db.execute(sql`delete from onu_optical where time >= ${freshFrom}`);
} finally {
  await pool.end();
}
