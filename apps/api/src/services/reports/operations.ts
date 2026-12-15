/**
 * Laporan Operasional: work order per jenis/status, durasi rata-rata, kinerja teknisi, tiket per kategori
 * dengan pelanggaran SLA, dan MTTR alarm. Periode memakai waktu pembuatan (WO, tiket, alarm) Asia/Jakarta.
 */
import {
  TICKET_ACTIVE_STATUSES,
  TICKET_CATEGORIES,
  TICKET_CATEGORY_LABELS,
  WO_STATUSES,
  WO_STATUS_LABELS,
  WO_TYPES,
  WO_TYPE_LABELS,
  pct,
  round1,
} from "@omvi/core";
import { sql, type SQL } from "@omvi/db";
import { AREA_JOIN, col, num, rowsOf, sumBy, tsFrom, tsTo, type ReportCtx, type ReportModule, type TableBody } from "./shared";

const woArea = (ctx: ReportCtx): SQL => (ctx.areaId ? sql`and w.area_id = ${ctx.areaId}` : sql``);
const hoursBetween = (a: SQL, b: SQL): SQL => sql`extract(epoch from (${b} - ${a})) / 3600`;
const ACTIVE_LIST = sql.join(TICKET_ACTIVE_STATUSES.map((s) => sql`${s}`), sql`, `);

async function woByType(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ type: string; status: string; n: number }>(sql`
    select w.type::text as type, w.status::text as status, count(*)::int as n
    from work_orders w
    where w.created_at >= ${tsFrom(ctx)} and w.created_at < ${tsTo(ctx)} ${woArea(ctx)}
    group by 1, 2`);
  const body = WO_TYPES.map((t) => {
    const mine = rows.filter((r) => r.type === t);
    const row: Record<string, string | number> = { type: WO_TYPE_LABELS[t] };
    for (const s of WO_STATUSES) row[s] = sumBy(mine.filter((r) => r.status === s), (r) => num(r.n));
    row.total = sumBy(mine, (r) => num(r.n));
    return row;
  });
  const totals: Record<string, string | number> = { type: "Total" };
  for (const k of [...WO_STATUSES, "total"]) totals[k] = sumBy(body, (r) => Number(r[k]));
  return {
    columns: [col.text("type", "Jenis"), ...WO_STATUSES.map((s) => col.int(s, WO_STATUS_LABELS[s])), col.int("total", "Total")],
    rows: body,
    totals,
    description: "Work order yang dibuat pada periode, menurut jenis dan status saat ini.",
  };
}

async function woDurations(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ type: string; n_closed: number; hrs_close: number | null; n_val: number; hrs_val: number | null }>(sql`
    select w.type::text as type,
           count(*) filter (where w.closed_at is not null and w.status in ('validated', 'closed'))::int as n_closed,
           avg(${hoursBetween(sql`w.created_at`, sql`w.closed_at`)}) filter (where w.closed_at is not null and w.status in ('validated', 'closed'))::float8 as hrs_close,
           count(*) filter (where w.validated_at is not null and w.submitted_at is not null and w.validated_at >= w.submitted_at)::int as n_val,
           avg(${hoursBetween(sql`w.submitted_at`, sql`w.validated_at`)}) filter (where w.validated_at is not null and w.submitted_at is not null and w.validated_at >= w.submitted_at)::float8 as hrs_val
    from work_orders w
    where w.created_at >= ${tsFrom(ctx)} and w.created_at < ${tsTo(ctx)} ${woArea(ctx)}
    group by 1`);
  const body = WO_TYPES.flatMap((t) => {
    const r = rows.find((x) => x.type === t);
    if (!r) return [];
    return [{ type: WO_TYPE_LABELS[t], closedN: num(r.n_closed), hoursToClose: round1(r.hrs_close === null ? null : num(r.hrs_close)), validatedN: num(r.n_val), hoursToValidate: round1(r.hrs_val === null ? null : num(r.hrs_val)) }];
  });
  const sumN = sumBy(rows, (r) => num(r.n_closed));
  const sumV = sumBy(rows, (r) => num(r.n_val));
  const weighted = (pick: (r: (typeof rows)[number]) => [number, number | null]) => {
    const pairs = rows.map(pick).filter(([n, h]) => n > 0 && h !== null) as [number, number][];
    const n = sumBy(pairs, ([k]) => k);
    return n > 0 ? round1(sumBy(pairs, ([k, h]) => k * h) / n) : null;
  };
  return {
    columns: [col.text("type", "Jenis"), col.int("closedN", "WO selesai"), col.dec("hoursToClose", "Rata-rata dibuat → selesai (jam)"), col.int("validatedN", "WO tervalidasi"), col.dec("hoursToValidate", "Rata-rata kirim → validasi (jam)")],
    rows: body,
    totals: { type: "Rata-rata seluruhnya", closedN: sumN, hoursToClose: weighted((r) => [num(r.n_closed), r.hrs_close === null ? null : num(r.hrs_close)]), validatedN: sumV, hoursToValidate: weighted((r) => [num(r.n_val), r.hrs_val === null ? null : num(r.hrs_val)]) },
    description: "Dihitung dari work order yang dibuat pada periode dan sudah tervalidasi atau selesai.",
  };
}

