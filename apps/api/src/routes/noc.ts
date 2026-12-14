/**
 * Endpoint baca NOC (data dikumpulkan apps/poller): ringkasan status ONU & PPPoE, status perangkat,
 * perubahan status ONU terbaru, serta riwayat redaman/traffic/status per layanan untuk grafik.
 * Hanya role NOC & admin (owner/super admin selalu boleh). Semua endpoint read-only.
 */
import {
  DEFAULT_NOC_SETTINGS,
  NOC_BUCKET_INTERVAL,
  NOC_MAX_RANGE_MS,
  ONU_STATES,
  opticalResolution,
  trafficResolution,
  type OnuState,
} from "@omvi/core";
import { and, asc, eq, isNotNull, sql } from "@omvi/db";
import { networkDevices, olts, subscriptions } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { db } from "../db";
import { liveSourceFor, liveStreamLimiter, liveTrafficConfig } from "../lib/live-traffic";
import { deviceKey, readNocLiveStatus, type DeviceRef } from "../lib/noc-status";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";
import { findProblemOnus, loadOpticalThresholds } from "../services/noc-problems";
import { getSettingOrDefault } from "./settings";

const canViewNoc = requireRole("noc", "admin");

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
/** Batas baris mentah per permintaan (2 hari data tiap menit = 2.880 baris). */
const RAW_LIMIT = 10_000;

const RangeQuery = z
  .object({
    from: z.iso.datetime({ offset: true, message: "format waktu ISO 8601, mis. 2026-12-01T00:00:00+07:00" }).optional(),
    to: z.iso.datetime({ offset: true, message: "format waktu ISO 8601, mis. 2026-12-02T00:00:00+07:00" }).optional(),
  })
  .transform((q, ctx) => {
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - DAY_MS);
    if (from.getTime() >= to.getTime()) {
      ctx.addIssue({ code: "custom", path: ["from"], message: "'from' harus sebelum 'to'" });
      return z.NEVER;
    }
    if (to.getTime() - from.getTime() > NOC_MAX_RANGE_MS) {
      ctx.addIssue({ code: "custom", path: ["from"], message: "rentang waktu maksimal 400 hari" });
      return z.NEVER;
    }
    return { from, to };
  });

const ProblemQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });

const ChangesQuery = z.object({
  hours: z.coerce.number().int().min(1).max(72).default(24),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

async function requireSubscription(id: string): Promise<void> {
  const [row] = await db.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, id));
  if (!row) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
}

