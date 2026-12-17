/**
 * Dashboard bisnis & jaringan. Bagian yang tampil mengikuti peran (server mengirim null untuk bagian
 * yang tidak boleh dilihat; lihat apps/api/src/routes/dashboard.ts): kasir tanpa saldo kas/laba,
 * NOC hanya jaringan, teknisi tidak melihat angka bisnis.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { canUseTickets, ticketPermissions } from "@omvi/core";
import { AlertTriangle, Banknote, Boxes, ClipboardCheck, LifeBuoy, RadioTower, Siren, TrendingUp, UserMinus, Users, Wallet, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { Page } from "../components/layout/app-shell";
import { Chart } from "../components/chart/chart";
import { AXIS_LINE, CHART_COLORS, escapeHtml, fmtMonth, fmtNumber, fmtRupiah, fmtRupiahShort, SPLIT_LINE } from "../components/chart/theme";
import { Badge, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from "../components/ui";
import { dashboardQuery, meQuery, ticketSummaryQuery } from "../lib/queries";
import type { Dashboard, StaffRole } from "../lib/types";
import { cn, formatNumber } from "../lib/utils";
import { LowStockWidget } from "./inventory/low-stock-widget";
import { pendingValidationCountQuery } from "./work-orders/validation-badge";
import { alarmCountQuery } from "./alarms/api";

function Stat({ label, value, hint, icon, tone = "slate", to }: { label: string; value: ReactNode; hint?: ReactNode; icon: ReactNode; tone?: "slate" | "red" | "green" | "amber"; to?: "/customers" | "/finance" | "/inventory" | "/noc" | "/noc/alarms" | "/tickets" | "/work-orders/validation" }) {
  const color = { slate: "text-slate-900", red: "text-red-700", green: "text-green-700", amber: "text-amber-700" }[tone];
  const body = (
    <CardContent className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
        <p className={cn("mt-1 truncate text-2xl font-semibold tabular-nums", color)}>{value}</p>
        {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
      </div>
      <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">{icon}</div>
    </CardContent>
  );
  return <Card className={to ? "transition-shadow hover:shadow-md" : undefined}>{to ? <Link to={to}>{body}</Link> : body}</Card>;
}

const monthLabels = (d: Dashboard) => d.months.map(fmtMonth);

/** Alarm akar aktif (mesin alarm NOC); sama dengan lencana menu Alarm. Hanya untuk peran yang melihat jaringan. */
function AlarmStat() {
  const q = useQuery(alarmCountQuery);
  if (!q.data) return null;
  const { open, unacked, bySeverity } = q.data;
  const hot = bySeverity.critical + bySeverity.major > 0;
  return (
    <Stat
      label="Alarm aktif"
      value={formatNumber(open)}
      hint={open > 0 ? `${formatNumber(unacked)} belum di-ack · ${formatNumber(bySeverity.critical)} kritis, ${formatNumber(bySeverity.major)} mayor` : "tidak ada alarm akar terbuka"}
      icon={<Siren className="size-5" />}
      tone={open === 0 ? "green" : hot ? "red" : "amber"}
      to="/noc/alarms"
    />
  );
}

function growthOption(d: Dashboard) {
  const b = d.business!;
  return {
    legend: { data: ["PSB baru", "Berhenti"] },
    xAxis: { type: "category", data: monthLabels(d), axisLine: AXIS_LINE, axisTick: { show: false } },
    yAxis: { type: "value", minInterval: 1, splitLine: SPLIT_LINE },
    series: [
      { name: "PSB baru", type: "bar", barMaxWidth: 18, itemStyle: { borderRadius: [4, 4, 0, 0] }, data: b.psbPerMonth },
      { name: "Berhenti", type: "bar", barMaxWidth: 18, itemStyle: { borderRadius: [4, 4, 0, 0] }, data: b.churnPerMonth },
    ],
  };
}

/** Sumbu rupiah; tanpa data sama sekali dipakai rentang tetap supaya label tidak berupa pecahan ("Rp 0,2"). */
function rupiahAxis(...series: number[][]) {
  const empty = series.every((s) => s.every((v) => v === 0));
  return { type: "value" as const, ...(empty ? { min: 0, max: 100_000 } : {}), axisLabel: { formatter: (v: number) => fmtRupiahShort(v) }, splitLine: SPLIT_LINE };
}

