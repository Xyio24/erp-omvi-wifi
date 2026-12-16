/**
 * Dashboard bisnis & jaringan (GET /api/dashboard). Semua agregat dihitung di SQL; batas bulan memakai
 * Asia/Jakarta (kolom timestamptz dikonversi dengan `at time zone`, kolom date dipakai apa adanya).
 *
 * Hak akses (owner & super_admin selalu melihat semuanya; aturan di dashboardAccess @omvi/core):
 * - admin  : semua bagian.
 * - kasir  : pelanggan/PSB/churn/stok + pendapatan, MRR, tunggakan. TANPA saldo kas, laba kas,
 *            kinerja teknisi dan jaringan.
 * - noc    : hitungan pelanggan per status + jaringan (PON, ODP, ONU bermasalah). TANPA nominal uang.
 * - sales  : hitungan pelanggan/PSB/churn/stok saja (tanpa nominal uang).
 * - teknisi: tidak ada bagian (respons hanya berisi `access` semua false).
 * Bagian yang tidak boleh dilihat dikembalikan null (bukan dihilangkan) supaya klien tahu alasannya.
 */
import {
  BUSINESS_TIMEZONE,
  DASHBOARD_DEFAULT_MONTHS,
  DASHBOARD_MAX_MONTHS,
  MAX_CUSTOMERS_PER_PON,
  addMonthsToKey,
  dashboardAccess,
  fillMonthSeries,
  lastMonthKeys,
  monthStart,
  percentOf,
  todayLocal,
} from "@omvi/core";
import { sql } from "@omvi/db";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db";
import { findProblemOnus } from "../services/noc-problems";
import { v } from "../lib/validate";
import type { AuthedEnv } from "../types";

const TZ = BUSINESS_TIMEZONE;

const Query = z.object({
  months: z.coerce.number().int().min(1).max(DASHBOARD_MAX_MONTHS).default(DASHBOARD_DEFAULT_MONTHS),
  /** Bulan terakhir deret (YYYY-MM); bawaan bulan berjalan. */
  until: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "format bulan YYYY-MM")
    .optional(),
});

const OVERDUE_BUCKETS = [
  { key: "1-7", label: "1–7 hari", from: 1, to: 7 },
  { key: "8-30", label: "8–30 hari", from: 8, to: 30 },
  { key: "31-90", label: "31–90 hari", from: 31, to: 90 },
  { key: "90+", label: "Lebih dari 90 hari", from: 91, to: Number.POSITIVE_INFINITY },
] as const;

type MonthRow = { month: string; n: number };

