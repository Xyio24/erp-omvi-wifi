/**
 * Laporan Keuangan (basis kas): arus kas per akun dan kategori, laba rugi sederhana, komisi per pegawai, dan
 * kasbon berjalan. Transfer antar akun tidak dihitung sebagai pemasukan/pengeluaran; kategori yang dikecualikan
 * dari laba rugi (kasbon, modal/prive) tidak masuk laba. Koreksi = baris pembalik, jadi jumlahnya sudah netto.
 */
import { pct } from "@omvi/core";
import { sql } from "@omvi/db";
import { col, monthLabel, monthOf, num, rowsOf, sumBy, type ReportCtx, type ReportModule, type TableBody } from "./shared";

const PERIOD = (ctx: ReportCtx) => sql`t.tx_date >= ${ctx.period.from}::date and t.tx_date < ${ctx.period.toExclusive}::date`;

async function cashByAccount(ctx: ReportCtx): Promise<TableBody> {
  const signed = sql`(case when t.direction = 'in' then t.amount else -t.amount end)`;
  const rows = await rowsOf<{ name: string; type: string; opening: number; income: number; expense: number; tin: number; tout: number }>(sql`
    select a.name, a.type, (a.opening_balance + coalesce(sum(${signed}) filter (where t.tx_date < ${ctx.period.from}::date), 0))::float8 as opening,
           coalesce(sum(t.amount) filter (where t.direction = 'in' and t.transfer_group_id is null and ${PERIOD(ctx)}), 0)::float8 as income,
           coalesce(sum(t.amount) filter (where t.direction = 'out' and t.transfer_group_id is null and ${PERIOD(ctx)}), 0)::float8 as expense,
           coalesce(sum(t.amount) filter (where t.direction = 'in' and t.transfer_group_id is not null and ${PERIOD(ctx)}), 0)::float8 as tin,
           coalesce(sum(t.amount) filter (where t.direction = 'out' and t.transfer_group_id is not null and ${PERIOD(ctx)}), 0)::float8 as tout
    from cash_accounts a
    left join cash_transactions t on t.account_id = a.id and t.tx_date < ${ctx.period.toExclusive}::date
    group by a.id, a.name, a.type, a.opening_balance
    order by a.name`);
  const typeLabel: Record<string, string> = { cash: "Tunai", bank: "Bank", ewallet: "Dompet digital" };
  const body = rows.map((r) => {
    const opening = num(r.opening);
    const closing = opening + num(r.income) - num(r.expense) + num(r.tin) - num(r.tout);
    return { name: r.name, type: typeLabel[r.type] ?? r.type, opening, income: num(r.income), expense: num(r.expense), transferIn: num(r.tin), transferOut: num(r.tout), closing };
  });
  return {
    columns: [col.text("name", "Akun"), col.text("type", "Jenis"), col.money("opening", "Saldo awal"), col.money("income", "Masuk"), col.money("expense", "Keluar"), col.money("transferIn", "Transfer masuk"), col.money("transferOut", "Transfer keluar"), col.money("closing", "Saldo akhir")],
    rows: body,
    totals: { name: "Total", type: null, opening: sumBy(body, (r) => r.opening), income: sumBy(body, (r) => r.income), expense: sumBy(body, (r) => r.expense), transferIn: sumBy(body, (r) => r.transferIn), transferOut: sumBy(body, (r) => r.transferOut), closing: sumBy(body, (r) => r.closing) },
    description: "Saldo awal = saldo pembukaan + mutasi sebelum periode. Transfer antar akun ditampilkan terpisah.",
  };
}

async function cashByCategory(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ name: string; excluded: boolean; n: number; income: number; expense: number }>(sql`
    select coalesce(cat.name, 'Tanpa kategori') as name, coalesce(cat.exclude_from_pnl, false) as excluded, count(*)::int as n,
           coalesce(sum(t.amount) filter (where t.direction = 'in'), 0)::float8 as income,
           coalesce(sum(t.amount) filter (where t.direction = 'out'), 0)::float8 as expense
    from cash_transactions t left join cash_categories cat on cat.id = t.category_id
    where ${PERIOD(ctx)} and t.transfer_group_id is null
    group by 1, 2 order by 1`);
  const body = rows.map((r) => ({ name: r.name, scope: r.excluded ? "Di luar laba rugi" : "Laba rugi", count: num(r.n), income: num(r.income), expense: num(r.expense), net: num(r.income) - num(r.expense) }));
  return {
    columns: [col.text("name", "Kategori"), col.text("scope", "Perlakuan"), col.int("count", "Transaksi"), col.money("income", "Masuk"), col.money("expense", "Keluar"), col.money("net", "Selisih")],
    rows: body,
    totals: { name: "Total", scope: null, count: sumBy(body, (r) => r.count), income: sumBy(body, (r) => r.income), expense: sumBy(body, (r) => r.expense), net: sumBy(body, (r) => r.net) },
  };
}

