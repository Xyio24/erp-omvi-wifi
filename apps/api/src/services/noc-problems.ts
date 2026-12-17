/**
 * Daftar "ONU bermasalah": RX terakhir melewati ambang peringatan/kritis/terlalu kuat atau turun
 * lebih dari batas dari baseline instalasi (power_readings). Klasifikasi ada di @omvi/core (assessOnuOptical).
 */
import {
  assessOnuOptical,
  DEFAULT_OPTICAL_THRESHOLDS,
  OPTICAL_LEVEL_RANK,
  type OnuOpticalAssessment,
  type OpticalThresholds,
} from "@omvi/core";
import { sql } from "@omvi/db";
import { db } from "../db";
import { getSettingOrDefault } from "../routes/settings";

/** Sampel redaman lebih tua dari ini dianggap basi (ONU tidak terbaca) dan tidak dinilai. */
export const PROBLEM_ONU_SAMPLE_MAX_AGE_MS = 2 * 86_400_000;

export interface ProblemOnu extends OnuOpticalAssessment {
  subscriptionId: string;
  customer: { id: string; code: string; name: string };
  pppoeUsername: string;
  areaName: string | null;
  odpCode: string | null;
  onuRxDbm: number;
  baselineRxDbm: number | null;
  sampleAt: string;
  /** Status ONU terakhir (onu_state_samples), bila ada. */
  state: string | null;
}

export async function loadOpticalThresholds(): Promise<OpticalThresholds> {
  return getSettingOrDefault("optical_thresholds", { ...DEFAULT_OPTICAL_THRESHOLDS });
}

/** Hasil penilaian dipakai ulang sebentar: poller menulis redaman tiap 5 menit, sedangkan dashboard & halaman NOC sering dibuka. */
const PROBLEM_CACHE_TTL_MS = process.env.VITEST ? 0 : 15_000;
let problemCache: { key: string; at: number; value: Promise<{ items: ProblemOnu[]; evaluated: number }> } | null = null;

export function clearProblemOnuCache(): void {
  problemCache = null;
}

export async function findProblemOnus(options: { now?: Date; limit?: number; thresholds?: OpticalThresholds } = {}): Promise<{
  items: ProblemOnu[];
  total: number;
  evaluated: number;
}> {
  const limit = options.limit ?? 200;
  const thresholds = options.thresholds ?? (await loadOpticalThresholds());
  const key = JSON.stringify(thresholds);
  const nowMs = Date.now();
  // Permintaan yang datang bersamaan (dan dalam TTL) berbagi satu penilaian; galat tidak di-cache
  if (!problemCache || problemCache.key !== key || nowMs - problemCache.at > PROBLEM_CACHE_TTL_MS || options.now) {
    const value = evaluateProblemOnus(options.now ?? new Date(), thresholds);
    if (!options.now) {
      const entry = { key, at: nowMs, value };
      problemCache = entry;
      value.catch(() => {
        if (problemCache === entry) problemCache = null;
      });
    }
    const { items, evaluated } = await value;
    return pageOf(items, evaluated, limit, nowMs);
  }
  const { items, evaluated } = await problemCache.value;
  return pageOf(items, evaluated, limit, nowMs);
}

async function pageOf(
  all: ProblemOnu[],
  evaluated: number,
  limit: number,
  nowMs: number,
): Promise<{ items: ProblemOnu[]; total: number; evaluated: number }> {
  const page = all.slice(0, limit).map((p) => ({ ...p }));
  // Status ONU terakhir hanya dicari untuk baris yang benar-benar dikembalikan (bukan untuk semua layanan)
  if (page.length > 0) {
    const since = new Date(nowMs - PROBLEM_ONU_SAMPLE_MAX_AGE_MS);
    const ids = sql.join(
      page.map((p) => sql`${p.subscriptionId}::uuid`),
      sql`, `,
    );
    const states = await db.execute<{ subscription_id: string; state: string | null }>(sql`
      select s.id as subscription_id,
             (select st.state from onu_state_samples st
               where st.subscription_id = s.id and st.time >= ${since}
               order by st.time desc limit 1) as state
      from subscriptions s
      where s.id in (${ids})`);
    const byId = new Map(states.rows.map((r) => [r.subscription_id, r.state]));
    for (const p of page) p.state = byId.get(p.subscriptionId) ?? null;
  }
  return { items: page, total: all.length, evaluated };
}

async function evaluateProblemOnus(now: Date, thresholds: OpticalThresholds): Promise<{ items: ProblemOnu[]; evaluated: number }> {
  const since = new Date(now.getTime() - PROBLEM_ONU_SAMPLE_MAX_AGE_MS);

  const { rows } = await db.execute<{
    subscription_id: string;
    customer_id: string;
    customer_code: string;
    customer_name: string;
    pppoe_username: string;
    area_name: string | null;
    odp_code: string | null;
    rx: number;
    sample_at: string;
    baseline: number | null;
  }>(sql`
    select s.id as subscription_id, c.id as customer_id, c.code as customer_code, c.name as customer_name,
           s.pppoe_username, ar.name as area_name, d.code as odp_code,
           o.onu_rx_dbm::float8 as rx, o.time as sample_at, b.value_dbm::float8 as baseline
    from subscriptions s
    -- sampel terakhir per layanan lewat indeks (subscription_id, time): tidak memindai seluruh jendela 2 hari
    join lateral (
      select op2.time, op2.onu_rx_dbm
      from onu_optical op2
      where op2.subscription_id = s.id and op2.time >= ${since} and op2.time <= ${now} and op2.onu_rx_dbm is not null
      order by op2.time desc
      limit 1
    ) o on true
    join customers c on c.id = s.customer_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps d on d.id = op.odp_id
    left join rk_ports rp on rp.id = d.rk_port_id
    left join rks r on r.id = rp.rk_id
    left join areas ar on ar.id = r.area_id
    left join lateral (
      select pr.value_dbm
      from power_readings pr
      where pr.node_type = 'subscription' and pr.node_id = s.id and pr.kind = 'onu_rx'
        and pr.source in ('install', 'technician') -- "migration" (redaman sheet) bukan baseline, keputusan #102
      order by case pr.source when 'install' then 0 else 1 end, pr.measured_at asc
      limit 1
    ) b on true
    where s.status <> 'terminated'`);

  const items: ProblemOnu[] = [];
  for (const r of rows) {
    const a = assessOnuOptical(r.rx, r.baseline, thresholds);
    if (a.level === "ok") continue;
    items.push({
      ...a,
      subscriptionId: r.subscription_id,
      customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
      pppoeUsername: r.pppoe_username,
      areaName: r.area_name,
      odpCode: r.odp_code,
      onuRxDbm: r.rx,
      baselineRxDbm: r.baseline,
      sampleAt: new Date(r.sample_at).toISOString(),
      state: null,
    });
  }
  items.sort(
    (x, y) =>
      OPTICAL_LEVEL_RANK[y.level] - OPTICAL_LEVEL_RANK[x.level] ||
      (y.dropDb ?? Number.NEGATIVE_INFINITY) - (x.dropDb ?? Number.NEGATIVE_INFINITY) ||
      x.onuRxDbm - y.onuRxDbm,
  );
  return { items, evaluated: rows.length };
}