function revenueOption(d: Dashboard) {
  const r = d.revenue!;
  const bar = (name: string, data: number[]) => ({
    name,
    type: "bar",
    stack: "total",
    barMaxWidth: 28,
    // Jarak 2px antar segmen supaya warna tidak menyatu
    itemStyle: { borderColor: "#fff", borderWidth: 1 },
    data,
  });
  return {
    legend: { data: ["Tunai", "Transfer", "Gateway"] },
    tooltip: {
      formatter: (params: Array<{ axisValueLabel: string; marker: string; seriesName: string; value: number }>) => {
        const total = params.reduce((s, p) => s + p.value, 0);
        return `${escapeHtml(params[0]!.axisValueLabel)}<br/>${params.map((p) => `${p.marker} ${p.seriesName}: ${fmtRupiah(p.value)}`).join("<br/>")}<br/><b>Total: ${fmtRupiah(total)}</b>`;
      },
    },
    xAxis: { type: "category", data: monthLabels(d), axisLine: AXIS_LINE, axisTick: { show: false } },
    yAxis: rupiahAxis(r.revenueByMethod.cash, r.revenueByMethod.transfer, r.revenueByMethod.gateway),
    series: [bar("Tunai", r.revenueByMethod.cash), bar("Transfer", r.revenueByMethod.transfer), bar("Gateway", r.revenueByMethod.gateway)],
  };
}

function mrrOption(d: Dashboard) {
  const pk = [...d.revenue!.mrr.byPackage].reverse();
  return {
    legend: false,
    grid: { top: 8, left: 8, right: 24, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (p: Array<{ dataIndex: number }>) => {
        const item = pk[p[0]!.dataIndex]!;
        return `${escapeHtml(item.name)}<br/>${fmtNumber(item.subscriptions)} pelanggan × ${fmtRupiah(item.price)}<br/><b>${fmtRupiah(item.amount)}</b>`;
      },
    },
    xAxis: { type: "value", axisLabel: { formatter: (v: number) => fmtRupiahShort(v) }, splitLine: SPLIT_LINE },
    yAxis: { type: "category", data: pk.map((p) => p.name), axisLine: AXIS_LINE, axisTick: { show: false } },
    series: [{ type: "bar", barMaxWidth: 16, itemStyle: { borderRadius: [0, 4, 4, 0], color: CHART_COLORS.blue }, data: pk.map((p) => p.amount) }],
  };
}

function ponOption(d: Dashboard) {
  const pon = [...d.network!.pon].reverse();
  const color = (p: number) => (p >= 90 ? CHART_COLORS.critical : p >= 70 ? CHART_COLORS.warning : CHART_COLORS.blue);
  return {
    legend: false,
    grid: { top: 8, left: 8, right: 24, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (p: Array<{ dataIndex: number }>) => {
        const x = pon[p[0]!.dataIndex]!;
        return `${escapeHtml(x.name)}${x.portCode ? ` (${escapeHtml(x.portCode)})` : ""}<br/>${fmtNumber(x.used)} / ${fmtNumber(x.capacity)} pelanggan (${fmtNumber(x.percent)}%)`;
      },
    },
    xAxis: { type: "value", min: 0, max: 100, axisLabel: { formatter: (v: number) => `${v}%` }, splitLine: SPLIT_LINE },
    yAxis: { type: "category", data: pon.map((p) => p.name), axisLine: AXIS_LINE, axisTick: { show: false } },
    series: [{ type: "bar", barMaxWidth: 14, itemStyle: { borderRadius: [0, 4, 4, 0] }, data: pon.map((p) => ({ value: p.percent, itemStyle: { color: color(p.percent) } })) }],
  };
}