async function technicians(ctx: ReportCtx): Promise<TableBody> {
  const done = sql`coalesce(w.validated_at, w.closed_at, w.submitted_at)`;
  const [doneRows, revisionRows, speedRows, ticketRows] = await Promise.all([
    rowsOf<{ staff_id: string; name: string; n: number }>(sql`
      select st.id as staff_id, st.name, count(*)::int as n
      from work_order_assignees a join work_orders w on w.id = a.work_order_id join staff st on st.id = a.staff_id
      where w.status in ('validated', 'closed') and ${done} >= ${tsFrom(ctx)} and ${done} < ${tsTo(ctx)} ${woArea(ctx)}
      group by 1, 2`),
    rowsOf<{ staff_id: string; name: string; n: number }>(sql`
      select st.id as staff_id, st.name, count(*)::int as n
      from work_order_events e join work_orders w on w.id = e.work_order_id
      join work_order_assignees a on a.work_order_id = w.id join staff st on st.id = a.staff_id
      where e.from_status = 'submitted' and e.to_status = 'in_progress' and e.at >= ${tsFrom(ctx)} and e.at < ${tsTo(ctx)} ${woArea(ctx)}
      group by 1, 2`),
    rowsOf<{ staff_id: string; name: string; hrs: number }>(sql`
      select st.id as staff_id, st.name, avg(${hoursBetween(sql`ev.assigned_at`, sql`w.submitted_at`)})::float8 as hrs
      from work_order_assignees a join work_orders w on w.id = a.work_order_id join staff st on st.id = a.staff_id
      join lateral (select min(e.at) as assigned_at from work_order_events e where e.work_order_id = w.id and e.to_status = 'assigned') ev on ev.assigned_at is not null
      where w.status in ('validated', 'closed') and w.submitted_at is not null and w.submitted_at >= ev.assigned_at
        and ${done} >= ${tsFrom(ctx)} and ${done} < ${tsTo(ctx)} ${woArea(ctx)}
      group by 1, 2`),
    rowsOf<{ staff_id: string; name: string; resolved: number; late: number; hrs: number | null }>(sql`
      select st.id as staff_id, st.name, count(*)::int as resolved,
             count(*) filter (where coalesce(t.resolved_at, t.closed_at) > t.sla_due_at)::int as late,
             avg(${hoursBetween(sql`t.sla_started_at`, sql`coalesce(t.resolved_at, t.closed_at)`)})::float8 as hrs
      from tickets t join staff st on st.id = t.assignee_staff_id
      left join subscriptions s on s.id = t.subscription_id ${AREA_JOIN}
      where t.status in ('resolved', 'closed') and coalesce(t.resolved_at, t.closed_at) >= ${tsFrom(ctx)} and coalesce(t.resolved_at, t.closed_at) < ${tsTo(ctx)}
        ${ctx.areaId ? sql`and sa.area_id = ${ctx.areaId}` : sql``}
      group by 1, 2`),
  ]);
  const people = new Map<string, { name: string; done: number; revisions: number; hours: number | null; resolved: number; late: number; ticketHours: number | null }>();
  const at = (id: string, name: string) => {
    let p = people.get(id);
    if (!p) people.set(id, (p = { name, done: 0, revisions: 0, hours: null, resolved: 0, late: 0, ticketHours: null }));
    return p;
  };
  for (const r of doneRows) at(r.staff_id, r.name).done = num(r.n);
  for (const r of revisionRows) at(r.staff_id, r.name).revisions = num(r.n);
  for (const r of speedRows) at(r.staff_id, r.name).hours = round1(num(r.hrs));
  for (const r of ticketRows) {
    const p = at(r.staff_id, r.name);
    p.resolved = num(r.resolved);
    p.late = num(r.late);
    p.ticketHours = r.hrs === null ? null : round1(num(r.hrs));
  }
  const body = [...people.values()]
    .sort((a, b) => b.done - a.done || a.name.localeCompare(b.name, "id"))
    .map((p) => ({
      name: p.name,
      done: p.done,
      revisions: p.revisions,
      revisionRate: pct(p.revisions, p.done + p.revisions),
      hours: p.hours,
      resolved: p.resolved,
      late: p.late,
      slaMet: p.resolved > 0 ? pct(p.resolved - p.late, p.resolved) : null,
      ticketHours: p.ticketHours,
    }));
  const resolved = sumBy(body, (r) => r.resolved);
  const late = sumBy(body, (r) => r.late);
  return {
    columns: [
      col.text("name", "Teknisi"),
      col.int("done", "WO selesai"),
      col.int("revisions", "Dikembalikan (revisi)"),
      col.pct("revisionRate", "Revisi (%)"),
      col.dec("hours", "Rata-rata ditugaskan → kirim (jam)"),
      col.int("resolved", "Tiket diselesaikan"),
      col.int("late", "Tiket lewat SLA"),
      col.pct("slaMet", "SLA terpenuhi"),
      col.dec("ticketHours", "Rata-rata penyelesaian tiket (jam)"),
    ],
    rows: body,
    totals: { name: "Total", done: sumBy(body, (r) => r.done), revisions: sumBy(body, (r) => r.revisions), revisionRate: null, hours: null, resolved, late, slaMet: resolved > 0 ? pct(resolved - late, resolved) : null, ticketHours: null },
    description: "WO dihitung per teknisi yang ditugaskan (WO beregu dihitung untuk setiap anggota); tiket per penanggung jawab.",
  };
}