/** Baseline RX ONU saat instalasi (power_readings): pengukuran install, lalu teknisi, lalu migrasi; yang tertua. */
export async function loadOnuBaseline(subscriptionId: string): Promise<number | null> {
  const { rows } = await db.execute<{ v: number }>(sql`
    select value_dbm::float8 as v from power_readings
    where node_type = 'subscription' and node_id = ${subscriptionId} and kind = 'onu_rx' and source in ('install', 'technician', 'migration')
    order by case source when 'install' then 0 when 'technician' then 1 else 2 end, measured_at asc
    limit 1`);
  return rows[0] ? Number(rows[0].v) : null;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export const nocRoutes = new Hono<AuthedEnv>()
  .use("*", canViewNoc)

  // -------------------------------------------------------------------------
  // Ringkasan halaman NOC
  // -------------------------------------------------------------------------
  .get("/summary", async (c) => {
    const settings = await getSettingOrDefault("noc", { ...DEFAULT_NOC_SETTINGS });
    const now = Date.now();
    // Sampel lebih lama dari 3x interval dianggap basi (poller mati/perangkat tak terjangkau)
    const stateSince = new Date(now - Math.max(3 * settings.onuStateIntervalSec * 1000, 10 * MIN_MS));
    const trafficSince = new Date(now - Math.max(3 * settings.trafficIntervalSec * 1000, 15 * MIN_MS));
    const daySince = new Date(now - DAY_MS);

    const [stateRows, pppoe, active, lastState, lastTraffic, oltRows, routerRows] = await Promise.all([
      db.execute<{ state: string; n: number }>(sql`
        select s.state, count(*)::int as n
        from (
          select distinct on (subscription_id) subscription_id, state
          from onu_state_samples
          where time >= ${stateSince}
          order by subscription_id, time desc
        ) s
        join subscriptions sub on sub.id = s.subscription_id and sub.status <> 'terminated'
        group by s.state`),
      db.execute<{ online: number; offline: number }>(sql`
        select count(*) filter (where t.online)::int as online, count(*) filter (where not t.online)::int as offline
        from (
          select distinct on (subscription_id) subscription_id, online
          from traffic_samples
          where time >= ${trafficSince}
          order by subscription_id, time desc
        ) t
        join subscriptions sub on sub.id = t.subscription_id and sub.status <> 'terminated'`),
      db.execute<{ n: number }>(sql`select count(*)::int as n from subscriptions where status = 'active'`),
      db.execute<{ last: string | null }>(sql`select max(time) as last from onu_state_samples where time >= ${daySince}`),
      db.execute<{ last: string | null }>(sql`select max(time) as last from traffic_samples where time >= ${daySince}`),
      db
        .select({ id: olts.id, name: olts.name, host: olts.mgmtHost, community: olts.snmpCommunityEnc })
        .from(olts)
        .orderBy(asc(olts.name)),
      db
        .select({ id: networkDevices.id, name: networkDevices.name, host: networkDevices.host, password: networkDevices.passwordEnc })
        .from(networkDevices)
        .where(and(eq(networkDevices.active, true), eq(networkDevices.kind, "mikrotik")))
        .orderBy(asc(networkDevices.name)),
    ]);

    const byState = Object.fromEntries(ONU_STATES.map((s) => [s, 0])) as Record<OnuState, number>;
    let total = 0;
    for (const r of stateRows.rows) {
      const key = (ONU_STATES as readonly string[]).includes(r.state) ? (r.state as OnuState) : "unknown";
      byState[key] += r.n;
      total += r.n;
    }

    const refs: DeviceRef[] = [
      ...oltRows.map((o) => ({ kind: "olt" as const, id: o.id })),
      ...routerRows.map((r) => ({ kind: "router" as const, id: r.id })),
    ];
    const live = await readNocLiveStatus(refs);
    const device = (ref: DeviceRef, name: string, host: string | null, configured: boolean) => {
      const s = live.devices.get(deviceKey(ref));
      return { kind: ref.kind, id: ref.id, name, host, configured, lastPoll: s?.status ?? null, health: s?.health ?? null };
    };

    return c.json({
      generatedAt: new Date(now).toISOString(),
      poller: {
        enabled: settings.enabled,
        /** Heartbeat poller ada (TTL) = proses poller berjalan. */
        running: live.poller !== null,
        lastBeatAt: live.poller?.at ?? null,
        statusAvailable: live.available,
        onuStateIntervalSec: settings.onuStateIntervalSec,
        opticalIntervalSec: settings.opticalIntervalSec,
        trafficIntervalSec: settings.trafficIntervalSec,
      },
      onu: { total, byState, lastSampleAt: iso(lastState.rows[0]?.last) },
      pppoe: {
        online: pppoe.rows[0]?.online ?? 0,
        offline: pppoe.rows[0]?.offline ?? 0,
        activeSubscriptions: active.rows[0]?.n ?? 0,
        lastSampleAt: iso(lastTraffic.rows[0]?.last),
      },
      devices: [
        ...oltRows.map((o) => device({ kind: "olt", id: o.id }, o.name, o.host, Boolean(o.host && o.community))),
        ...routerRows.map((r) => device({ kind: "router", id: r.id }, r.name, r.host, Boolean(r.password))),
      ],
    });
  })

  // Perubahan status ONU terbaru (semua layanan)
  .get("/state-changes", v("query", ChangesQuery), async (c) => {
    const { hours, limit } = c.req.valid("query");
    const since = new Date(Date.now() - hours * 3_600_000);
    const { rows } = await db.execute<{
      time: string;
      subscription_id: string;
      state: string;
      prev_state: string;
      customer_id: string;
      customer_code: string;
      customer_name: string;
    }>(sql`
      select x.time, x.subscription_id, x.state, x.prev_state, c.id as customer_id, c.code as customer_code, c.name as customer_name
      from (
        select time, subscription_id, state, lag(state) over (partition by subscription_id order by time) as prev_state
        from onu_state_samples
        where time >= ${since}
      ) x
      join subscriptions s on s.id = x.subscription_id
      join customers c on c.id = s.customer_id
      where x.prev_state is not null and x.prev_state <> x.state
      order by x.time desc
      limit ${limit}`);
    return c.json(
      rows.map((r) => ({
        time: iso(r.time),
        subscriptionId: r.subscription_id,
        state: r.state,
        previousState: r.prev_state,
        customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
      })),
    );
  })

  // ONU bermasalah: RX terakhir di luar ambang atau turun dari baseline instalasi
  .get("/problem-onus", v("query", ProblemQuery), async (c) => {
    const { limit } = c.req.valid("query");
    const [result, thresholds] = await Promise.all([findProblemOnus({ limit }), loadOpticalThresholds()]);
    return c.json({ thresholds, total: result.total, evaluated: result.evaluated, items: result.items });
  })

  // -------------------------------------------------------------------------
  // Riwayat per layanan (untuk grafik)
  // -------------------------------------------------------------------------
  .get("/subscriptions/:id/optical", v("param", uuidParam), v("query", RangeQuery), async (c) => {
    const { id } = c.req.valid("param");
    const { from, to } = c.req.valid("query");
    await requireSubscription(id);
    const resolution = opticalResolution(from.getTime(), to.getTime());
    const [thresholds, baseline] = await Promise.all([loadOpticalThresholds(), loadOnuBaseline(id)]);
    const extra = { thresholds, baselineOnuRxDbm: baseline };
    if (resolution === "raw") {
      const { rows } = await db.execute<{ time: string; onu_rx: number | null; onu_tx: number | null; olt_rx: number | null }>(sql`
        select time, onu_rx_dbm::float8 as onu_rx, onu_tx_dbm::float8 as onu_tx, olt_rx_dbm::float8 as olt_rx
        from onu_optical
        where subscription_id = ${id} and time >= ${from} and time < ${to}
        order by time
        limit ${RAW_LIMIT}`);
      return c.json({
        resolution,
        from: from.toISOString(),
        to: to.toISOString(),
        ...extra,
        points: rows.map((r) => ({ time: iso(r.time), onuRxDbm: num(r.onu_rx), onuTxDbm: num(r.onu_tx), oltRxDbm: num(r.olt_rx) })),
      });
    }
    const interval = NOC_BUCKET_INTERVAL[resolution];
    const { rows } = await db.execute<{
      bucket: string;
      onu_rx: number | null;
      onu_rx_min: number | null;
      onu_rx_max: number | null;
      onu_tx: number | null;
      olt_rx: number | null;
      olt_rx_min: number | null;
      samples: number;
    }>(sql`
      select time_bucket(${interval}::interval, time) as bucket,
             round(avg(onu_rx_dbm)::numeric, 3)::float8 as onu_rx,
             min(onu_rx_dbm)::float8 as onu_rx_min,
             max(onu_rx_dbm)::float8 as onu_rx_max,
             round(avg(onu_tx_dbm)::numeric, 3)::float8 as onu_tx,
             round(avg(olt_rx_dbm)::numeric, 3)::float8 as olt_rx,
             min(olt_rx_dbm)::float8 as olt_rx_min,
             count(*)::int as samples
      from onu_optical
      where subscription_id = ${id} and time >= ${from} and time < ${to}
      group by bucket
      order by bucket`);
    return c.json({
      resolution,
      from: from.toISOString(),
      to: to.toISOString(),
      ...extra,
      points: rows.map((r) => ({
        time: iso(r.bucket),
        onuRxDbm: num(r.onu_rx),
        onuRxMinDbm: num(r.onu_rx_min),
        onuRxMaxDbm: num(r.onu_rx_max),
        onuTxDbm: num(r.onu_tx),
        oltRxDbm: num(r.olt_rx),
        oltRxMinDbm: num(r.olt_rx_min),
        samples: r.samples,
      })),
    });
  })

  .get("/subscriptions/:id/traffic", v("param", uuidParam), v("query", RangeQuery), async (c) => {
    const { id } = c.req.valid("param");
    const { from, to } = c.req.valid("query");
    await requireSubscription(id);
    const resolution = trafficResolution(from.getTime(), to.getTime());
    if (resolution === "raw") {
      const { rows } = await db.execute<{ time: string; rx: number | null; tx: number | null; online: boolean; ip: string | null }>(sql`
        select time, rx_bps::float8 as rx, tx_bps::float8 as tx, online, ip_address as ip
        from traffic_samples
        where subscription_id = ${id} and time >= ${from} and time < ${to}
        order by time
        limit ${RAW_LIMIT}`);
      return c.json({
        resolution,
        from: from.toISOString(),
        to: to.toISOString(),
        points: rows.map((r) => ({ time: iso(r.time), rxBps: num(r.rx), txBps: num(r.tx), online: r.online, ipAddress: r.ip })),
      });
    }
    // Agregat per jam dari continuous aggregate traffic_hourly; jam terakhir yang belum
    // dimaterialisasi dihitung langsung dari data mentah dengan rumus yang sama.
    type HourRow = {
      bucket: string;
      rx_avg: number | null;
      rx_max: number | null;
      tx_avg: number | null;
      tx_max: number | null;
      online_ratio: number | null;
      samples: number;
    };
    const { rows: hourly } = await db.execute<HourRow>(sql`
      select bucket, rx_bps_avg::float8 as rx_avg, rx_bps_max::float8 as rx_max, tx_bps_avg::float8 as tx_avg,
             tx_bps_max::float8 as tx_max, online_ratio::float8 as online_ratio, samples::int as samples
      from traffic_hourly
      where subscription_id = ${id} and bucket >= time_bucket(interval '1 hour', ${from}::timestamptz) and bucket < ${to}
      order by bucket`);
    const lastBucket = hourly.at(-1)?.bucket;
    const tailFrom = lastBucket ? new Date(new Date(lastBucket).getTime() + 3_600_000) : from;
    const { rows: tail } =
      tailFrom.getTime() < to.getTime()
        ? await db.execute<HourRow>(sql`
            select time_bucket(interval '1 hour', time) as bucket,
                   round(avg(rx_bps))::float8 as rx_avg, max(rx_bps)::float8 as rx_max,
                   round(avg(tx_bps))::float8 as tx_avg, max(tx_bps)::float8 as tx_max,
                   avg(case when online then 1.0 else 0.0 end)::float8 as online_ratio, count(*)::int as samples
            from traffic_samples
            where subscription_id = ${id} and time >= ${tailFrom} and time < ${to}
            group by bucket
            order by bucket`)
        : { rows: [] as HourRow[] };
    return c.json({
      resolution,
      from: from.toISOString(),
      to: to.toISOString(),
      points: [...hourly, ...tail].map((r) => ({
        time: iso(r.bucket),
        rxBps: num(r.rx_avg),
        rxBpsMax: num(r.rx_max),
        txBps: num(r.tx_avg),
        txBpsMax: num(r.tx_max),
        onlineRatio: r.online_ratio === null ? null : Math.round(Number(r.online_ratio) * 1000) / 1000,
        samples: r.samples,
      })),
    });
  })

  // Traffic live (SSE). API tidak menghubungi perangkat: sampel dari poller (pub/sub) atau tabel traffic_samples.
  .get("/subscriptions/:id/traffic/live", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await requireSubscription(id);
    const user = c.get("user");
    const cfg = liveTrafficConfig;
    const slot = liveStreamLimiter.acquire(user.id, cfg.maxPerUser, cfg.maxTotal);
    if ("error" in slot) {
      throw new HTTPException(429, {
        message:
          slot.error === "user"
            ? `Maksimal ${cfg.maxPerUser} grafik live sekaligus. Tutup salah satu dulu.`
            : "Server sedang melayani terlalu banyak grafik live. Coba lagi sebentar.",
      });
    }
    let live = false;
    try {
      const settings = await getSettingOrDefault("noc", { ...DEFAULT_NOC_SETTINGS });
      if (settings.enabled) {
        const [router] = await db
          .select({ id: networkDevices.id })
          .from(networkDevices)
          .where(and(eq(networkDevices.active, true), eq(networkDevices.kind, "mikrotik"), isNotNull(networkDevices.passwordEnc)))
          .limit(1);
        live = Boolean(router);
      }
    } catch (error) {
      slot.release();
      throw error;
    }

    // Nginx (Nginx Proxy Manager) jangan menahan aliran dalam buffer
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      let stop: () => void = () => {};
      let finish: (reason: string) => void = () => {};
      const ended = new Promise<string>((resolve) => {
        finish = resolve;
      });
      stream.onAbort(() => finish("disconnect"));
      const timeout = setTimeout(() => finish("max_duration"), cfg.maxDurationMs);
      // Penulisan diserialkan supaya urutan event terjaga
      let chain = Promise.resolve();
      const send = (event: string, data: unknown) => {
        chain = chain.then(() => (stream.aborted ? undefined : stream.writeSSE({ event, data: JSON.stringify(data) }))).catch(() => finish("disconnect"));
      };
      try {
        send("ready", { mode: live ? "live" : "stored", intervalMs: cfg.intervalMs, maxDurationMs: cfg.maxDurationMs, subscriptionId: id });
        stop = liveSourceFor(live).start(id, {
          onSample: (sample) => send("sample", sample),
          onNotice: (message) => send("notice", { message }),
        });
        const reason = await ended;
        send("end", { reason });
        await chain;
      } finally {
        clearTimeout(timeout);
        stop();
        slot.release();
      }
    });
  })

  // Riwayat status ONU: hanya titik perubahan (sampel pertama dalam rentang + setiap pergantian status)
  .get("/subscriptions/:id/state", v("param", uuidParam), v("query", RangeQuery), async (c) => {
    const { id } = c.req.valid("param");
    const { from, to } = c.req.valid("query");
    await requireSubscription(id);
    const { rows } = await db.execute<{ time: string; state: string }>(sql`
      select time, state from (
        select time, state, lag(state) over (order by time) as prev
        from onu_state_samples
        where subscription_id = ${id} and time >= ${from} and time < ${to}
      ) x
      where prev is null or prev <> state
      order by time
      limit ${RAW_LIMIT}`);
    const [last] = (
      await db.execute<{ time: string; state: string }>(sql`
        select time, state from onu_state_samples
        where subscription_id = ${id} and time >= ${from} and time < ${to}
        order by time desc limit 1`)
    ).rows;
    return c.json({
      from: from.toISOString(),
      to: to.toISOString(),
      changes: rows.map((r) => ({ time: iso(r.time), state: r.state })),
      latest: last ? { time: iso(last.time), state: last.state } : null,
    });
  });
