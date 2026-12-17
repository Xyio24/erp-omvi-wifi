/**
 * Laporan Pendapatan: pendapatan per bulan/paket/area/kasir, tingkat tertagih, dan pergerakan MRR.
 * Pembayaran yang dibatalkan (void) tidak pernah dihitung. Bulan memakai Asia/Jakarta.
 */
import { MRR_MOVEMENT_KINDS, classifyPackageChange, collectionRate, mrrSigned, pct, type MrrMovementKind, type ReportCell } from "@omvi/core";
import { sql } from "@omvi/db";
import {
  AREA_JOIN,
  JOINED_DATE,
  TZ,
  col,
  monthLabel,
  monthOf,
  num,
  rowsOf,
  subFilters,
  sumBy,
  tsFrom,
  tsTo,
  type ReportCtx,
  type ReportModule,
  type TableBody,
} from "./shared";

/** Pembayaran periode ini (tidak void) + layanan/paket/area-nya; filter area/paket menyaring lewat layanan. */
const PAYMENTS_FROM = (ctx: ReportCtx) => sql`
  from payments pm
  left join subscriptions s on s.id = pm.subscription_id
  left join packages p on p.id = s.package_id
  ${AREA_JOIN}
  where pm.voided_at is null and pm.paid_at >= ${tsFrom(ctx)} and pm.paid_at < ${tsTo(ctx)} ${subFilters(ctx)}`;

async function monthly(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ month: string; method: string; n: number; amount: number }>(sql`
    select ${monthOf(sql`pm.paid_at at time zone ${TZ}`)} as month, pm.method, count(*)::int as n, sum(pm.amount)::float8 as amount
    ${PAYMENTS_FROM(ctx)} group by 1, 2`);
  const get = (month: string, method?: string) => rows.filter((r) => r.month === month && (!method || r.method === method));
  const body = ctx.period.months.map((m) => ({
    month: monthLabel(m),
    count: sumBy(get(m), (r) => num(r.n)),
    cash: sumBy(get(m, "cash"), (r) => num(r.amount)),
    transfer: sumBy(get(m, "transfer"), (r) => num(r.amount)),
    gateway: sumBy(get(m, "gateway"), (r) => num(r.amount)),
    total: sumBy(get(m), (r) => num(r.amount)),
  }));
  return {
    columns: [col.text("month", "Bulan"), col.int("count", "Jumlah pembayaran"), col.money("cash", "Tunai"), col.money("transfer", "Transfer"), col.money("gateway", "Gateway"), col.money("total", "Total")],
    rows: body,
    totals: {
      month: "Total",
      count: sumBy(body, (r) => r.count),
      cash: sumBy(body, (r) => r.cash),
      transfer: sumBy(body, (r) => r.transfer),
      gateway: sumBy(body, (r) => r.gateway),
      total: sumBy(body, (r) => r.total),
    },
    description: "Pembayaran berdasarkan waktu bayar (Asia/Jakarta); pembayaran yang dibatalkan tidak dihitung.",
  };
}