async function ticketsByCategory(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ category: string; total: number; active: number; done: number; cancelled: number; breached: number; hrs: number | null }>(sql`
    select t.category::text as category, count(*)::int as total,
           count(*) filter (where t.status in (${ACTIVE_LIST}))::int as active,
           count(*) filter (where t.status in ('resolved', 'closed'))::int as done,
           count(*) filter (where t.status = 'cancelled')::int as cancelled,
           count(*) filter (where t.status <> 'cancelled' and (
             (coalesce(t.resolved_at, t.closed_at) is not null and coalesce(t.resolved_at, t.closed_at) > t.sla_due_at)
             or (coalesce(t.resolved_at, t.closed_at) is null and t.status in (${ACTIVE_LIST}) and ${ctx.now.toISOString()}::timestamptz > t.sla_due_at)))::int as breached,
           avg(${hoursBetween(sql`t.sla_started_at`, sql`coalesce(t.resolved_at, t.closed_at)`)}) filter (where t.status in ('resolved', 'closed'))::float8 as hrs
    from tickets t
    left join subscriptions s on s.id = t.subscription_id ${AREA_JOIN}
    where t.created_at >= ${tsFrom(ctx)} and t.created_at < ${tsTo(ctx)} ${ctx.areaId ? sql`and sa.area_id = ${ctx.areaId}` : sql``}
    group by 1`);
  const body = TICKET_CATEGORIES.flatMap((c) => {
    const r = rows.find((x) => x.category === c);
    if (!r) return [];
    const finished = num(r.done);
    return [{ category: TICKET_CATEGORY_LABELS[c], total: num(r.total), active: num(r.active), done: finished, cancelled: num(r.cancelled), breached: num(r.breached), slaMet: pct(num(r.total) - num(r.cancelled) - num(r.breached), num(r.total) - num(r.cancelled)), hours: r.hrs === null ? null : round1(num(r.hrs)) }];
  });
  const total = sumBy(body, (r) => r.total);
  const cancelled = sumBy(body, (r) => r.cancelled);
  const breached = sumBy(body, (r) => r.breached);
  return {
    columns: [
      col.text("category", "Kategori"),
      col.int("total", "Tiket"),
      col.int("active", "Masih berjalan"),
      col.int("done", "Selesai"),
      col.int("cancelled", "Dibatalkan"),
      col.int("breached", "Lewat SLA"),
      col.pct("slaMet", "SLA terpenuhi"),
      col.dec("hours", "Rata-rata penyelesaian (jam)"),
    ],
    rows: body,
    totals: { category: "Total", total, active: sumBy(body, (r) => r.active), done: sumBy(body, (r) => r.done), cancelled, breached, slaMet: pct(total - cancelled - breached, total - cancelled), hours: null },
    description: "Tiket yang dibuat pada periode. Lewat SLA = selesai setelah batas SLA atau masih berjalan melewati batas.",
  };
}

