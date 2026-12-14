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

export async function findProblemOnus(options: { now?: Date; limit?: number; thresholds?: OpticalThresholds } = {}): Promise<{
  items: ProblemOnu[];
  total: number;
  evaluated: number;
}> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 200;
  const thresholds = options.thresholds ?? (await loadOpticalThresholds());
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
    state: string | null;
  }>(sql`
    select o.subscription_id, c.id as customer_id, c.code as customer_code, c.name as customer_name,
           s.pppoe_username, ar.name as area_name, d.code as odp_code,
           o.onu_rx_dbm::float8 as rx, o.time as sample_at, b.value_dbm::float8 as baseline,
           (select st.state from onu_state_samples st
             where st.subscription_id = o.subscription_id and st.time >= ${since}
             order by st.time desc limit 1) as state
    from (
      select distinct on (subscription_id) subscription_id, time, onu_rx_dbm
      from onu_optical
      where time >= ${since} and time <= ${now} and onu_rx_dbm is not null
      order by subscription_id, time desc
    ) o
    join subscriptions s on s.id = o.subscription_id and s.status <> 'terminated'
    join customers c on c.id = s.customer_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps d on d.id = op.odp_id
    left join rk_ports rp on rp.id = d.rk_port_id
    left join rks r on r.id = rp.rk_id
    left join areas ar on ar.id = r.area_id
    left join lateral (
      select pr.value_dbm
      from power_readings pr
      where pr.node_type = 'subscription' and pr.node_id = o.subscription_id and pr.kind = 'onu_rx'
        and pr.source in ('install', 'technician', 'migration')
      order by case pr.source when 'install' then 0 when 'technician' then 1 else 2 end, pr.measured_at asc
      limit 1
    ) b on true`);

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
      state: r.state,
    });
  }
  items.sort(
    (x, y) =>
      OPTICAL_LEVEL_RANK[y.level] - OPTICAL_LEVEL_RANK[x.level] ||
      (y.dropDb ?? Number.NEGATIVE_INFINITY) - (x.dropDb ?? Number.NEGATIVE_INFINITY) ||
      x.onuRxDbm - y.onuRxDbm,
  );
  return { items: items.slice(0, limit), total: items.length, evaluated: rows.length };
}