async function loadProfitLoss(ctx: ReportCtx) {
  const rows = await rowsOf<{ name: string; direction: string; amount: number }>(sql`
    select coalesce(cat.name, 'Tanpa kategori') as name, t.direction, sum(t.amount)::float8 as amount
    from cash_transactions t left join cash_categories cat on cat.id = t.category_id
    where ${PERIOD(ctx)} and t.transfer_group_id is null and coalesce(cat.exclude_from_pnl, false) = false
    group by 1, 2 order by 3 desc, 1`);
  const income = rows.filter((r) => r.direction === "in");
  const expense = rows.filter((r) => r.direction === "out");
  return { income, expense, totalIncome: sumBy(income, (r) => num(r.amount)), totalExpense: sumBy(expense, (r) => num(r.amount)) };
}

async function profitLoss(ctx: ReportCtx): Promise<TableBody> {
  const pl = await loadProfitLoss(ctx);
  const rows = [
    ...pl.income.map((r) => ({ group: "Pemasukan", name: r.name, amount: num(r.amount), share: pct(num(r.amount), pl.totalIncome) })),
    { group: "Pemasukan", name: "Total pemasukan", amount: pl.totalIncome, share: pl.totalIncome > 0 ? 100 : null },
    ...pl.expense.map((r) => ({ group: "Pengeluaran", name: r.name, amount: num(r.amount), share: pct(num(r.amount), pl.totalExpense) })),
    { group: "Pengeluaran", name: "Total pengeluaran", amount: pl.totalExpense, share: pl.totalExpense > 0 ? 100 : null },
  ];
  return {
    columns: [col.text("group", "Kelompok"), col.text("name", "Kategori"), col.money("amount", "Jumlah"), col.pct("share", "Porsi")],
    rows,
    totals: { group: "Laba bersih", name: null, amount: pl.totalIncome - pl.totalExpense, share: null },
    description: "Laba rugi sederhana berbasis kas: pemasukan dikurangi pengeluaran, tanpa transfer antar akun dan kategori di luar laba rugi.",
  };
}

async function profitLossMonthly(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ month: string; income: number; expense: number }>(sql`
    select ${monthOf(sql`t.tx_date`)} as month,
           coalesce(sum(t.amount) filter (where t.direction = 'in'), 0)::float8 as income,
           coalesce(sum(t.amount) filter (where t.direction = 'out'), 0)::float8 as expense
    from cash_transactions t left join cash_categories cat on cat.id = t.category_id
    where ${PERIOD(ctx)} and t.transfer_group_id is null and coalesce(cat.exclude_from_pnl, false) = false
    group by 1`);
  const body = ctx.period.months.map((m) => {
    const r = rows.find((x) => x.month === m);
    const income = num(r?.income);
    const expense = num(r?.expense);
    return { month: monthLabel(m), income, expense, profit: income - expense, margin: pct(income - expense, income) };
  });
  const income = sumBy(body, (r) => r.income);
  const expense = sumBy(body, (r) => r.expense);
  return {
    columns: [col.text("month", "Bulan"), col.money("income", "Pemasukan"), col.money("expense", "Pengeluaran"), col.money("profit", "Laba"), col.pct("margin", "Margin")],
    rows: body,
    totals: { month: "Total", income, expense, profit: income - expense, margin: pct(income - expense, income) },
  };
}

