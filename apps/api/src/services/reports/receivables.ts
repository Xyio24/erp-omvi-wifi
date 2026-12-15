/**
 * Laporan Piutang & umur tunggakan. Satu periode harga paket per layanan (keputusan #84 "Sementara dipakai"):
 * layanan yang jatuh temponya sudah lewat dihitung sebesar harga paketnya sekali, bukan akumulasi bulan.
 * Potret per tanggal acuan (bawaan hari ini, Asia/Jakarta); layanan FASUM tidak pernah ditagih.
 */
import { AGING_BUCKETS, DEFAULT_BILLING_JOBS_SETTINGS, agingBucketKey, summarizeAging } from "@omvi/core";
import { sql } from "@omvi/db";
import { getSettingOrDefault } from "../../routes/settings";
import { AREA_JOIN, col, num, rowsOf, subFilters, sumBy, type ReportCtx, type ReportModule, type TableBody } from "./shared";

const OVERDUE_WHERE = (ctx: ReportCtx) => sql`
  s.status in ('active', 'isolated') and not s.is_fasum and s.next_due_date is not null and s.next_due_date < ${ctx.asOf}::date ${subFilters(ctx)}`;

const BUCKET_LABEL = new Map<string, string>(AGING_BUCKETS.map((b) => [b.key, b.label]));

interface OverdueRow {
  days: number;
  amount: number;
  status: string;
}

async function loadOverdueSummaryRows(ctx: ReportCtx): Promise<OverdueRow[]> {
  const rows = await rowsOf<{ days: number; amount: number; status: string }>(sql`
    select (${ctx.asOf}::date - s.next_due_date)::int as days, p.price::float8 as amount, s.status::text as status
    from subscriptions s join packages p on p.id = s.package_id ${AREA_JOIN}
    where ${OVERDUE_WHERE(ctx)}`);
  return rows.map((r) => ({ days: num(r.days), amount: num(r.amount), status: r.status }));
}

async function aging(ctx: ReportCtx): Promise<TableBody> {
  const rows = summarizeAging((await loadOverdueSummaryRows(ctx)).map((r) => ({ daysOverdue: r.days, amount: r.amount, status: r.status })));
  const total = rows.reduce((s, r) => ({ count: s.count + r.count, active: s.active + r.active, isolated: s.isolated + r.isolated, amount: s.amount + r.amount }), { count: 0, active: 0, isolated: 0, amount: 0 });
  return {
    columns: [col.text("bucket", "Umur tunggakan"), col.int("count", "Layanan"), col.int("active", "Masih aktif"), col.int("isolated", "Terisolir"), col.money("amount", "Piutang"), col.pct("share", "Porsi")],
    rows: rows.map((r) => ({ bucket: r.label, count: r.count, active: r.active, isolated: r.isolated, amount: r.amount, share: total.amount > 0 ? Math.round((r.amount / total.amount) * 1000) / 10 : null })),
    totals: { bucket: "Total", count: total.count, active: total.active, isolated: total.isolated, amount: total.amount, share: total.amount > 0 ? 100 : null },
    description: `Layanan aktif dan terisolir yang jatuh temponya sudah lewat per ${ctx.asOf}.`,
    note: "Piutang dihitung satu periode harga paket per layanan, bukan akumulasi bulan tertunggak.",
  };
}

async function overdue(ctx: ReportCtx): Promise<TableBody> {
  const [list, count] = await Promise.all([
    rowsOf<Record<string, unknown>>(sql`
      select c.code, c.name, coalesce(ar.name, 'Tanpa area') as area, p.name as package, s.status::text as status,
             s.next_due_date::text as due_date, (${ctx.asOf}::date - s.next_due_date)::int as days, p.price::float8 as amount
      from subscriptions s
      join customers c on c.id = s.customer_id
      join packages p on p.id = s.package_id
      ${AREA_JOIN}
      where ${OVERDUE_WHERE(ctx)}
      order by days desc, c.code
      limit ${ctx.paging.limit} offset ${ctx.paging.offset}`),
    rowsOf<{ n: number; amount: number }>(sql`
      select count(*)::int as n, coalesce(sum(p.price), 0)::float8 as amount
      from subscriptions s join packages p on p.id = s.package_id ${AREA_JOIN} where ${OVERDUE_WHERE(ctx)}`),
  ]);
  return {
    columns: [
      col.text("code", "ID pelanggan"),
      col.text("name", "Nama"),
      col.text("area", "Area"),
      col.text("package", "Paket"),
      col.text("status", "Status"),
      col.date("dueDate", "Jatuh tempo"),
      col.int("days", "Hari tertunggak"),
      col.text("bucket", "Kelompok umur"),
      col.money("amount", "Piutang"),
    ],
    rows: list.map((r) => ({
      code: r.code as string,
      name: r.name as string,
      area: r.area as string,
      package: r.package as string,
      status: r.status === "isolated" ? "Isolir" : "Aktif",
      dueDate: r.due_date as string,
      days: num(r.days),
      bucket: BUCKET_LABEL.get(agingBucketKey(num(r.days)) ?? "") ?? "",
      amount: num(r.amount),
    })),
    totals: null,
    total: num(count[0]?.n),
    description: "Urut dari yang paling lama menunggak (satu periode harga paket per layanan).",
  };
}

