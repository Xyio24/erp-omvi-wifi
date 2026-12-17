/**
 * Laporan Pelanggan: pertumbuhan dan churn per bulan, retensi kohort PSB, sebaran status per area/ODP,
 * serta pemakaian port ODP dan PON. Layanan FASUM tidak dihitung sebagai pelanggan berbayar.
 */
import { MAX_CUSTOMERS_PER_PON, buildRetentionCohorts, monthKeyOf, pct, RETENTION_OFFSETS, type CohortInput } from "@omvi/core";
import { sql, type SQL } from "@omvi/db";
import { AREA_JOIN, JOINED_DATE, TZ, col, monthLabel, monthOf, num, rowsOf, subFilters, sumBy, type ReportCtx, type ReportModule, type TableBody } from "./shared";

/** Kelompok (bulan bergabung, bulan berhenti) -> jumlah layanan non-FASUM; dasar pertumbuhan dan retensi. */
// Pertumbuhan dan retensi memakai kelompok yang sama: satu permintaan laporan cukup menghitungnya sekali
const groupsCache = new WeakMap<ReportCtx, Promise<CohortInput[]>>();
function loadGroups(ctx: ReportCtx): Promise<CohortInput[]> {
  let cached = groupsCache.get(ctx);
  if (!cached) {
    cached = queryGroups(ctx);
    groupsCache.set(ctx, cached);
    cached.catch(() => groupsCache.delete(ctx));
  }
  return cached;
}

async function queryGroups(ctx: ReportCtx): Promise<CohortInput[]> {
  const rows = await rowsOf<{ joined: string; ended: string | null; n: number }>(sql`
    select ${monthOf(JOINED_DATE)} as joined, ${monthOf(sql`s.terminated_at at time zone ${TZ}`)} as ended, count(*)::int as n
    from subscriptions s ${AREA_JOIN}
    where not s.is_fasum ${subFilters(ctx)}
    group by 1, 2`);
  return rows.map((r) => ({ joinedMonth: r.joined, endedMonth: r.ended, count: num(r.n) }));
}

const liveAtEnd = (groups: readonly CohortInput[], month: string): number =>
  sumBy(groups.filter((g) => g.joinedMonth <= month && (g.endedMonth === null || g.endedMonth > month)), (g) => g.count);

async function growth(ctx: ReportCtx): Promise<TableBody> {
  const groups = await loadGroups(ctx);
  const rows = ctx.period.months.map((m, i) => {
    const prev = i === 0 ? prevMonth(m) : ctx.period.months[i - 1]!;
    const added = sumBy(groups.filter((g) => g.joinedMonth === m), (g) => g.count);
    const churned = sumBy(groups.filter((g) => g.endedMonth === m), (g) => g.count);
    const start = liveAtEnd(groups, prev);
    return { month: monthLabel(m), start, added, churned, net: added - churned, end: liveAtEnd(groups, m), churnRate: pct(churned, start) };
  });
  const totalAdded = sumBy(rows, (r) => r.added);
  const totalChurn = sumBy(rows, (r) => r.churned);
  return {
    columns: [col.text("month", "Bulan"), col.int("start", "Awal bulan"), col.int("added", "Pelanggan baru"), col.int("churned", "Berhenti (churn)"), col.int("net", "Pertumbuhan bersih"), col.int("end", "Akhir bulan"), col.pct("churnRate", "Churn (% awal bulan)")],
    rows,
    totals: { month: "Total", start: rows[0]?.start ?? 0, added: totalAdded, churned: totalChurn, net: totalAdded - totalChurn, end: rows.at(-1)?.end ?? 0, churnRate: null },
    description: "Pelanggan berbayar (tanpa FASUM) menurut tanggal PSB dan tanggal berhenti, Asia/Jakarta.",
  };
}

function prevMonth(key: string): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

async function retention(ctx: ReportCtx): Promise<TableBody> {
  const groups = await loadGroups(ctx);
  const cohorts = buildRetentionCohorts(groups, monthKeyOf(ctx.asOf), ctx.period.months);
  return {
    columns: [col.text("cohort", "Kohort PSB"), col.int("size", "Pelanggan"), col.int("stillActive", "Masih berlangganan"), ...RETENTION_OFFSETS.map((n) => col.pct(`m${n}`, `Bertahan ${n} bln`))],
    rows: cohorts.map((c) => ({
      cohort: monthLabel(c.cohort),
      size: c.size,
      stillActive: c.stillActive,
      ...Object.fromEntries(RETENTION_OFFSETS.map((n) => [`m${n}`, c.retention[n] ?? null])),
    })),
    totals: null,
    description: "Persentase pelanggan sebuah kohort bulan PSB yang masih berlangganan di akhir bulan ke-n sesudahnya.",
    note: "Kosong = bulan itu belum tiba atau kohort tanpa pelanggan.",
  };
}