/**
 * MTTR alarm akar (mesin alarm NOC): alarm anak yang tertutup oleh penyebab di atasnya dan peringatan sistem
 * (data NOC basi) tidak dihitung. Alarm yang sudah pulih masuk MTTR, alarm terbuka hanya dihitung jumlahnya.
 */
async function alarmMttr(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ type: string; severity: string; total: number; cleared: number; linked: number; mttr: number | null }>(sql`
    select a.type, count(*)::int as total, count(a.cleared_at)::int as cleared,
           count(coalesce(a.ticket_id, a.ticket_work_order_id))::int as linked,
           avg(extract(epoch from (a.cleared_at - a.started_at)) / 60) filter (where a.cleared_at is not null and a.cleared_at >= a.started_at)::float8 as mttr
    from alarms a
    where a.started_at >= ${tsFrom(ctx)} and a.started_at < ${tsTo(ctx)}
      and a.parent_alarm_id is null and a.scope_type <> 'system'
    group by a.type order by a.type`);
  const body = rows.map((r) => ({ type: r.type, total: num(r.total), cleared: num(r.cleared), open: num(r.total) - num(r.cleared), linked: num(r.linked), mttr: r.mttr === null ? null : round1(num(r.mttr)) }));
  return {
    columns: [col.text("type", "Jenis alarm"), col.int("total", "Alarm"), col.int("cleared", "Sudah pulih"), col.int("open", "Masih aktif"), col.int("linked", "Tertaut tiket/WO"), col.dec("mttr", "MTTR (menit)")],
    rows: body,
    totals: body.length ? { type: "Total", total: sumBy(body, (r) => r.total), cleared: sumBy(body, (r) => r.cleared), open: sumBy(body, (r) => r.open), linked: sumBy(body, (r) => r.linked), mttr: null } : null,
    note: body.length ? null : "Belum ada data alarm pada periode ini (mesin alarm NOC mati atau tidak ada gangguan).",
    description: "MTTR = rata-rata waktu dari alarm akar muncul sampai pulih (hanya alarm yang sudah pulih; alarm anak tidak dihitung). Filter area tidak berlaku.",
  };
}

async function summary(ctx: ReportCtx) {
  const [wo, tickets] = await Promise.all([woByType(ctx), ticketsByCategory(ctx)]);
  const doneWo = sumBy(WO_STATUSES.filter((s) => s === "validated" || s === "closed"), (s) => Number(wo.totals?.[s] ?? 0));
  return [
    { key: "woTotal", label: "Work order dibuat", type: "integer" as const, value: Number(wo.totals?.total ?? 0) },
    { key: "woDone", label: "WO selesai", type: "integer" as const, value: doneWo },
    { key: "tickets", label: "Tiket dibuat", type: "integer" as const, value: Number(tickets.totals?.total ?? 0) },
    { key: "slaBreached", label: "Tiket lewat SLA", type: "integer" as const, value: Number(tickets.totals?.breached ?? 0) },
  ];
}

export const operationsReport: ReportModule = { tables: { woByType, woDurations, technicians, ticketsByCategory, alarmMttr }, summary };