async function collection(ctx: ReportCtx): Promise<TableBody> {
  // Dibayar: pembayaran yang jatuh temponya (periodStart) di bulan itu dan sudah lewat. Belum dibayar: layanan
  // yang jatuh tempo berikutnya masih di bulan itu dan sudah lewat (satu periode per layanan, keputusan #84).
  const [paid, unpaid] = await Promise.all([
    rowsOf<{ month: string; n: number; amount: number }>(sql`
      select ${monthOf(sql`pm.period_start`)} as month, count(*)::int as n, sum(pm.amount)::float8 as amount
      from payments pm
      left join subscriptions s on s.id = pm.subscription_id
      ${AREA_JOIN}
      where pm.voided_at is null and pm.period_start is not null
        and pm.period_start >= ${ctx.period.from}::date and pm.period_start < ${ctx.period.toExclusive}::date
        and pm.period_start <= ${ctx.asOf}::date ${subFilters(ctx)}
      group by 1`),
    rowsOf<{ month: string; n: number; amount: number }>(sql`
      select ${monthOf(sql`s.next_due_date`)} as month, count(*)::int as n, sum(p.price)::float8 as amount
      from subscriptions s
      join packages p on p.id = s.package_id
      ${AREA_JOIN}
      where s.status in ('active', 'isolated') and not s.is_fasum
        and s.next_due_date >= ${ctx.period.from}::date and s.next_due_date < ${ctx.period.toExclusive}::date
        and s.next_due_date <= ${ctx.asOf}::date ${subFilters(ctx)}
      group by 1`),
  ]);
  const body = ctx.period.months.map((m) => {
    const pd = paid.find((r) => r.month === m);
    const up = unpaid.find((r) => r.month === m);
    const paidAmount = num(pd?.amount);
    const unpaidAmount = num(up?.amount);
    return {
      month: monthLabel(m),
      dueCount: num(pd?.n) + num(up?.n),
      due: paidAmount + unpaidAmount,
      paid: paidAmount,
      unpaid: unpaidAmount,
      rate: collectionRate(paidAmount, unpaidAmount),
    };
  });
  const totalPaid = sumBy(body, (r) => r.paid);
  const totalUnpaid = sumBy(body, (r) => r.unpaid);
  return {
    columns: [col.text("month", "Bulan"), col.int("dueCount", "Tagihan jatuh tempo"), col.money("due", "Nilai jatuh tempo"), col.money("paid", "Sudah dibayar"), col.money("unpaid", "Belum dibayar"), col.pct("rate", "Tingkat tertagih")],
    rows: body,
    totals: { month: "Total", dueCount: sumBy(body, (r) => r.dueCount), due: totalPaid + totalUnpaid, paid: totalPaid, unpaid: totalUnpaid, rate: collectionRate(totalPaid, totalUnpaid) },
    description: "Tagihan yang jatuh tempo di bulan itu (sampai tanggal acuan) dibandingkan dengan yang sudah dibayar.",
    note: "Belum dibayar dihitung satu periode harga paket per layanan (jatuh tempo berikutnya). Pembayaran beberapa periode dicatat penuh di bulan jatuh tempo pertamanya.",
  };
}

/**
 * Pembayaran periode ini diringkas dulu per layanan (dan kasir bila perlu), baru digabung ke paket/area/kasir:
 * penentuan area per layanan (rantai join topologi) hanya dihitung sekali per layanan, bukan sekali per pembayaran
 * (12 bulan x ribuan pelanggan = puluhan ribu pembayaran).
 */
async function grouped(ctx: ReportCtx, labelExpr: ReturnType<typeof sql>, labelCol: string, labelTitle: string, extraJoin = sql``, byCashier = false): Promise<TableBody> {
  const cashierCols = byCashier ? sql`, pm0.cashier_staff_id, pm0.cashier_label, pm0.source` : sql``;
  const rows = await rowsOf<{ label: string; n: number; cash: number; transfer: number; gateway: number; total: number }>(sql`
    select ${labelExpr} as label, sum(pm.n)::int as n,
           coalesce(sum(pm.amount) filter (where pm.method = 'cash'), 0)::float8 as cash,
           coalesce(sum(pm.amount) filter (where pm.method = 'transfer'), 0)::float8 as transfer,
           coalesce(sum(pm.amount) filter (where pm.method = 'gateway'), 0)::float8 as gateway,
           sum(pm.amount)::float8 as total
    from (
      select pm0.subscription_id, pm0.method, count(*) as n, sum(pm0.amount) as amount${cashierCols}
      from payments pm0
      where pm0.voided_at is null and pm0.paid_at >= ${tsFrom(ctx)} and pm0.paid_at < ${tsTo(ctx)}
      group by pm0.subscription_id, pm0.method${cashierCols}
    ) pm
    left join subscriptions s on s.id = pm.subscription_id
    left join packages p on p.id = s.package_id
    ${extraJoin}
    ${AREA_JOIN}
    where true ${subFilters(ctx)}
    group by 1 order by total desc, label`);
  const grand = sumBy(rows, (r) => num(r.total));
  return {
    columns: [col.text(labelCol, labelTitle), col.int("count", "Jumlah pembayaran"), col.money("cash", "Tunai"), col.money("transfer", "Transfer"), col.money("gateway", "Gateway"), col.money("total", "Total"), col.pct("share", "Porsi")],
    rows: rows.map((r) => ({ [labelCol]: r.label, count: num(r.n), cash: num(r.cash), transfer: num(r.transfer), gateway: num(r.gateway), total: num(r.total), share: pct(num(r.total), grand) })),
    totals: { [labelCol]: "Total", count: sumBy(rows, (r) => num(r.n)), cash: sumBy(rows, (r) => num(r.cash)), transfer: sumBy(rows, (r) => num(r.transfer)), gateway: sumBy(rows, (r) => num(r.gateway)), total: grand, share: grand > 0 ? 100 : null },
  };
}