export const dashboardRoutes = new Hono<AuthedEnv>().get("/", v("query", Query), async (c) => {
  const user = c.get("user");
  const access = dashboardAccess(user.roles);
  const q = c.req.valid("query");
  const now = new Date();
  const today = todayLocal(now);
  const months = q.until
    ? Array.from({ length: q.months }, (_, i) => addMonthsToKey(q.until!, i - (q.months - 1)))
    : lastMonthKeys(q.months, now);
  const first = monthStart(months[0]!);
  const afterLast = monthStart(addMonthsToKey(months.at(-1)!, 1));
  const series = (rows: MonthRow[]) => fillMonthSeries(months, rows.map((r) => ({ month: r.month, value: Number(r.n) })));

  // Batas deret sebagai timestamptz (awal bulan pertama & awal bulan setelah yang terakhir, WIB)
  const tsFrom = sql`(${first}::date::timestamp at time zone ${TZ})`;
  const tsTo = sql`(${afterLast}::date::timestamp at time zone ${TZ})`;

  // Bagian-bagian dihitung paralel (tiap bagian sendiri sudah paralel di dalamnya); yang tak boleh dilihat null
  const [business, revenue, cash, technicians, network] = await Promise.all([
    access.business ? loadBusiness() : null,
    access.revenue ? loadRevenue() : null,
    access.cash ? loadCash() : null,
    access.technicians ? loadTechnicians() : null,
    access.network ? loadNetwork() : null,
  ]);

  return c.json({
    generatedAt: now.toISOString(),
    timezone: TZ,
    today,
    months,
    access,
    business,
    revenue,
    cash,
    technicians,
    network,
  });

  async function loadBusiness() {
    const [status, psb, churn, lowStock] = await Promise.all([
      db.execute<{ key: string; n: number }>(sql`
        select case when is_fasum and status <> 'terminated' then 'fasum' else status::text end as key, count(*)::int as n
        from subscriptions group by 1`),
      db.execute<MonthRow>(sql`
        select to_char(d, 'YYYY-MM') as month, count(*)::int as n
        from (
          select coalesce(s.psb_date, (s.activated_at at time zone ${TZ})::date, (s.created_at at time zone ${TZ})::date) as d
          from subscriptions s where not s.is_fasum
        ) x
        where d >= ${first}::date and d < ${afterLast}::date
        group by 1`),
      db.execute<MonthRow>(sql`
        select to_char(s.terminated_at at time zone ${TZ}, 'YYYY-MM') as month, count(*)::int as n
        from subscriptions s
        where not s.is_fasum and s.terminated_at is not null and s.terminated_at >= ${tsFrom} and s.terminated_at < ${tsTo}
        group by 1`),
      db.execute<{ n: number }>(sql`
        select count(*)::int as n
        from items i
        left join stock_balances b on b.item_id = i.id
        where i.active and (coalesce(b.qty, 0) <= 0 or (i.min_stock > 0 and coalesce(b.qty, 0) <= i.min_stock))`),
    ]);
    const byStatus = new Map(status.rows.map((r) => [r.key, r.n]));
    const get = (k: string) => byStatus.get(k) ?? 0;
    const psbSeries = series(psb.rows);
    const churnSeries = series(churn.rows);
    const live = get("active") + get("isolated") + get("suspended") + get("pending_install") + get("fasum");
    return {
      subscriptions: {
        active: get("active"),
        isolated: get("isolated"),
        fasum: get("fasum"),
        pendingInstall: get("pending_install"),
        suspended: get("suspended"),
        terminated: get("terminated"),
        live,
      },
      psbPerMonth: psbSeries,
      churnPerMonth: churnSeries,
      netGrowthPerMonth: psbSeries.map((n, i) => n - churnSeries[i]!),
      lowStockCount: lowStock.rows[0]?.n ?? 0,
    };
  }

  async function loadRevenue() {
    const [mrr, pay, overdue] = await Promise.all([
      db.execute<{ package_id: string; name: string; price: number; n: number; amount: number }>(sql`
        select p.id as package_id, p.name, p.price, count(*)::int as n, sum(p.price)::float8 as amount
        from subscriptions s join packages p on p.id = s.package_id
        where s.status = 'active' and not s.is_fasum
        group by p.id, p.name, p.price
        order by p.sort_order, p.price`),
      db.execute<{ month: string; method: string; amount: number; n: number }>(sql`
        select to_char(pm.paid_at at time zone ${TZ}, 'YYYY-MM') as month, pm.method, sum(pm.amount)::float8 as amount, count(*)::int as n
        from payments pm
        where pm.voided_at is null and pm.paid_at >= ${tsFrom} and pm.paid_at < ${tsTo}
        group by 1, 2`),
      db.execute<{ days: number; price: number }>(sql`
        select (${today}::date - s.next_due_date)::int as days, p.price
        from subscriptions s join packages p on p.id = s.package_id
        where s.status in ('active', 'isolated') and not s.is_fasum
          and s.next_due_date is not null and s.next_due_date < ${today}::date`),
    ]);

    const methods = ["cash", "transfer", "gateway"] as const;
    const byMethod = Object.fromEntries(
      methods.map((m) => [
        m,
        fillMonthSeries(
          months,
          pay.rows.filter((r) => r.method === m).map((r) => ({ month: r.month, value: Number(r.amount) })),
        ),
      ]),
    ) as Record<(typeof methods)[number], number[]>;
    const perMonth = months.map((_, i) => methods.reduce((s, m) => s + byMethod[m][i]!, 0));
    const countPerMonth = fillMonthSeries(
      months,
      Object.values(
        pay.rows.reduce<Record<string, { month: string; value: number }>>((acc, r) => {
          (acc[r.month] ??= { month: r.month, value: 0 }).value += Number(r.n);
          return acc;
        }, {}),
      ),
    );

    const mrrByPackage = mrr.rows.map((r) => ({
      packageId: r.package_id,
      name: r.name,
      price: r.price,
      subscriptions: r.n,
      amount: Number(r.amount),
    }));
    const overdueAmount = overdue.rows.reduce((s, r) => s + r.price, 0);
    const current = months.length - 1;
    return {
      mrr: {
        total: mrrByPackage.reduce((s, p) => s + p.amount, 0),
        subscriptions: mrrByPackage.reduce((s, p) => s + p.subscriptions, 0),
        byPackage: mrrByPackage,
      },
      revenuePerMonth: perMonth,
      revenueByMethod: byMethod,
      paymentCountPerMonth: countPerMonth,
      /** Pendapatan bulan terakhir pada deret (bulan berjalan bila tanpa `until`). */
      lastMonthRevenue: perMonth[current] ?? 0,
      overdue: {
        count: overdue.rows.length,
        amount: overdueAmount,
        buckets: OVERDUE_BUCKETS.map((b) => {
          const rows = overdue.rows.filter((r) => r.days >= b.from && r.days <= b.to);
          return { key: b.key, label: b.label, count: rows.length, amount: rows.reduce((s, r) => s + r.price, 0) };
        }),
      },
    };
  }

  async function loadCash() {
    const [balances, flow] = await Promise.all([
      db.execute<{ id: string; name: string; type: string; balance: number }>(sql`
        select a.id, a.name, a.type, coalesce(b.balance, a.opening_balance)::float8 as balance
        from cash_accounts a left join cash_account_balances b on b.account_id = a.id
        where a.active order by a.name`),
      // Laba kas = kas masuk - kas keluar, tanpa kategori yang dikecualikan dari laba rugi (transfer, kasbon, modal)
      db.execute<{ month: string; income: number; expense: number }>(sql`
        select to_char(t.tx_date, 'YYYY-MM') as month,
               sum(case when t.direction = 'in' then t.amount else 0 end)::float8 as income,
               sum(case when t.direction = 'out' then t.amount else 0 end)::float8 as expense
        from cash_transactions t
        left join cash_categories cat on cat.id = t.category_id
        where t.tx_date >= ${first}::date and t.tx_date < ${afterLast}::date
          and t.transfer_group_id is null and coalesce(cat.exclude_from_pnl, false) = false
        group by 1`),
    ]);
    const income = fillMonthSeries(months, flow.rows.map((r) => ({ month: r.month, value: Number(r.income) })));
    const expense = fillMonthSeries(months, flow.rows.map((r) => ({ month: r.month, value: Number(r.expense) })));
    return {
      accounts: balances.rows.map((a) => ({ id: a.id, name: a.name, type: a.type, balance: Number(a.balance) })),
      totalBalance: balances.rows.reduce((s, a) => s + Number(a.balance), 0),
      incomePerMonth: income,
      expensePerMonth: expense,
      profitPerMonth: income.map((n, i) => n - expense[i]!),
    };
  }

  async function loadTechnicians() {
    const monthExpr = sql`coalesce(w.validated_at, w.closed_at, w.submitted_at)`;
    const [counts, avg] = await Promise.all([
      db.execute<{ staff_id: string; name: string; month: string; n: number }>(sql`
        select st.id as staff_id, st.name, to_char(${monthExpr} at time zone ${TZ}, 'YYYY-MM') as month, count(*)::int as n
        from work_order_assignees a
        join work_orders w on w.id = a.work_order_id
        join staff st on st.id = a.staff_id
        where w.status in ('validated', 'closed') and ${monthExpr} >= ${tsFrom} and ${monthExpr} < ${tsTo}
        group by st.id, st.name, 3`),
      db.execute<{ staff_id: string; hours: number; n: number }>(sql`
        select a.staff_id, avg(extract(epoch from (w.submitted_at - ev.assigned_at)) / 3600)::float8 as hours, count(*)::int as n
        from work_order_assignees a
        join work_orders w on w.id = a.work_order_id
        join lateral (
          select min(e.at) as assigned_at from work_order_events e where e.work_order_id = w.id and e.to_status = 'assigned'
        ) ev on ev.assigned_at is not null
        where w.status in ('validated', 'closed') and w.submitted_at is not null and w.submitted_at >= ev.assigned_at
          and ${monthExpr} >= ${tsFrom} and ${monthExpr} < ${tsTo}
        group by a.staff_id`),
    ]);
    const avgBy = new Map(avg.rows.map((r) => [r.staff_id, r]));
    const people = new Map<string, { staffId: string; name: string; rows: MonthRow[] }>();
    for (const r of counts.rows) {
      const p = people.get(r.staff_id) ?? { staffId: r.staff_id, name: r.name, rows: [] };
      p.rows.push({ month: r.month, n: r.n });
      people.set(r.staff_id, p);
    }
    const items = [...people.values()]
      .map((p) => {
        const perMonth = series(p.rows);
        const a = avgBy.get(p.staffId);
        return {
          staffId: p.staffId,
          name: p.name,
          perMonth,
          total: perMonth.reduce((s, n) => s + n, 0),
          avgHoursToSubmit: a ? Math.round(Number(a.hours) * 10) / 10 : null,
          submittedSamples: a?.n ?? 0,
        };
      })
      .sort((x, y) => y.total - x.total || x.name.localeCompare(y.name, "id"));
    return { items };
  }

  async function loadNetwork() {
    const [pon, odp, problems] = await Promise.all([
      db.execute<{ area_id: string; name: string; port_code: string | null; olt: string | null; used: number }>(sql`
        select a.id as area_id, a.name, p.code as port_code, o.name as olt,
               (select count(*)::int from subscriptions s
                  join odp_ports op on op.id = s.odp_port_id
                  join odps d on d.id = op.odp_id
                  join rk_ports rp on rp.id = d.rk_port_id
                  join rks r on r.id = rp.rk_id
                where r.area_id = a.id and s.status <> 'terminated') as used
        from areas a
        left join pon_ports p on p.id = a.pon_port_id
        left join olts o on o.id = p.olt_id
        order by a.name`),
      db.execute<{ id: string; code: string; ports: number; used: number }>(sql`
        select d.id, d.code,
               (select count(*)::int from odp_ports op where op.odp_id = d.id) as ports,
               (select count(*)::int from subscriptions s join odp_ports op on op.id = s.odp_port_id
                 where op.odp_id = d.id and s.status <> 'terminated') as used
        from odps d where d.status <> 'inactive'`),
      findProblemOnus({ limit: 1 }),
    ]);
    const ponItems = pon.rows.map((r) => ({
      areaId: r.area_id,
      name: r.name,
      portCode: r.port_code,
      oltName: r.olt,
      used: r.used,
      capacity: MAX_CUSTOMERS_PER_PON,
      percent: percentOf(r.used, MAX_CUSTOMERS_PER_PON),
    }));
    const odpRows = odp.rows.filter((r) => r.ports > 0);
    const bucket = (pred: (fill: number) => boolean) => odpRows.filter((r) => pred(r.used / r.ports)).length;
    const totalPorts = odpRows.reduce((s, r) => s + r.ports, 0);
    const usedPorts = odpRows.reduce((s, r) => s + Math.min(r.used, r.ports), 0);
    return {
      pon: ponItems,
      odp: {
        total: odpRows.length,
        totalPorts,
        usedPorts,
        fillPercent: percentOf(usedPorts, totalPorts),
        buckets: [
          { key: "empty", label: "Kosong", count: bucket((f) => f === 0) },
          { key: "low", label: "1–50%", count: bucket((f) => f > 0 && f <= 0.5) },
          { key: "mid", label: "51–99%", count: bucket((f) => f > 0.5 && f < 1) },
          { key: "full", label: "Penuh", count: bucket((f) => f >= 1) },
        ],
        nearlyFull: odpRows
          .filter((r) => r.used / r.ports >= 0.75)
          .sort((x, y) => y.used / y.ports - x.used / x.ports || x.code.localeCompare(y.code))
          .slice(0, 10)
          .map((r) => ({ id: r.id, code: r.code, used: r.used, ports: r.ports })),
      },
      problemOnus: problems.total,
    };
  }
});