const STATUS_COLUMNS = [
  col.int("active", "Aktif"),
  col.int("isolated", "Isolir"),
  col.int("pending", "Menunggu pasang"),
  col.int("suspended", "Ditangguhkan"),
  col.int("terminated", "Berhenti"),
  col.int("fasum", "FASUM"),
  col.int("total", "Total"),
];

const STATUS_AGG = sql`
  count(*) filter (where s.status = 'active' and not s.is_fasum)::int as active,
  count(*) filter (where s.status = 'isolated' and not s.is_fasum)::int as isolated,
  count(*) filter (where s.status = 'pending_install' and not s.is_fasum)::int as pending,
  count(*) filter (where s.status = 'suspended' and not s.is_fasum)::int as suspended,
  count(*) filter (where s.status = 'terminated')::int as terminated,
  count(*) filter (where s.is_fasum and s.status <> 'terminated')::int as fasum,
  count(s.id)::int as total`;

type StatusRow = Record<"active" | "isolated" | "pending" | "suspended" | "terminated" | "fasum" | "total", number>;
const statusCells = (r: StatusRow) => ({ active: num(r.active), isolated: num(r.isolated), pending: num(r.pending), suspended: num(r.suspended), terminated: num(r.terminated), fasum: num(r.fasum), total: num(r.total) });
const statusTotals = (rows: Record<string, unknown>[]) =>
  Object.fromEntries(["active", "isolated", "pending", "suspended", "terminated", "fasum", "total"].map((k) => [k, sumBy(rows, (r) => num(r[k]))]));

async function statusByArea(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<StatusRow & { area: string }>(sql`
    select coalesce(ar.name, 'Tanpa area') as area, ${STATUS_AGG}
    from subscriptions s ${AREA_JOIN}
    where true ${subFilters(ctx)}
    group by 1 order by 1`);
  const body = rows.map((r) => ({ area: r.area, ...statusCells(r) }));
  return { columns: [col.text("area", "Area"), ...STATUS_COLUMNS], rows: body, totals: { area: "Total", ...statusTotals(body) } };
}

/** Filter area/paket untuk tabel berbasis ODP: area lewat RK ODP, paket di syarat join layanan. */
const odpAreaFilter = (ctx: ReportCtx): SQL => (ctx.areaId ? sql`and rk.area_id = ${ctx.areaId}` : sql``);
const odpPackageJoin = (ctx: ReportCtx): SQL => (ctx.packageId ? sql`and s.package_id = ${ctx.packageId}` : sql``);

async function statusByOdp(ctx: ReportCtx): Promise<TableBody> {
  const [list, count] = await Promise.all([
    rowsOf<StatusRow & { code: string; area: string }>(sql`
      select d.code, coalesce(ar.name, 'Tanpa area') as area, ${STATUS_AGG}
      from odps d
      left join rk_ports rp on rp.id = d.rk_port_id
      left join rks rk on rk.id = rp.rk_id
      left join areas ar on ar.id = rk.area_id
      left join odp_ports op on op.odp_id = d.id
      left join subscriptions s on s.odp_port_id = op.id ${odpPackageJoin(ctx)}
      where d.status <> 'inactive' ${odpAreaFilter(ctx)}
      group by d.id, d.code, ar.name
      order by d.code
      limit ${ctx.paging.limit} offset ${ctx.paging.offset}`),
    rowsOf<{ n: number }>(sql`
      select count(*)::int as n from odps d
      left join rk_ports rp on rp.id = d.rk_port_id left join rks rk on rk.id = rp.rk_id
      where d.status <> 'inactive' ${odpAreaFilter(ctx)}`),
  ]);
  return { columns: [col.text("code", "ODP"), col.text("area", "Area"), ...STATUS_COLUMNS], rows: list.map((r) => ({ code: r.code, area: r.area, ...statusCells(r) })), totals: null, total: num(count[0]?.n) };
}

async function ponUtilization(ctx: ReportCtx): Promise<TableBody> {
  const [areas, used] = await Promise.all([
    rowsOf<{ id: string; name: string; pon: string | null; olt: string | null }>(sql`
      select a.id, a.name, p.code as pon, o.name as olt
      from areas a left join pon_ports p on p.id = a.pon_port_id left join olts o on o.id = p.olt_id
      where true ${ctx.areaId ? sql`and a.id = ${ctx.areaId}` : sql``}
      order by a.name`),
    rowsOf<{ area_id: string; n: number }>(sql`
      select sa.area_id, count(*)::int as n from subscriptions s ${AREA_JOIN}
      where s.status <> 'terminated' and sa.area_id is not null group by 1`),
  ]);
  const usedBy = new Map(used.map((u) => [u.area_id, num(u.n)]));
  const body = areas.map((a) => {
    const n = usedBy.get(a.id) ?? 0;
    return { area: a.name, olt: a.olt ?? "-", pon: a.pon ?? "-", used: n, capacity: MAX_CUSTOMERS_PER_PON, free: Math.max(0, MAX_CUSTOMERS_PER_PON - n), percent: pct(n, MAX_CUSTOMERS_PER_PON) };
  });
  return {
    columns: [col.text("area", "Area"), col.text("olt", "OLT"), col.text("pon", "Port PON"), col.int("used", "Terpakai"), col.int("capacity", "Kapasitas"), col.int("free", "Sisa"), col.pct("percent", "Pemakaian")],
    rows: body,
    totals: { area: "Total", olt: null, pon: null, used: sumBy(body, (r) => r.used), capacity: sumBy(body, (r) => r.capacity), free: sumBy(body, (r) => r.free), percent: pct(sumBy(body, (r) => r.used), sumBy(body, (r) => r.capacity)) },
    description: "Layanan yang belum berhenti per area (1 PON = 1 area). Filter paket tidak berlaku.",
  };
}