const byPackage = (ctx: ReportCtx) => grouped(ctx, sql`coalesce(p.name, 'Tanpa layanan')`, "name", "Paket");
const byArea = (ctx: ReportCtx) => grouped(ctx, sql`coalesce(ar.name, 'Tanpa area')`, "name", "Area");
const byCashier = (ctx: ReportCtx) =>
  grouped(ctx, sql`coalesce(cs.name, pm.cashier_label, case when pm.source = 'gateway' then 'Gateway (otomatis)' else 'Tanpa kasir' end)`, "name", "Kasir", sql`left join staff cs on cs.id = pm.cashier_staff_id`, true);

/** Pergerakan MRR per bulan. Nilai = harga paket saat ini (riwayat harga tidak disimpan). */
async function mrrMovement(ctx: ReportCtx): Promise<TableBody> {
  type Move = { month: string; kind: MrrMovementKind; n: number; amount: number };
  const [news, churn, restores, audits] = await Promise.all([
    rowsOf<{ month: string; n: number; amount: number }>(sql`
      select ${monthOf(JOINED_DATE)} as month, count(*)::int as n, sum(p.price)::float8 as amount
      from subscriptions s join packages p on p.id = s.package_id ${AREA_JOIN}
      where not s.is_fasum and ${JOINED_DATE} >= ${ctx.period.from}::date and ${JOINED_DATE} < ${ctx.period.toExclusive}::date ${subFilters(ctx)}
      group by 1`),
    rowsOf<{ month: string; n: number; amount: number }>(sql`
      select ${monthOf(sql`s.terminated_at at time zone ${TZ}`)} as month, count(*)::int as n, sum(p.price)::float8 as amount
      from subscriptions s join packages p on p.id = s.package_id ${AREA_JOIN}
      where not s.is_fasum and s.terminated_at >= ${tsFrom(ctx)} and s.terminated_at < ${tsTo(ctx)} ${subFilters(ctx)}
      group by 1`),
    rowsOf<{ month: string; n: number; amount: number }>(sql`
      select ${monthOf(sql`pm.paid_at at time zone ${TZ}`)} as month, count(*)::int as n, sum(p.price)::float8 as amount
      from payments pm join subscriptions s on s.id = pm.subscription_id join packages p on p.id = s.package_id ${AREA_JOIN}
      where pm.voided_at is null and pm.restored_from_isolation and not s.is_fasum
        and pm.paid_at >= ${tsFrom(ctx)} and pm.paid_at < ${tsTo(ctx)} ${subFilters(ctx)}
      group by 1`),
    // Perubahan manual dari audit log: ganti paket (harga lama/baru), isolir, dan buka isolir manual
    rowsOf<{ month: string; kind: string; old_price: number | null; new_price: number | null; price: number }>(sql`
      select ${monthOf(sql`a.at at time zone ${TZ}`)} as month,
             case
               when a.before->>'packageId' is distinct from a.after->>'packageId' and a.after->>'packageId' is not null then 'package'
               when a.before->>'status' = 'active' and a.after->>'status' = 'isolated' then 'isolated'
               when a.before->>'status' = 'isolated' and a.after->>'status' = 'active' then 'reactivation'
             end as kind,
             op.price as old_price, np.price as new_price, p.price as price
      from audit_logs a
      join subscriptions s on s.id::text = a.entity_id
      join packages p on p.id = s.package_id
      left join packages op on op.id::text = a.before->>'packageId'
      left join packages np on np.id::text = a.after->>'packageId'
      ${AREA_JOIN}
      where a.entity_type = 'subscription' and a.action in ('subscription.update', 'subscription.status')
        and not s.is_fasum and a.at >= ${tsFrom(ctx)} and a.at < ${tsTo(ctx)} ${subFilters(ctx)}`),
  ]);

  const moves: Move[] = [];
  for (const r of news) moves.push({ month: r.month, kind: "new", n: num(r.n), amount: num(r.amount) });
  for (const r of churn) moves.push({ month: r.month, kind: "churn", n: num(r.n), amount: num(r.amount) });
  for (const r of restores) moves.push({ month: r.month, kind: "reactivation", n: num(r.n), amount: num(r.amount) });
  for (const a of audits) {
    if (a.kind === "isolated" || a.kind === "reactivation") moves.push({ month: a.month, kind: a.kind, n: 1, amount: num(a.price) });
    else if (a.kind === "package" && a.old_price !== null && a.new_price !== null) {
      const change = classifyPackageChange(num(a.old_price), num(a.new_price));
      if (change) moves.push({ month: a.month, kind: change.kind, n: 1, amount: Math.abs(change.delta) });
    }
  }

  const cell = (month: string, kind: MrrMovementKind) => {
    const list = moves.filter((m) => m.month === month && m.kind === kind);
    return { n: sumBy(list, (m) => m.n), amount: sumBy(list, (m) => m.amount) };
  };
  const rows: Record<string, ReportCell>[] = ctx.period.months.map((m) => {
    const row: Record<string, ReportCell> = { month: monthLabel(m) };
    let net = 0;
    for (const kind of MRR_MOVEMENT_KINDS) {
      const c = cell(m, kind);
      row[`${kind}N`] = c.n;
      row[`${kind}Amount`] = c.amount;
      net += mrrSigned(kind, c.amount);
    }
    row.net = net;
    return row;
  });
  const totals: Record<string, ReportCell> = { month: "Total" };
  for (const kind of MRR_MOVEMENT_KINDS) {
    totals[`${kind}N`] = sumBy(rows, (r) => Number(r[`${kind}N`]));
    totals[`${kind}Amount`] = sumBy(rows, (r) => Number(r[`${kind}Amount`]));
  }
  totals.net = sumBy(rows, (r) => Number(r.net));
  const labels: Record<MrrMovementKind, string> = { new: "Baru", churn: "Churn", upgrade: "Naik paket", downgrade: "Turun paket", reactivation: "Aktif kembali", isolated: "Isolir" };
  return {
    columns: [
      col.text("month", "Bulan"),
      ...MRR_MOVEMENT_KINDS.flatMap((k) => [col.int(`${k}N`, `${labels[k]} (layanan)`), col.money(`${k}Amount`, `${labels[k]} (Rp/bln)`)]),
      col.money("net", "Perubahan MRR bersih"),
    ],
    rows,
    totals,
    description: "Perubahan pendapatan berulang bulanan (MRR) dari pelanggan baru, berhenti, ganti paket, isolir dan buka isolir.",
    note: "Nilai memakai harga paket saat ini (riwayat harga tidak disimpan). Buka isolir mencakup pembayaran yang membuka isolir dan perubahan status manual; ganti paket diambil dari audit.",
  };
}

async function summary(ctx: ReportCtx) {
  const [m, c] = await Promise.all([monthly(ctx), collection(ctx)]);
  const last = m.rows.at(-1);
  return [
    { key: "revenueTotal", label: "Pendapatan periode", type: "money" as const, value: (m.totals?.total as number) ?? 0 },
    { key: "revenueLast", label: `Pendapatan ${ctx.period.toMonth}`, type: "money" as const, value: (last?.total as number) ?? 0 },
    { key: "collectionRate", label: "Tingkat tertagih", type: "percent" as const, value: (c.totals?.rate as number) ?? 0 },
    { key: "paymentCount", label: "Jumlah pembayaran", type: "integer" as const, value: (m.totals?.count as number) ?? 0 },
  ];
}

export const revenueReport: ReportModule = {
  tables: { monthly, collection, byPackage, byArea, byCashier, mrrMovement },
  summary,
};
