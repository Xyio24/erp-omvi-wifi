/**
 * Laporan harian kestabilan koneksi ke grup WhatsApp NOC (template LAPORAN_HARIAN_NOC).
 *
 * Penjadwal BullMQ (zona Asia/Jakarta) menjalankannya tiap hari pukul 16.00; tombol "Kirim sekarang" di
 * Pengaturan memasukkan job manual ke antrean yang sama. Worker hanya MEMBUAT pesan di message_outbox lewat
 * enqueueGroupMessage, jadi aturan kirim otomatis (mati sampai H0), jeda, dan batas harian berlaku seperti
 * pesan alarm. Laporan terjadwal paling banyak satu per tanggal bisnis (kunci idempoten dedupeKey).
 *
 * Hanya membaca database: tidak pernah menghubungi router, OLT, atau pelanggan. Angka diambil dari sampel poller
 * (traffic_samples, onu_optical) dan tabel alarm; aturan susunan teks ada di @omvi/core (noc-report.ts).
 */
import {
  BUSINESS_TIMEZONE,
  buildNocReportVariables,
  DEFAULT_MESSAGE_TEMPLATES,
  DEFAULT_NOC_REPORT_SETTINGS,
  NOC_REPORT_CRON,
  NOC_REPORT_LIMITS,
  NOC_REPORT_PERIOD_HOURS,
  NOC_REPORT_QUEUE,
  NOC_REPORT_TEMPLATE_KEY,
  nocReportDedupeKey,
  todayLocal,
  type NocReportFacts,
  type NocReportJobData,
  type NocReportSeverity,
  type OpticalThresholds,
} from "@omvi/core";
import { eq, sql, type Db, type DbOrTx } from "@omvi/db";
import { messageTemplates, settings as settingsTable } from "@omvi/db/schema";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readAlarmSettings } from "./alarm-data";
import { enqueueGroupMessage, type GroupMessageResult } from "./alarm-messages";

export const NOC_REPORT_SCHEDULER_ID = "noc-report-daily";

const HOUR = 3_600_000;
const SEVERITIES: readonly NocReportSeverity[] = ["critical", "major", "minor", "info"];

const SettingsSchema = z.object({ enabled: z.boolean() });

export async function readNocReportEnabled(db: DbOrTx): Promise<boolean> {
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "noc_report"));
  const parsed = SettingsSchema.safeParse(row?.value);
  return parsed.success ? parsed.data.enabled : DEFAULT_NOC_REPORT_SETTINGS.enabled;
}

const n = (v: unknown): number => Number(v ?? 0);

/**
 * Kumpulkan angka laporan untuk 24 jam sebelum `now`. Query dijalankan berurutan (handle bisa berupa
 * transaksi dengan satu koneksi). Hanya layanan berstatus aktif yang dihitung.
 */