function profitOption(d: Dashboard) {
  const c = d.cash!;
  return {
    legend: { data: ["Kas masuk", "Kas keluar", "Laba kas"] },
    tooltip: { valueFormatter: (v: number) => fmtRupiah(v) },
    xAxis: { type: "category", data: monthLabels(d), axisLine: AXIS_LINE, axisTick: { show: false } },
    yAxis: rupiahAxis(c.incomePerMonth, c.expensePerMonth, c.profitPerMonth),
    series: [
      { name: "Kas masuk", type: "bar", barMaxWidth: 16, itemStyle: { borderRadius: [4, 4, 0, 0] }, data: c.incomePerMonth },
      { name: "Kas keluar", type: "bar", barMaxWidth: 16, itemStyle: { borderRadius: [4, 4, 0, 0] }, data: c.expensePerMonth },
      { name: "Laba kas", type: "line", lineStyle: { width: 2 }, symbolSize: 6, data: c.profitPerMonth },
    ],
  };
}

function overdueOption(d: Dashboard) {
  const b = d.revenue!.overdue.buckets;
  return {
    legend: false,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (p: Array<{ dataIndex: number }>) => {
        const x = b[p[0]!.dataIndex]!;
        return `${escapeHtml(x.label)}<br/>${fmtNumber(x.count)} layanan · ${fmtRupiah(x.amount)}`;
      },
    },
    xAxis: { type: "category", data: b.map((x) => x.label), axisLine: AXIS_LINE, axisTick: { show: false } },
    yAxis: { type: "value", minInterval: 1, splitLine: SPLIT_LINE },
    series: [{ type: "bar", barMaxWidth: 32, itemStyle: { borderRadius: [4, 4, 0, 0], color: CHART_COLORS.orange }, data: b.map((x) => x.count) }],
  };
}