async function odpUtilization(ctx: ReportCtx): Promise<TableBody> {
  const [list, count, agg] = await Promise.all([
    rowsOf<{ code: string; area: string; status: string; ports: number; used: number }>(sql`
      select d.code, coalesce(ar.name, 'Tanpa area') as area, d.status::text as status,
             (select count(*)::int from odp_ports op where op.odp_id = d.id) as ports,
             (select count(*)::int from subscriptions s join odp_ports op on op.id = s.odp_port_id where op.odp_id = d.id and s.status <> 'terminated') as used
      from odps d
      left join rk_ports rp on rp.id = d.rk_port_id left join rks rk on rk.id = rp.rk_id left join areas ar on ar.id = rk.area_id
      where d.status <> 'inactive' ${odpAreaFilter(ctx)}
      order by (select count(*) from subscriptions s join odp_ports op on op.id = s.odp_port_id where op.odp_id = d.id and s.status <> 'terminated')::float
               / greatest((select count(*) from odp_ports op where op.odp_id = d.id), 1) desc, d.code
      limit ${ctx.paging.limit} offset ${ctx.paging.offset}`),
    rowsOf<{ n: number }>(sql`
      select count(*)::int as n from odps d left join rk_ports rp on rp.id = d.rk_port_id left join rks rk on rk.id = rp.rk_id
      where d.status <> 'inactive' ${odpAreaFilter(ctx)}`),
    rowsOf<{ ports: number; used: number }>(sql`
      select coalesce(sum((select count(*) from odp_ports op where op.odp_id = d.id)), 0)::int as ports,
             coalesce(sum((select count(*) from subscriptions s join odp_ports op on op.id = s.odp_port_id where op.odp_id = d.id and s.status <> 'terminated')), 0)::int as used
      from odps d left join rk_ports rp on rp.id = d.rk_port_id left join rks rk on rk.id = rp.rk_id
      where d.status <> 'inactive' ${odpAreaFilter(ctx)}`),
  ]);
  return {
    columns: [col.text("code", "ODP"), col.text("area", "Area"), col.int("ports", "Jumlah port"), col.int("used", "Terpakai"), col.int("free", "Kosong"), col.pct("percent", "Pemakaian")],
    rows: list.map((r) => ({ code: r.code, area: r.area, ports: num(r.ports), used: num(r.used), free: Math.max(0, num(r.ports) - num(r.used)), percent: pct(num(r.used), num(r.ports)) })),
    totals: { code: "Seluruh ODP", area: null, ports: num(agg[0]?.ports), used: num(agg[0]?.used), free: Math.max(0, num(agg[0]?.ports) - num(agg[0]?.used)), percent: pct(num(agg[0]?.used), num(agg[0]?.ports)) },
    total: num(count[0]?.n),
    description: "Urut dari ODP yang paling penuh. Filter paket tidak berlaku.",
  };
}

async function summary(ctx: ReportCtx) {
  const [groups, status] = await Promise.all([
    loadGroups(ctx),
    rowsOf<{ active: number; isolated: number }>(sql`
      select count(*) filter (where s.status = 'active')::int as active, count(*) filter (where s.status = 'isolated')::int as isolated
      from subscriptions s ${AREA_JOIN} where not s.is_fasum ${subFilters(ctx)}`),
  ]);
  const last = ctx.period.toMonth;
  const added = sumBy(groups.filter((g) => g.joinedMonth === last), (g) => g.count);
  const churned = sumBy(groups.filter((g) => g.endedMonth === last), (g) => g.count);
  return [
    { key: "active", label: "Pelanggan aktif", type: "integer" as const, value: num(status[0]?.active) },
    { key: "isolated", label: "Pelanggan terisolir", type: "integer" as const, value: num(status[0]?.isolated) },
    { key: "added", label: `Baru ${last}`, type: "integer" as const, value: added },
    { key: "churned", label: `Berhenti ${last}`, type: "integer" as const, value: churned },
  ];
}

export const customersReport: ReportModule = { tables: { growth, retention, statusByArea, statusByOdp, ponUtilization, odpUtilization }, summary };