async function commissions(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ name: string; accrued: number; paid: number; deducted: number; outstanding: number; cancelled: number }>(sql`
    select coalesce(st.name, 'Tanpa pegawai') as name,
           coalesce(sum(c.amount) filter (where c.status <> 'cancelled' and c.created_at >= ${ctx.period.from}::date::timestamp at time zone 'Asia/Jakarta' and c.created_at < ${ctx.period.toExclusive}::date::timestamp at time zone 'Asia/Jakarta'), 0)::float8 as accrued,
           coalesce(sum(c.amount) filter (where c.status = 'paid' and c.paid_date >= ${ctx.period.from}::date and c.paid_date < ${ctx.period.toExclusive}::date), 0)::float8 as paid,
           coalesce(sum(c.deducted_amount) filter (where c.status = 'paid' and c.paid_date >= ${ctx.period.from}::date and c.paid_date < ${ctx.period.toExclusive}::date), 0)::float8 as deducted,
           coalesce(sum(c.amount) filter (where c.status = 'accrued'), 0)::float8 as outstanding,
           coalesce(sum(c.amount) filter (where c.status = 'cancelled' and c.updated_at >= ${ctx.period.from}::date::timestamp at time zone 'Asia/Jakarta' and c.updated_at < ${ctx.period.toExclusive}::date::timestamp at time zone 'Asia/Jakarta'), 0)::float8 as cancelled
    from commissions c left join staff st on st.id = c.staff_id
    group by 1 order by 1`);
  const body = rows
    .map((r) => ({ name: r.name, accrued: num(r.accrued), paid: num(r.paid), deducted: num(r.deducted), outstanding: num(r.outstanding), cancelled: num(r.cancelled) }))
    .filter((r) => r.accrued || r.paid || r.deducted || r.outstanding || r.cancelled);
  return {
    columns: [col.text("name", "Pegawai"), col.money("accrued", "Timbul pada periode"), col.money("paid", "Dibayar pada periode"), col.money("deducted", "Dipotong untuk kasbon"), col.money("cancelled", "Dibatalkan"), col.money("outstanding", "Belum dibayar (saat ini)")],
    rows: body,
    totals: { name: "Total", accrued: sumBy(body, (r) => r.accrued), paid: sumBy(body, (r) => r.paid), deducted: sumBy(body, (r) => r.deducted), cancelled: sumBy(body, (r) => r.cancelled), outstanding: sumBy(body, (r) => r.outstanding) },
    description: "Fee PSB, fee sales/AE dan cashback per penerima. 'Belum dibayar' adalah posisi saat laporan dibuat.",
  };
}

async function advances(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ name: string; n: number; given: number; repaid: number; oldest: string }>(sql`
    select st.name, count(*)::int as n, sum(a.amount)::float8 as given,
           coalesce(sum((select sum(r.amount) from advance_repayments r where r.advance_id = a.id and r.voided_at is null and r.repayment_date <= ${ctx.asOf}::date)), 0)::float8 as repaid,
           min(a.advance_date)::text as oldest
    from staff_advances a join staff st on st.id = a.staff_id
    where a.status = 'open' and a.advance_date <= ${ctx.asOf}::date
    group by st.id, st.name order by st.name`);
  const body = rows
    .map((r) => ({ name: r.name, count: num(r.n), given: num(r.given), repaid: num(r.repaid), outstanding: num(r.given) - num(r.repaid), oldest: r.oldest }))
    .filter((r) => r.outstanding > 0);
  return {
    columns: [col.text("name", "Pegawai"), col.int("count", "Kasbon berjalan"), col.money("given", "Diberikan"), col.money("repaid", "Sudah dikembalikan"), col.money("outstanding", "Sisa"), col.date("oldest", "Kasbon tertua")],
    rows: body,
    totals: { name: "Total", count: sumBy(body, (r) => r.count), given: sumBy(body, (r) => r.given), repaid: sumBy(body, (r) => r.repaid), outstanding: sumBy(body, (r) => r.outstanding), oldest: null },
    description: `Kasbon yang belum lunas per ${ctx.asOf} (tidak bergantung pada periode).`,
  };
}

async function summary(ctx: ReportCtx) {
  const [pl, adv, bal] = await Promise.all([
    loadProfitLoss(ctx),
    advances(ctx),
    rowsOf<{ total: number }>(sql`select coalesce(sum(coalesce(b.balance, a.opening_balance)), 0)::float8 as total from cash_accounts a left join cash_account_balances b on b.account_id = a.id where a.active`),
  ]);
  return [
    { key: "income", label: "Pemasukan", type: "money" as const, value: pl.totalIncome },
    { key: "expense", label: "Pengeluaran", type: "money" as const, value: pl.totalExpense },
    { key: "profit", label: "Laba (basis kas)", type: "money" as const, value: pl.totalIncome - pl.totalExpense },
    { key: "advances", label: "Kasbon berjalan", type: "money" as const, value: Number(adv.totals?.outstanding ?? 0) },
    { key: "balance", label: "Saldo kas saat ini", type: "money" as const, value: num(bal[0]?.total) },
  ];
}

export const financeReport: ReportModule = { tables: { cashByAccount, cashByCategory, profitLoss, profitLossMonthly, commissions, advances }, summary };