function ChartCard({ title, hint, children, className }: { title: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader>
        <div>
          <CardTitle>{title}</CardTitle>
          {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Kpis({ d }: { d: Dashboard }) {
  const b = d.business;
  const r = d.revenue;
  const c = d.cash;
  const n = d.network;
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {b && <Stat label="Pelanggan aktif" value={formatNumber(b.subscriptions.active)} hint={`+ ${formatNumber(b.subscriptions.fasum)} FASUM · ${formatNumber(b.subscriptions.pendingInstall)} menunggu pasang`} icon={<Users className="size-5" />} to="/customers" />}
      {b && <Stat label="Isolir" value={formatNumber(b.subscriptions.isolated)} hint={`${formatNumber(b.subscriptions.terminated)} berhenti (total)`} icon={<UserMinus className="size-5" />} tone={b.subscriptions.isolated > 0 ? "amber" : "slate"} to="/customers" />}
      {r && <Stat label="MRR" value={fmtRupiah(r.mrr.total)} hint={`${formatNumber(r.mrr.subscriptions)} layanan aktif berbayar`} icon={<TrendingUp className="size-5" />} />}
      {r && <Stat label={`Pendapatan ${fmtMonth(d.months.at(-1)!)}`} value={fmtRupiah(r.lastMonthRevenue)} hint="pembayaran tidak void" icon={<Banknote className="size-5" />} />}
      {r && (
        <Stat
          label="Tunggakan"
          value={fmtRupiah(r.overdue.amount)}
          hint={`${formatNumber(r.overdue.count)} layanan lewat jatuh tempo (1 siklus)`}
          icon={<AlertTriangle className="size-5" />}
          tone={r.overdue.count > 0 ? "red" : "slate"}
        />
      )}
      {c && <Stat label="Saldo kas" value={fmtRupiah(c.totalBalance)} hint={`${c.accounts.length} akun aktif`} icon={<Wallet className="size-5" />} to="/finance" />}
      {n && <Stat label="ONU bermasalah" value={formatNumber(n.problemOnus)} hint="redaman di luar ambang" icon={<WifiOff className="size-5" />} tone={n.problemOnus > 0 ? "red" : "green"} to="/noc" />}
      {n && <AlarmStat />}
      {n && <Stat label="Port ODP terpakai" value={`${formatNumber(n.odp.usedPorts)} / ${formatNumber(n.odp.totalPorts)}`} hint={`${n.odp.fillPercent}% dari ${formatNumber(n.odp.total)} ODP`} icon={<RadioTower className="size-5" />} />}
      {b && <Stat label="Stok menipis" value={formatNumber(b.lowStockCount)} hint="barang habis atau di bawah minimum" icon={<Boxes className="size-5" />} tone={b.lowStockCount > 0 ? "amber" : "slate"} to="/inventory" />}
    </div>
  );
}

/** Antrean kerja: tiket berjalan (helpdesk) dan WO menunggu validasi; tampil sesuai hak akses. */
function WorkQueue({ roles }: { roles: readonly StaffRole[] }) {
  const canTickets = canUseTickets(ticketPermissions(roles));
  // Antrean validasi bisa dilihat owner, super admin & admin (API menolak role lain)
  const canValidation = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin");
  const tickets = useQuery(ticketSummaryQuery(canTickets));
  const pending = useQuery({ ...pendingValidationCountQuery, enabled: canValidation });
  if (!canTickets && !canValidation) return null;
  const t = tickets.data;
  return (
    <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {canTickets && (
        <Stat
          label="Tiket berjalan"
          value={t ? formatNumber(t.open) : "–"}
          hint={t ? `${formatNumber(t.breached)} lewat SLA · ${formatNumber(t.unassigned)} belum ditugaskan` : "memuat…"}
          icon={<LifeBuoy className="size-5" />}
          tone={t && t.breached > 0 ? "red" : "slate"}
          to="/tickets"
        />
      )}
      {canValidation && (
        <Stat
          label="Menunggu validasi"
          value={pending.data ? formatNumber(pending.data.count) : "–"}
          hint="work order yang hasilnya sudah dikirim teknisi"
          icon={<ClipboardCheck className="size-5" />}
          tone={pending.data && pending.data.count > 0 ? "amber" : "slate"}
          to="/work-orders/validation"
        />
      )}
    </div>
  );
}

function Technicians({ d }: { d: Dashboard }) {
  const items = d.technicians!.items;
  return (
    <ChartCard title="Kinerja teknisi" hint="Work order tervalidasi/ditutup per bulan dan rata-rata waktu dari penugasan sampai laporan masuk" className="lg:col-span-2">
      {items.length === 0 ? (
        <p className="text-sm text-slate-500">Belum ada work order tervalidasi pada rentang ini.</p>
      ) : (
        // tabIndex=0: tabel yang lebih lebar dari layar HP bisa digeser dengan panah papan ketik (WCAG 2.1.1)
        <div role="region" aria-label="Tabel kinerja teknisi" tabIndex={0} className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-2 pr-3 font-medium">Teknisi</th>
                {d.months.slice(-6).map((m) => (
                  <th key={m} className="px-2 py-2 text-right font-medium">
                    {fmtMonth(m)}
                  </th>
                ))}
                <th className="px-2 py-2 text-right font-medium">Total</th>
                <th className="pl-3 py-2 text-right font-medium">Rata-rata ke laporan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((t) => (
                <tr key={t.staffId}>
                  <td className="py-2 pr-3 font-medium text-slate-800">{t.name}</td>
                  {t.perMonth.slice(-6).map((n, i) => (
                    <td key={i} className="px-2 py-2 text-right tabular-nums text-slate-600">
                      {n || "–"}
                    </td>
                  ))}
                  <td className="px-2 py-2 text-right font-semibold tabular-nums">{t.total}</td>
                  <td className="pl-3 py-2 text-right tabular-nums text-slate-600">{t.avgHoursToSubmit === null ? "–" : `${fmtNumber(t.avgHoursToSubmit)} jam`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ChartCard>
  );
}

export function DashboardPage() {
  const me = useQuery(meQuery);
  const q = useQuery(dashboardQuery(12));
  const d = q.data;
  const anyAccess = d ? Object.values(d.access).some(Boolean) : true;

  return (
    <Page>
      <PageHeader title={`Halo, ${me.data?.name ?? ""}`} description="Ringkasan bisnis & jaringan OMVI NET. Pembagian bulan mengikuti zona waktu Asia/Jakarta." />
      {me.data && <WorkQueue roles={me.data.roles} />}
      {q.isPending ? (
        <LoadingBlock />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : !anyAccess ? (
        <EmptyState title="Tidak ada ringkasan untuk peran Anda">Pekerjaan Anda ada di menu Work Order dan Pelanggan.</EmptyState>
      ) : (
        <div className="space-y-6">
          <Kpis d={q.data} />

          <div className="grid gap-6 lg:grid-cols-2">
            {d!.business && (
              <ChartCard title="PSB baru vs berhenti" hint="Per bulan, tanpa FASUM">
                <Chart option={growthOption(d!)} ariaLabel="Grafik batang PSB baru dan pelanggan berhenti per bulan" />
              </ChartCard>
            )}
            {d!.revenue && (
              <ChartCard title="Pendapatan per bulan" hint="Pembayaran tidak void, per metode">
                <Chart option={revenueOption(d!)} ariaLabel="Grafik batang bertumpuk pendapatan per bulan menurut metode bayar" />
              </ChartCard>
            )}
            {d!.revenue && (
              <ChartCard title="MRR per paket" hint="Layanan aktif non-FASUM × harga paket">
                {d!.revenue.mrr.byPackage.length === 0 ? <p className="text-sm text-slate-500">Belum ada layanan aktif.</p> : <Chart option={mrrOption(d!)} height={Math.max(160, d!.revenue.mrr.byPackage.length * 44)} ariaLabel="Grafik batang MRR per paket" />}
              </ChartCard>
            )}
            {d!.revenue && (
              <ChartCard title="Tunggakan menurut umur" hint="Layanan aktif/isolir non-FASUM yang lewat jatuh tempo">
                <Chart option={overdueOption(d!)} height={220} ariaLabel="Grafik jumlah layanan menunggak menurut umur tunggakan" />
              </ChartCard>
            )}
            {d!.network && (
              <ChartCard title="Utilisasi PON" hint="Pelanggan terpakai dari kapasitas 128 per PON · kuning ≥ 70%, merah ≥ 90%">
                {d!.network.pon.length === 0 ? (
                  <EmptyState title="Belum ada area">
                    Mulai dari menu <Link to="/topology" className="font-medium text-brand-700 underline">Topologi</Link>.
                  </EmptyState>
                ) : (
                  <Chart option={ponOption(d!)} height={Math.max(160, d!.network.pon.length * 36)} ariaLabel="Grafik batang utilisasi PON per area" />
                )}
              </ChartCard>
            )}
            {d!.network && (
              <ChartCard title="Pengisian ODP" hint={`${fmtNumber(d!.network.odp.usedPorts)} dari ${fmtNumber(d!.network.odp.totalPorts)} port terpakai`}>
                <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {d!.network.odp.buckets.map((b) => (
                    <li key={b.key} className="rounded-lg border border-slate-100 px-3 py-2">
                      <p className="text-xs text-slate-500">{b.label}</p>
                      <p className="text-lg font-semibold tabular-nums">{formatNumber(b.count)}</p>
                    </li>
                  ))}
                </ul>
                {d!.network.odp.nearlyFull.length > 0 && (
                  <div className="mt-4">
                    <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Hampir penuh (≥ 75%)</p>
                    <ul className="divide-y divide-slate-100 text-sm">
                      {d!.network.odp.nearlyFull.map((o) => (
                        <li key={o.id} className="flex items-center justify-between py-1.5">
                          <span className="font-mono text-xs text-slate-700">{o.code}</span>
                          <Badge tone={o.used >= o.ports ? "red" : "amber"}>
                            {o.used}/{o.ports} port
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </ChartCard>
            )}
            {d!.cash && (
              <ChartCard title="Laba kas per bulan" hint="Kas masuk − keluar, tanpa transfer antar akun, kasbon dan modal">
                <Chart option={profitOption(d!)} ariaLabel="Grafik kas masuk, kas keluar dan laba kas per bulan" />
              </ChartCard>
            )}
            {d!.cash && (
              <ChartCard title="Saldo per akun kas">
                <ul className="divide-y divide-slate-100 text-sm">
                  {d!.cash.accounts.map((a) => (
                    <li key={a.id} className="flex items-center justify-between py-2">
                      <span className="text-slate-700">{a.name}</span>
                      <span className="tabular-nums font-medium text-slate-900">{fmtRupiah(a.balance)}</span>
                    </li>
                  ))}
                </ul>
              </ChartCard>
            )}
            {d!.technicians && <Technicians d={d!} />}
          </div>

          {d!.business && (
            <div className="grid gap-6 lg:grid-cols-3">
              <LowStockWidget />
            </div>
          )}
        </div>
      )}
    </Page>
  );
}