export async function collectNocReportFacts(db: DbOrTx, now: Date, thresholds: Pick<OpticalThresholds, "rxWarnDbm" | "rxCritDbm">): Promise<NocReportFacts> {
  const since = new Date(now.getTime() - NOC_REPORT_PERIOD_HOURS * HOUR);
  const prevSince = new Date(since.getTime() - NOC_REPORT_PERIOD_HOURS * HOUR);
  const nowWindow = new Date(now.getTime() - 30 * 60_000);
  const opticalSince = new Date(now.getTime() - 2 * 24 * HOUR);

  const uptime = await db.execute<{ total: string; online: string; ptotal: string; ponline: string; monitored: string }>(sql`
    select
      count(*) filter (where ts.time >= ${since}) as total,
      count(*) filter (where ts.time >= ${since} and ts.online) as online,
      count(*) filter (where ts.time < ${since}) as ptotal,
      count(*) filter (where ts.time < ${since} and ts.online) as ponline,
      count(distinct ts.subscription_id) filter (where ts.time >= ${since}) as monitored
    from traffic_samples ts
    join subscriptions s on s.id = ts.subscription_id
    where s.status = 'active' and ts.time >= ${prevSince} and ts.time <= ${now}`);
  const u = uptime.rows[0]!;

  const activeTotal = n((await db.execute<{ c: string }>(sql`select count(*) as c from subscriptions where status = 'active'`)).rows[0]?.c);
  const latest = (
    await db.execute<{ online: string; offline: string }>(sql`
      select count(*) filter (where x.online) as online, count(*) filter (where not x.online) as offline
      from (
        select distinct on (ts.subscription_id) ts.online
        from traffic_samples ts join subscriptions s on s.id = ts.subscription_id
        where s.status = 'active' and ts.time >= ${nowWindow} and ts.time <= ${now}
        order by ts.subscription_id, ts.time desc
      ) x`)
  ).rows[0]!;

  const unstableRows = (
    await db.execute<{ code: string; transitions: string; off_share: number }>(sql`
      with t as (
        select ts.subscription_id, ts.online,
               lag(ts.online) over (partition by ts.subscription_id order by ts.time) as prev
        from traffic_samples ts join subscriptions s on s.id = ts.subscription_id
        where s.status = 'active' and ts.time >= ${since} and ts.time <= ${now}
      ), agg as (
        select subscription_id,
               count(*) filter (where prev is not null and online <> prev) as transitions,
               count(*) filter (where not online)::float / count(*) as off_share
        from t group by subscription_id
      )
      select c.code, a.transitions, a.off_share
      from agg a join subscriptions s on s.id = a.subscription_id join customers c on c.id = s.customer_id
      where a.transitions >= ${NOC_REPORT_LIMITS.flapTransitions} or a.off_share >= ${NOC_REPORT_LIMITS.longOfflineShare}`)
  ).rows;
  const flapping = unstableRows.filter((r) => n(r.transitions) >= NOC_REPORT_LIMITS.flapTransitions).sort((a, b) => n(b.transitions) - n(a.transitions));
  const longOff = unstableRows.filter((r) => Number(r.off_share) >= NOC_REPORT_LIMITS.longOfflineShare).sort((a, b) => Number(b.off_share) - Number(a.off_share));

  // Hanya alarm induk: anak (mis. ONU di bawah ODP) sudah diwakili alarm induknya
  const opened = (
    await db.execute<{ severity: string; c: string }>(sql`
      select severity, count(*) as c from alarms
      where parent_alarm_id is null and started_at >= ${since} and started_at <= ${now}
      group by severity`)
  ).rows;
  const counts = (
    await db.execute<{ cleared: string; open_now: string; unreachable: string }>(sql`
      select
        count(*) filter (where cleared_at >= ${since} and cleared_at <= ${now}) as cleared,
        count(*) filter (where cleared_at is null) as open_now,
        count(*) filter (where type in ('unreachable', 'stale_data') and started_at >= ${since} and started_at <= ${now}) as unreachable
      from alarms where parent_alarm_id is null`)
  ).rows[0]!;
  const top = (
    await db.execute<{ title: string; affected_count: number; started_at: Date | string; cleared_at: Date | string | null }>(sql`
      select title, affected_count, started_at, cleared_at from alarms
      where parent_alarm_id is null and started_at <= ${now} and (cleared_at is null or cleared_at >= ${since})
      order by affected_count desc, started_at asc
      limit ${NOC_REPORT_LIMITS.topAlarms}`)
  ).rows;

  const optical = (
    await db.execute<{ measured: string; warn: string; crit: string }>(sql`
      select count(*) as measured,
             count(*) filter (where x.rx < ${thresholds.rxCritDbm}) as crit,
             count(*) filter (where x.rx >= ${thresholds.rxCritDbm} and x.rx < ${thresholds.rxWarnDbm}) as warn
      from (
        select distinct on (o.subscription_id) o.onu_rx_dbm as rx
        from onu_optical o join subscriptions s on s.id = o.subscription_id
        where s.status = 'active' and o.onu_rx_dbm is not null and o.time >= ${opticalSince} and o.time <= ${now}
        order by o.subscription_id, o.time desc
      ) x`)
  ).rows[0]!;

  const tickets = (
    await db.execute<{ opened: string; still_open: string }>(sql`
      select count(distinct t.id) as opened,
             count(distinct t.id) filter (where t.status in ('open', 'in_progress', 'waiting_customer')) as still_open
      from alarms a join tickets t on t.id = a.ticket_id
      where a.started_at >= ${since} and a.started_at <= ${now}`)
  ).rows[0]!;

  // SQL mentah mengembalikan timestamp sebagai teks (bukan Date)
  const lastRaw = (await db.execute<{ t: Date | string | null }>(sql`select max(time) as t from traffic_samples where time <= ${now}`)).rows[0]?.t ?? null;
  const last = lastRaw === null ? null : new Date(lastRaw);

  const total = n(u.total);
  const ptotal = n(u.ptotal);
  const onlineNow = n(latest.online);
  const offlineNow = n(latest.offline);
  return {
    periodEnd: now,
    monitored: n(u.monitored),
    uptimePct: total > 0 ? (n(u.online) / total) * 100 : null,
    prevUptimePct: ptotal > 0 ? (n(u.ponline) / ptotal) * 100 : null,
    now: { online: onlineNow, offline: offlineNow, noData: Math.max(0, activeTotal - onlineNow - offlineNow) },
    unstable: { count: flapping.length, top: flapping.slice(0, NOC_REPORT_LIMITS.topCustomers).map((r) => ({ code: r.code, transitions: n(r.transitions) })) },
    longOffline: {
      count: longOff.length,
      top: longOff.slice(0, NOC_REPORT_LIMITS.topCustomers).map((r) => ({ code: r.code, offlineHours: Number(r.off_share) * NOC_REPORT_PERIOD_HOURS })),
    },
    alarms: {
      opened: Object.fromEntries(SEVERITIES.map((s) => [s, n(opened.find((r) => r.severity === s)?.c)])) as Record<NocReportSeverity, number>,
      cleared: n(counts.cleared),
      openNow: n(counts.open_now),
      top: top.map((r) => ({
        title: r.title,
        affected: r.affected_count,
        durationMs: (r.cleared_at === null ? now : new Date(r.cleared_at)).getTime() - new Date(r.started_at).getTime(),
        open: r.cleared_at === null,
      })),
    },
    optical: { measured: n(optical.measured), warn: n(optical.warn), crit: n(optical.crit) },
    tickets: { opened: n(tickets.opened), stillOpen: n(tickets.still_open) },
    data: { lastSampleAt: last, unreachableAlarms: n(counts.unreachable) },
  };
}

