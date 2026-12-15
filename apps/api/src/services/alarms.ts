/**
 * Layanan baca alarm NOC untuk API: label lingkup, filter area, pelanggan terdampak, dan status alarm di peta.
 * Alarm DITULIS oleh mesin alarm (apps/worker/src/alarm-engine.ts); API hanya membaca, men-ack, dan mengatur
 * jendela pemeliharaan. Aturan & istilah: packages/core/src/alarms.ts, docs/alarm-noc.md.
 */
import type { AlarmScopeType } from "@omvi/core";
import { inArray, sql, type DbOrTx } from "@omvi/db";
import { areas, customers, networkDevices, odps, olts, ponPorts, rks, subscriptions } from "@omvi/db/schema";
import { db } from "../db";

/** Label tampilan per lingkup: kode ODP/RK/PON, nama OLT/router, kode pelanggan. */
export async function loadScopeLabels(items: readonly { scopeType: string; scopeId: string }[], tx: DbOrTx = db): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = (t: AlarmScopeType) => [...new Set(items.filter((i) => i.scopeType === t).map((i) => i.scopeId))];
  const key = (t: string, id: string) => `${t}:${id}`;
  const odpIds = ids("odp");
  if (odpIds.length) for (const r of await tx.select({ id: odps.id, code: odps.code }).from(odps).where(inArray(odps.id, odpIds))) out.set(key("odp", r.id), r.code);
  const rkIds = ids("rk");
  if (rkIds.length) for (const r of await tx.select({ id: rks.id, code: rks.code }).from(rks).where(inArray(rks.id, rkIds))) out.set(key("rk", r.id), r.code);
  const ponIds = ids("pon");
  if (ponIds.length) {
    for (const r of await tx.select({ id: ponPorts.id, code: ponPorts.code, olt: olts.name }).from(ponPorts).innerJoin(olts, sql`${olts.id} = ${ponPorts.oltId}`).where(inArray(ponPorts.id, ponIds))) {
      out.set(key("pon", r.id), `${r.olt} ${r.code}`);
    }
  }
  const oltIds = ids("olt");
  if (oltIds.length) for (const r of await tx.select({ id: olts.id, name: olts.name }).from(olts).where(inArray(olts.id, oltIds))) out.set(key("olt", r.id), r.name);
  const routerIds = ids("router");
  if (routerIds.length) for (const r of await tx.select({ id: networkDevices.id, name: networkDevices.name }).from(networkDevices).where(inArray(networkDevices.id, routerIds))) out.set(key("router", r.id), r.name);
  const subIds = ids("subscription");
  if (subIds.length) {
    for (const r of await tx
      .select({ id: subscriptions.id, code: customers.code, name: customers.name, customerId: customers.id })
      .from(subscriptions)
      .innerJoin(customers, sql`${customers.id} = ${subscriptions.customerId}`)
      .where(inArray(subscriptions.id, subIds))) {
      out.set(key("subscription", r.id), `${r.code} · ${r.name}`);
    }
  }
  return out;
}

export const scopeLabelKey = (scopeType: string, scopeId: string) => `${scopeType}:${scopeId}`;

/** Id lingkup yang termasuk satu area (area = 1 PON port, RK-nya, ODP-nya termasuk ODP terusan, OLT-nya). */
export interface AreaScope {
  ponId: string | null;
  oltId: string | null;
  rkIds: string[];
  odpIds: string[];
}

export async function loadAreaScope(areaId: string, tx: DbOrTx = db): Promise<AreaScope | null> {
  const [area] = await tx.select({ id: areas.id, ponPortId: areas.ponPortId }).from(areas).where(sql`${areas.id} = ${areaId}`);
  if (!area) return null;
  let oltId: string | null = null;
  if (area.ponPortId) {
    const [p] = await tx.select({ oltId: ponPorts.oltId }).from(ponPorts).where(sql`${ponPorts.id} = ${area.ponPortId}`);
    oltId = p?.oltId ?? null;
  }
  const rkRows = await tx.select({ id: rks.id }).from(rks).where(sql`${rks.areaId} = ${areaId}`);
  const rkIds = rkRows.map((r) => r.id);
  let odpIds: string[] = [];
  if (rkIds.length) {
    const { rows } = await tx.execute<{ id: string }>(sql`
      with recursive d as (
        select o.id from odps o join rk_ports rp on rp.id = o.rk_port_id where rp.rk_id in (${sql.join(rkIds.map((i) => sql`${i}::uuid`), sql`, `)})
        union all
        select c.id from odps c join d on c.parent_odp_id = d.id
      ) select id from d`);
    odpIds = rows.map((r) => r.id);
  }
  return { ponId: area.ponPortId, oltId, rkIds, odpIds };
}

export interface AffectedCustomer {
  subscriptionId: string;
  customerId: string;
  code: string;
  name: string;
  odpCode: string | null;
  /** Status ONU terakhir dalam 1 hari (onu_state_samples), bila ada. */
  state: string | null;
}

/** Pelanggan (layanan aktif/terisolir) di bawah satu lingkup alarm, beserta status ONU terakhirnya. */
export async function loadAffectedCustomers(scopeType: AlarmScopeType, scopeId: string, limit = 200, tx: DbOrTx = db): Promise<{ items: AffectedCustomer[]; total: number }> {
  const cond =
    scopeType === "subscription"
      ? sql`s.id = ${scopeId}::uuid`
      : scopeType === "router" || scopeType === "system"
        ? sql`false`
        : sql`op.odp_id in (select id from d)`;
  const roots =
    scopeType === "odp"
      ? sql`select id from odps where id = ${scopeId}::uuid`
      : scopeType === "rk"
        ? sql`select o.id from odps o join rk_ports rp on rp.id = o.rk_port_id where rp.rk_id = ${scopeId}::uuid`
        : scopeType === "pon"
          ? sql`select o.id from odps o join rk_ports rp on rp.id = o.rk_port_id join rks r on r.id = rp.rk_id join areas a on a.id = r.area_id where a.pon_port_id = ${scopeId}::uuid`
          : scopeType === "olt"
            ? sql`select o.id from odps o join rk_ports rp on rp.id = o.rk_port_id join rks r on r.id = rp.rk_id join areas a on a.id = r.area_id join pon_ports pp on pp.id = a.pon_port_id where pp.olt_id = ${scopeId}::uuid`
            : sql`select id from odps where false`;
  const { rows } = await tx.execute<{ subscription_id: string; customer_id: string; code: string; name: string; odp_code: string | null; state: string | null; total: string }>(sql`
    with recursive d as (
      ${roots}
      union all
      select c.id from odps c join d on c.parent_odp_id = d.id
    )
    select s.id as subscription_id, c.id as customer_id, c.code, c.name, od.code as odp_code,
           (select st.state from onu_state_samples st where st.subscription_id = s.id and st.time >= now() - interval '1 day' order by st.time desc limit 1) as state,
           count(*) over () as total
    from subscriptions s
    join customers c on c.id = s.customer_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps od on od.id = op.odp_id
    where s.status in ('active', 'isolated') and ${cond}
    order by c.code
    limit ${limit}`);
  return {
    items: rows.map((r) => ({ subscriptionId: r.subscription_id, customerId: r.customer_id, code: r.code, name: r.name, odpCode: r.odp_code, state: r.state })),
    total: rows[0] ? Number(rows[0].total) : 0,
  };
}