/** Isolir yang melewati batas masa isolir (setting billing_jobs.dismantleCandidateMonths) = kandidat cabut. */
async function deadline(ctx: ReportCtx): Promise<TableBody> {
  const months = (await getSettingOrDefault("billing_jobs", DEFAULT_BILLING_JOBS_SETTINGS)).dismantleCandidateMonths;
  const where = sql`
    s.status = 'isolated' and s.isolated_since is not null and not s.is_fasum
    and (s.isolated_since + make_interval(months => ${months}))::date < ${ctx.asOf}::date ${subFilters(ctx)}`;
  const [list, count] = await Promise.all([
    rowsOf<Record<string, unknown>>(sql`
      select c.code, c.name, coalesce(ar.name, 'Tanpa area') as area, p.name as package, s.isolated_since::text as isolated_since,
             (s.isolated_since + make_interval(months => ${months}))::date::text as deadline,
             (${ctx.asOf}::date - (s.isolated_since + make_interval(months => ${months}))::date)::int as days_over,
             (select count(*)::int from work_orders w where w.subscription_id = s.id and w.type = 'dismantle' and w.status not in ('validated', 'closed', 'cancelled')) as open_wo,
             p.price::float8 as amount
      from subscriptions s
      join customers c on c.id = s.customer_id
      join packages p on p.id = s.package_id
      ${AREA_JOIN}
      where ${where}
      order by s.isolated_since, c.code
      limit ${ctx.paging.limit} offset ${ctx.paging.offset}`),
    rowsOf<{ n: number }>(sql`select count(*)::int as n from subscriptions s ${AREA_JOIN} where ${where}`),
  ]);
  return {
    columns: [
      col.text("code", "ID pelanggan"),
      col.text("name", "Nama"),
      col.text("area", "Area"),
      col.text("package", "Paket"),
      col.date("isolatedSince", "Isolir sejak"),
      col.date("deadline", "Batas masa isolir"),
      col.int("daysOver", "Lewat (hari)"),
      col.text("dismantleWo", "WO cabut"),
      col.money("amount", "Tagihan satu periode"),
    ],
    rows: list.map((r) => ({
      code: r.code as string,
      name: r.name as string,
      area: r.area as string,
      package: r.package as string,
      isolatedSince: r.isolated_since as string,
      deadline: r.deadline as string,
      daysOver: num(r.days_over),
      dismantleWo: num(r.open_wo) > 0 ? "Sudah ada" : "Belum ada",
      amount: num(r.amount),
    })),
    totals: null,
    total: num(count[0]?.n),
    description: `Layanan terisolir lebih dari ${months} bulan (batas masa isolir terlewati) per ${ctx.asOf}.`,
  };
}

async function summary(ctx: ReportCtx) {
  const rows = await loadOverdueSummaryRows(ctx);
  const dl = await deadline({ ...ctx, paging: { limit: 1, offset: 0 } });
  return [
    { key: "receivable", label: "Total piutang", type: "money" as const, value: sumBy(rows, (r) => r.amount) },
    { key: "overdueCount", label: "Layanan tertunggak", type: "integer" as const, value: rows.length },
    { key: "overdue30", label: "Tertunggak > 30 hari", type: "integer" as const, value: rows.filter((r) => r.days > 30).length },
    { key: "dismantleCandidates", label: "Kandidat cabut", type: "integer" as const, value: dl.total ?? 0 },
  ];
}

export const receivablesReport: ReportModule = { tables: { aging, overdue, deadline }, summary };