export type NocReportOutcome =
  | { status: "disabled" }
  | { status: "created" | "exists"; messageId: string; businessDate: string }
  | { status: "skipped"; reason: Extract<GroupMessageResult, { status: "skipped" }>["reason"] };

export interface NocReportDeps {
  db: Db;
  /** WAHA dikonfigurasi di environment worker? (alasan bila tidak) */
  waha: { configured: boolean; reason?: string };
  now?: () => Date;
}

/** Templat bawaan dimasukkan bila belum ada (instalasi lama tidak menjalankan seed ulang). */
async function ensureTemplate(db: DbOrTx): Promise<void> {
  const def = DEFAULT_MESSAGE_TEMPLATES.find((t) => t.key === NOC_REPORT_TEMPLATE_KEY);
  if (!def) throw new Error(`Template bawaan ${NOC_REPORT_TEMPLATE_KEY} tidak ditemukan`);
  await db
    .insert(messageTemplates)
    .values({ key: def.key, name: def.name, description: def.description, audience: def.audience, sendMode: def.defaultMode, body: def.body })
    .onConflictDoNothing({ target: messageTemplates.key });
}

export async function runNocReport(deps: NocReportDeps, data: NocReportJobData): Promise<NocReportOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  // Pengaturan mati hanya menghentikan jadwal; tombol "Kirim sekarang" tetap jalan
  if (data.trigger === "schedule" && !(await readNocReportEnabled(deps.db))) return { status: "disabled" };

  const rt = await readAlarmSettings(deps.db);
  await ensureTemplate(deps.db);
  const facts = await collectNocReportFacts(deps.db, now, rt.thresholds);
  const businessDate = todayLocal(now);
  const result = await enqueueGroupMessage(
    deps.db,
    {
      templateKey: NOC_REPORT_TEMPLATE_KEY,
      variables: buildNocReportVariables(facts),
      ref: { type: "noc_report", id: randomUUID() },
      dedupeKey: nocReportDedupeKey(data.trigger, businessDate, data.requestedAt ?? now.toISOString()),
    },
    { company: rt.company, whatsapp: rt.whatsapp, waha: deps.waha },
  );
  if (result.status === "skipped") return { status: "skipped", reason: result.reason };
  return { status: result.status, messageId: result.id, businessDate };
}

export function describeNocReport(o: NocReportOutcome): string {
  switch (o.status) {
    case "disabled":
      return "[laporan-noc] Laporan harian dimatikan di Pengaturan, dilewati.";
    case "created":
      return `[laporan-noc] Laporan ${o.businessDate} dibuat di antrean pesan.`;
    case "exists":
      return `[laporan-noc] Laporan ${o.businessDate} sudah pernah dibuat, tidak diulang.`;
    case "skipped":
      return `[laporan-noc] Laporan dilewati: ${o.reason} (cek Grup WhatsApp NOC di Pengaturan > WhatsApp).`;
  }
}

export interface NocReportRunner {
  queue: Queue;
  worker: Worker;
  close(): Promise<void>;
}

export async function startNocReportRunner(opts: {
  connection: ConnectionOptions;
  prefix: string;
  deps: NocReportDeps;
  queueName?: string;
  onResult?: (o: NocReportOutcome, data: NocReportJobData) => void;
  onError?: (e: unknown) => void;
}): Promise<NocReportRunner> {
  const name = opts.queueName ?? NOC_REPORT_QUEUE;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  await queue.upsertJobScheduler(
    NOC_REPORT_SCHEDULER_ID,
    { pattern: NOC_REPORT_CRON, tz: BUSINESS_TIMEZONE },
    {
      name: "laporan-harian",
      data: { trigger: "schedule" } satisfies NocReportJobData,
      opts: { removeOnComplete: { count: 14 }, removeOnFail: { count: 30 } },
    },
  );
  const worker = new Worker(
    name,
    async (job) => {
      const data = job.data as NocReportJobData;
      const outcome = await runNocReport(opts.deps, data);
      opts.onResult?.(outcome, data);
      return outcome;
    },
    { connection: opts.connection, prefix: opts.prefix, concurrency: 1 },
  );
  worker.on("failed", (_job, err) => opts.onError?.(err));
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();
  return {
    queue,
    worker,
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
