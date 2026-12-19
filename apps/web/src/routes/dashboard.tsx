/**
 * Dashboard bisnis & jaringan. Bagian yang tampil mengikuti peran (server mengirim null untuk bagian
 * yang tidak boleh dilihat; lihat apps/api/src/routes/dashboard.ts): kasir tanpa saldo kas/laba,
 * NOC hanya jaringan, teknisi tidak melihat angka bisnis.
 *
 * Tata letak (rencana 6, tipe Dashboard): titik fokus adalah panel "Perlu tindakan" (Q6), di sampingnya pita
 * "Kondisi jaringan" untuk peran yang boleh membaca alarm. Lalu satu baris angka polos (tanpa kotak ikon)
 * dan grafik. Grafik hanya lewat API grafik 7a (seriesStyle/barStyle/totalLineStyle, ringkasan, tombol Tabel).
 * Setiap blok memanggil endpoint yang memang boleh dipanggil peran itu (kasir/sales/teknisi tidak pernah
 * memanggil alarm, NOC summary, pengaturan, atau mode perangkat).
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { canUseTickets, ticketPermissions } from "@omvi/core";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Page } from "../components/layout/app-shell";
import { Chart, type ChartTableData } from "../components/chart/chart";
import {
  barStyle,
  CHART_TOKENS,
  escapeHtml,
  fmtClock,
  fmtMonth,
  fmtNumber,
  fmtRupiah,
  fmtRupiahShort,
  STATUS_MARK,
  summarizeSeries,
  totalLineStyle,
} from "../components/chart/theme";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorBlock,
  ErrorState,
  FactList,
  LoadingState,
  PageHeader,
  Panel,
  Stat,
  StatRow,
  StatusGlyph,
  StatusTag,
  DataTable,
  type Column,
} from "../components/ui";
import { billingOverviewQuery, dashboardQuery, meQuery, nocSummaryQuery, ticketSummaryQuery } from "../lib/queries";
import { FAMILY_CLASSES, FAMILY_GLYPH, odpCapacityStatus } from "../lib/status";
import type { Dashboard, StaffRole } from "../lib/types";
import { cn, formatNumber } from "../lib/utils";
import { alarmCountQuery, alarmsQuery, canViewAlarms } from "./alarms/api";
import { attentionAccess, attentionItems, hasAnyAttention, networkBand, type AttentionItem } from "./dashboard-focus";
import { LowStockWidget } from "./inventory/low-stock-widget";
import { pendingValidationCountQuery } from "./work-orders/validation-badge";

// Tautan sebaris (kode, "Topologi") mencapai 44px di layar sentuh tanpa mengubah kepadatan desktop
const INLINE_LINK = "font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center";

// ---------------------------------------------------------------------------
// Perlu tindakan (titik fokus)
// ---------------------------------------------------------------------------

function AttentionLink({ item, className, children }: { item: AttentionItem; className: string; children: ReactNode }) {
  const t = item.target;
  if (t.to === "/tickets") return <Link to="/tickets" search={t.search} className={className}>{children}</Link>;
  if (t.to === "/penagihan") return <Link to="/penagihan" search={t.search} className={className}>{children}</Link>;
  return <Link to={t.to} className={className}>{children}</Link>;
}

/** Panel "Perlu tindakan": baris hanya untuk tujuan yang bisa dibuka peran ini, angka 0 disembunyikan. */
function NeedsAction({ roles, wide }: { roles: readonly StaffRole[]; wide: boolean }) {
  const access = attentionAccess(roles, canUseTickets(ticketPermissions(roles)));
  // Sama dengan lencana menu Alarm (cache dipakai bersama, tanpa permintaan tambahan)
  const alarms = useQuery({ ...alarmCountQuery, enabled: access.alarms });
  const tickets = useQuery(ticketSummaryQuery(access.tickets));
  const billing = useQuery({ ...billingOverviewQuery, enabled: access.billing });
  const validation = useQuery({ ...pendingValidationCountQuery, enabled: access.validation });
  if (!hasAnyAttention(access)) return null;

  const sources = [
    { on: access.alarms, q: alarms, name: "alarm" },
    { on: access.tickets, q: tickets, name: "tiket" },
    { on: access.billing, q: billing, name: "penagihan" },
    { on: access.validation, q: validation, name: "validasi work order" },
  ].filter((s) => s.on);
  const loading = sources.some((s) => s.q.isPending);
  const failed = sources.filter((s) => s.q.isError);
  const items = attentionItems(access, {
    criticalAlarms: alarms.data?.bySeverity.critical,
    slaBreached: tickets.data?.breached,
    isolationCandidates: billing.data?.counts.isolationCandidates,
    pendingValidation: validation.data?.count,
  });

  return (
    <Panel as="section" aria-labelledby="perlu-tindakan" className={cn("min-h-40", wide ? "lg:col-span-3" : "lg:col-span-2")}>
      <h2 id="perlu-tindakan" className="text-headline text-ink">
        Perlu tindakan
      </h2>
      {/* Tunggu semua sumber: baris yang datang satu per satu menyisip di atas baris lain dan menggeser halaman (CLS) */}
      {loading ? (
        <LoadingState label="Memuat yang perlu ditindak…" className="py-6" />
      ) : (
        <>
          {items.length > 0 ? (
            <ul className="mt-3 divide-y divide-outline">
              {items.map((item) => (
                <li key={item.key}>
                  <AttentionLink
                    item={item}
                    className="group flex min-h-12 items-center gap-3 rounded-chip px-2 py-2 text-base text-ink hover:bg-surface-sunken active:bg-outline"
                  >
                    <StatusGlyph shape={FAMILY_GLYPH[item.family]} className={cn("size-3", FAMILY_CLASSES[item.family].text)} />
                    <span className="min-w-0 flex-1 font-medium tabular-nums group-hover:underline">{item.label}</span>
                    {/* Chevron: penanda baris ini membuka halaman lain (pola daftar), bukan hiasan */}
                    <ChevronRight className="size-4 shrink-0 text-ink-soft" aria-hidden />
                  </AttentionLink>
                </li>
              ))}
            </ul>
          ) : (
            failed.length === 0 && !loading && <p className="mt-3 text-sm text-ink-muted">Tidak ada yang perlu ditindak sekarang.</p>
          )}
          {failed.length > 0 && (
            <ErrorState
              className="mt-3"
              title="Sebagian angka gagal dimuat"
              message={`Gagal memuat data ${failed.map((s) => s.name).join(", ")}.`}
              onRetry={() => failed.forEach((s) => void s.q.refetch())}
            />
          )}
        </>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Kondisi jaringan (Q6): hanya untuk peran yang boleh membaca alarm dan ringkasan NOC
// ---------------------------------------------------------------------------

function NetworkCondition() {
  const alarms = useQuery(alarmsQuery({ severity: "major,critical" }));
  const noc = useQuery(nocSummaryQuery);
  const failed = [alarms.isError && "alarm", noc.isError && "ringkasan NOC"].filter(Boolean) as string[];

  let body: ReactNode;
  if (alarms.isPending || noc.isPending) body = <LoadingState label="Memuat kondisi jaringan…" className="py-6" />;
  else if (failed.length > 0)
    body = (
      <ErrorState
        title="Kondisi jaringan gagal dimuat"
        message={`Gagal memuat data ${failed.join(" dan ")}.`}
        onRetry={() => {
          if (alarms.isError) void alarms.refetch();
          if (noc.isError) void noc.refetch();
        }}
      />
    );
  else {
    const summary = noc.data!;
    const onu = summary.onu.total > 0 ? { total: summary.onu.total, online: summary.onu.byState.working ?? 0 } : null;
    const band = networkBand(alarms.data!.items, onu);
    body = (
      <>
        {band.kind === "normal" ? (
          // #34C759 dengan teks ink 7,99:1 (satu-satunya pemakaian isian sukses: pita "Normal")
          <p className="flex items-center gap-2 rounded-control bg-success-fill px-4 py-3 text-base font-semibold text-ink">
            <StatusGlyph shape="dot" className="size-3" /> {band.text}
          </p>
        ) : (
          <Link
            to="/noc/alarms"
            className="flex min-h-12 items-center gap-2 rounded-control bg-danger-tint px-4 py-3 text-base font-semibold text-danger-strong hover:underline"
          >
            <StatusGlyph shape="square" className="size-3" />
            <span className="min-w-0 flex-1">{band.text}</span>
            <ChevronRight className="size-4 shrink-0" aria-hidden />
          </Link>
        )}
        <p className="mt-2 text-xs text-ink-muted">
          {summary.onu.lastSampleAt ? `Data ONU dari poller pukul ${fmtClock(Date.parse(summary.onu.lastSampleAt))}.` : "Belum ada data ONU dari poller."} Gangguan dihitung dari alarm akar mayor dan kritis.
        </p>
      </>
    );
  }

  return (
    <section aria-labelledby="kondisi-jaringan" className="min-h-40 rounded-control border border-outline bg-surface p-4">
      <h2 id="kondisi-jaringan" className="mb-3 text-headline text-ink">
        Kondisi jaringan
      </h2>
      {body}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Grafik (hanya mengoper data ke API grafik)
// ---------------------------------------------------------------------------

const monthLabels = (d: Dashboard) => d.months.map(fmtMonth);
const AXIS_CATEGORY = { axisTick: { show: false } } as const;
const ROUND_TOP = { borderRadius: [4, 4, 0, 0] };

/** Sumbu rupiah; tanpa data sama sekali dipakai rentang tetap supaya label tidak berupa pecahan ("Rp 0,2"). */
function rupiahAxis(...series: number[][]) {
  const empty = series.every((s) => s.every((v) => v === 0));
  return { type: "value" as const, ...(empty ? { min: 0, max: 100_000 } : {}), axisLabel: { formatter: (v: number) => fmtRupiahShort(v) } };
}

function monthTable(d: Dashboard, columns: string[], cells: (i: number) => (string | number)[]): ChartTableData {
  return { columns: ["Bulan", ...columns], rows: d.months.map((m, i) => [fmtMonth(m), ...cells(i)]) };
}

function growthChart(d: Dashboard) {
  const b = d.business!;
  const bar = (slot: 0 | 1, name: string, data: number[]) => ({ name, type: "bar", barMaxWidth: 18, ...barStyle(slot), itemStyle: { ...barStyle(slot).itemStyle, ...ROUND_TOP }, data });
  return {
    option: {
      legend: { data: ["PSB baru", "Berhenti"] },
      xAxis: { type: "category", data: monthLabels(d), ...AXIS_CATEGORY },
      yAxis: { type: "value", minInterval: 1 },
      series: [bar(0, "PSB baru", b.psbPerMonth), bar(1, "Berhenti", b.churnPerMonth)],
    },
    summary: `${summarizeSeries("PSB baru per bulan", b.psbPerMonth)} ${summarizeSeries("Berhenti per bulan", b.churnPerMonth)}`,
    table: monthTable(d, ["PSB baru", "Berhenti"], (i) => [fmtNumber(b.psbPerMonth[i] ?? 0), fmtNumber(b.churnPerMonth[i] ?? 0)]),
  };
}

/** Pendapatan per bulan: satu seri S1 (total); rincian metode di tooltip dan tabel (S3 hanya untuk grafik redaman NOC). */
function revenueChart(d: Dashboard) {
  const r = d.revenue!;
  const m = r.revenueByMethod;
  const labels = monthLabels(d);
  return {
    option: {
      legend: false,
      tooltip: {
        formatter: (params: Array<{ dataIndex: number }>) => {
          const i = params[0]!.dataIndex;
          return [
            escapeHtml(labels[i] ?? ""),
            `Tunai: ${fmtRupiah(m.cash[i] ?? 0)}`,
            `Transfer: ${fmtRupiah(m.transfer[i] ?? 0)}`,
            `Gateway: ${fmtRupiah(m.gateway[i] ?? 0)}`,
            `<b>Total: ${fmtRupiah(r.revenuePerMonth[i] ?? 0)}</b>`,
          ].join("<br/>");
        },
      },
      xAxis: { type: "category", data: labels, ...AXIS_CATEGORY },
      yAxis: rupiahAxis(r.revenuePerMonth),
      series: [{ name: "Pendapatan", type: "bar", barMaxWidth: 28, ...barStyle(0), itemStyle: { ...barStyle(0).itemStyle, ...ROUND_TOP }, data: r.revenuePerMonth }],
    },
    summary: summarizeSeries("Pendapatan per bulan", r.revenuePerMonth, { format: fmtRupiah }),
    table: monthTable(d, ["Tunai", "Transfer", "Gateway", "Total"], (i) => [fmtRupiah(m.cash[i] ?? 0), fmtRupiah(m.transfer[i] ?? 0), fmtRupiah(m.gateway[i] ?? 0), fmtRupiah(r.revenuePerMonth[i] ?? 0)]),
  };
}

function mrrChart(d: Dashboard) {
  const pk = [...d.revenue!.mrr.byPackage].reverse();
  return {
    option: {
      legend: false,
      grid: { top: 8, right: 24 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (p: Array<{ dataIndex: number }>) => {
          const item = pk[p[0]!.dataIndex]!;
          return `${escapeHtml(item.name)}<br/>${fmtNumber(item.subscriptions)} pelanggan × ${fmtRupiah(item.price)}<br/><b>${fmtRupiah(item.amount)}</b>`;
        },
      },
      xAxis: { type: "value", axisLabel: { formatter: (v: number) => fmtRupiahShort(v) } },
      yAxis: { type: "category", data: pk.map((p) => p.name), ...AXIS_CATEGORY },
      series: [{ name: "MRR", type: "bar", barMaxWidth: 16, ...barStyle(0), itemStyle: { ...barStyle(0).itemStyle, borderRadius: [0, 4, 4, 0] }, data: pk.map((p) => p.amount) }],
    },
    summary: `MRR per paket: ${d.revenue!.mrr.byPackage.map((p) => `${p.name} ${fmtRupiah(p.amount)}`).join(", ")}.`,
    table: {
      columns: ["Paket", "Pelanggan", "Harga", "MRR"],
      rows: d.revenue!.mrr.byPackage.map((p) => [p.name, fmtNumber(p.subscriptions), fmtRupiah(p.price), fmtRupiah(p.amount)]),
    },
  };
}

/** Umur tunggakan: S1 (bukan jingga lagi; tunggakan bukan seri status). */
function overdueChart(d: Dashboard) {
  const b = d.revenue!.overdue.buckets;
  return {
    option: {
      legend: false,
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (p: Array<{ dataIndex: number }>) => {
          const x = b[p[0]!.dataIndex]!;
          return `${escapeHtml(x.label)}<br/>${fmtNumber(x.count)} layanan · ${fmtRupiah(x.amount)}`;
        },
      },
      xAxis: { type: "category", data: b.map((x) => x.label), ...AXIS_CATEGORY },
      yAxis: { type: "value", minInterval: 1 },
      series: [{ name: "Layanan menunggak", type: "bar", barMaxWidth: 32, ...barStyle(0), itemStyle: { ...barStyle(0).itemStyle, ...ROUND_TOP }, data: b.map((x) => x.count) }],
    },
    summary: `Tunggakan menurut umur: ${b.map((x) => `${x.label} ${fmtNumber(x.count)} layanan`).join(", ")}.`,
    table: { columns: ["Umur", "Layanan", "Nominal"], rows: b.map((x) => [x.label, fmtNumber(x.count), fmtRupiah(x.amount)]) },
  };
}

const PON_WARN = 70;
const PON_CRIT = 90;

/** Utilisasi PON: tanda status (peringatan dengan tepi tinta karena isian kuning saja 2,15:1) dan label nilai di ujung batang. */
function ponChart(d: Dashboard) {
  const pon = [...d.network!.pon].reverse();
  const style = (p: number) =>
    p >= PON_CRIT
      ? { color: STATUS_MARK.danger }
      : p >= PON_WARN
        ? { color: STATUS_MARK.warning, borderColor: CHART_TOKENS.text, borderWidth: 1.5 }
        : { color: STATUS_MARK.success };
  const level = (p: number) => (p >= PON_CRIT ? "kritis" : p >= PON_WARN ? "peringatan" : "normal");
  return {
    option: {
      legend: false,
      grid: { top: 8, right: 56 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (p: Array<{ dataIndex: number }>) => {
          const x = pon[p[0]!.dataIndex]!;
          return `${escapeHtml(x.name)}${x.portCode ? ` (${escapeHtml(x.portCode)})` : ""}<br/>${fmtNumber(x.used)} / ${fmtNumber(x.capacity)} pelanggan (${fmtNumber(x.percent)}%, ${level(x.percent)})`;
        },
      },
      xAxis: { type: "value", min: 0, max: 100, axisLabel: { formatter: (v: number) => `${v}%` } },
      yAxis: { type: "category", data: pon.map((p) => p.name), ...AXIS_CATEGORY },
      series: [
        {
          name: "Utilisasi",
          type: "bar",
          barMaxWidth: 14,
          label: { show: true, position: "right", color: CHART_TOKENS.text, fontSize: 12, formatter: (p: { value: number }) => `${fmtNumber(p.value)}%` },
          data: pon.map((p) => ({ value: p.percent, itemStyle: { ...style(p.percent), borderRadius: [0, 4, 4, 0] } })),
        },
      ],
    },
    summary: `Utilisasi PON: ${d.network!.pon.map((p) => `${p.name} ${fmtNumber(p.percent)}% (${level(p.percent)})`).join(", ")}.`,
    table: {
      columns: ["PON", "Terpakai", "Kapasitas", "Utilisasi"],
      rows: d.network!.pon.map((p) => [p.portCode ? `${p.name} (${p.portCode})` : p.name, fmtNumber(p.used), fmtNumber(p.capacity), `${fmtNumber(p.percent)}% (${level(p.percent)})`]),
    },
  };
}

/** Kas masuk S1, kas keluar S2, laba kas garis tinta dengan label di ujung (angka turunan, bukan kategori). */
function profitChart(d: Dashboard) {
  const c = d.cash!;
  const bar = (slot: 0 | 1, name: string, data: number[]) => ({ name, type: "bar", barMaxWidth: 16, ...barStyle(slot), itemStyle: { ...barStyle(slot).itemStyle, ...ROUND_TOP }, data });
  const total = totalLineStyle();
  return {
    option: {
      legend: { data: ["Kas masuk", "Kas keluar", "Laba kas"] },
      grid: { right: 64 },
      tooltip: { valueFormatter: (v: number) => fmtRupiah(v) },
      xAxis: { type: "category", data: monthLabels(d), ...AXIS_CATEGORY },
      yAxis: rupiahAxis(c.incomePerMonth, c.expensePerMonth, c.profitPerMonth),
      series: [
        bar(0, "Kas masuk", c.incomePerMonth),
        bar(1, "Kas keluar", c.expensePerMonth),
        { name: "Laba kas", type: "line", ...total, endLabel: { ...total.endLabel, formatter: (p: { value: number }) => fmtRupiahShort(p.value) }, data: c.profitPerMonth },
      ],
    },
    summary: `${summarizeSeries("Kas masuk", c.incomePerMonth, { format: fmtRupiah })} ${summarizeSeries("Kas keluar", c.expensePerMonth, { format: fmtRupiah })} ${summarizeSeries("Laba kas", c.profitPerMonth, { format: fmtRupiah })}`,
    table: monthTable(d, ["Kas masuk", "Kas keluar", "Laba kas"], (i) => [fmtRupiah(c.incomePerMonth[i] ?? 0), fmtRupiah(c.expensePerMonth[i] ?? 0), fmtRupiah(c.profitPerMonth[i] ?? 0)]),
  };
}

function ChartCard({ title, hint, children, className }: { title: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader>
        <div>
          <CardTitle>{title}</CardTitle>
          {hint && <p className="mt-1 text-xs text-ink-muted">{hint}</p>}
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Angka utama: satu baris polos, isinya sudah berbeda per peran (server mengirim null)
// ---------------------------------------------------------------------------

function Kpis({ d }: { d: Dashboard }) {
  const b = d.business;
  const r = d.revenue;
  const c = d.cash;
  const n = d.network;
  // API selalu mengirim minimal satu bulan; tanpa bulan (respons kosong) label tetap tampil tanpa nama bulan
  const lastMonth = d.months.at(-1);
  return (
    <section aria-labelledby="angka-utama" className="border-y border-outline py-5">
      <h2 id="angka-utama" className="sr-only">
        Angka utama
      </h2>
      <StatRow>
        {b && <Stat label="Pelanggan aktif" value={formatNumber(b.subscriptions.active)} hint={`+ ${formatNumber(b.subscriptions.fasum)} fasum · ${formatNumber(b.subscriptions.pendingInstall)} menunggu pasang`} />}
        {b && <Stat label="Isolir" value={formatNumber(b.subscriptions.isolated)} hint={`${formatNumber(b.subscriptions.terminated)} berhenti (total)`} />}
        {r && <Stat label="MRR" value={fmtRupiah(r.mrr.total)} hint={`${formatNumber(r.mrr.subscriptions)} layanan aktif berbayar`} />}
        {r && <Stat label={lastMonth ? `Pendapatan ${fmtMonth(lastMonth)}` : "Pendapatan bulan ini"} value={fmtRupiah(r.lastMonthRevenue)} hint="Pembayaran yang tidak dibatalkan" />}
        {r && <Stat label="Tunggakan" value={fmtRupiah(r.overdue.amount)} hint={`${formatNumber(r.overdue.count)} layanan lewat jatuh tempo (1 siklus)`} />}
        {c && <Stat label="Saldo kas" value={fmtRupiah(c.totalBalance)} hint={`${c.accounts.length} akun aktif`} />}
        {n && <Stat label="ONU bermasalah" value={formatNumber(n.problemOnus)} hint="Redaman di luar ambang" />}
        {n && <Stat label="Port ODP terpakai" value={`${formatNumber(n.odp.usedPorts)} / ${formatNumber(n.odp.totalPorts)}`} hint={`${n.odp.fillPercent}% dari ${formatNumber(n.odp.total)} ODP`} />}
        {b && <Stat label="Stok menipis" value={formatNumber(b.lowStockCount)} hint="Barang habis atau di bawah minimum" />}
      </StatRow>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Kinerja teknisi
// ---------------------------------------------------------------------------

type TechRow = NonNullable<Dashboard["technicians"]>["items"][number];

function Technicians({ d }: { d: Dashboard }) {
  const months = d.months.slice(-6);
  const columns: Column<TechRow>[] = [
    { key: "name", header: "Teknisi", cell: (t) => <span className="font-medium">{t.name}</span> },
    ...months.map((m, i) => ({
      key: m,
      header: fmtMonth(m),
      numeric: true,
      cell: (t: TechRow) => {
        const n = t.perMonth.slice(-6)[i] ?? 0;
        return n ? fmtNumber(n) : "–";
      },
    })),
    { key: "total", header: "Total", numeric: true, cell: (t) => <span className="font-semibold">{fmtNumber(t.total)}</span> },
    { key: "avg", header: "Rata-rata ke laporan", numeric: true, cell: (t) => (t.avgHoursToSubmit === null ? "–" : `${fmtNumber(t.avgHoursToSubmit)} jam`) },
  ];
  return (
    <ChartCard title="Kinerja teknisi" hint="Work order tervalidasi atau ditutup per bulan, dan rata-rata waktu dari penugasan sampai laporan masuk" className="lg:col-span-2">
      {/* Tanpa kolom mobile "title": tabel tetap tabel di HP, di dalam wilayah gulir yang bisa difokus (WCAG 2.1.1) */}
      <DataTable
        label="Tabel kinerja teknisi"
        columns={columns}
        rows={d.technicians!.items}
        rowKey={(t) => t.staffId}
        density="compact"
        empty={<p className="text-sm text-ink-muted">Belum ada work order tervalidasi pada rentang ini.</p>}
      />
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------

function Charts({ d }: { d: Dashboard }) {
  const growth = d.business ? growthChart(d) : null;
  const revenue = d.revenue ? revenueChart(d) : null;
  const overdue = d.revenue ? overdueChart(d) : null;
  const profit = d.cash ? profitChart(d) : null;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {growth && (
        <ChartCard title="PSB baru dan berhenti" hint="Per bulan, tanpa fasum">
          <Chart option={growth.option} summary={growth.summary} table={growth.table} ariaLabel="Grafik batang PSB baru dan pelanggan berhenti per bulan" />
        </ChartCard>
      )}
      {revenue && (
        <ChartCard title="Pendapatan per bulan" hint="Pembayaran yang tidak dibatalkan; rincian metode di tooltip dan tabel">
          <Chart option={revenue.option} summary={revenue.summary} table={revenue.table} ariaLabel="Grafik batang pendapatan per bulan" />
        </ChartCard>
      )}
      {d.revenue && (
        <ChartCard title="MRR per paket" hint="Layanan aktif non-fasum × harga paket">
          {d.revenue.mrr.byPackage.length === 0 ? (
            <p className="text-sm text-ink-muted">Belum ada layanan aktif berbayar.</p>
          ) : (
            (() => {
              const mrr = mrrChart(d);
              return <Chart option={mrr.option} summary={mrr.summary} table={mrr.table} height={Math.max(160, d.revenue.mrr.byPackage.length * 44)} ariaLabel="Grafik batang MRR per paket" />;
            })()
          )}
        </ChartCard>
      )}
      {overdue && (
        <ChartCard title="Tunggakan menurut umur" hint="Layanan aktif atau isolir non-fasum yang lewat jatuh tempo">
          <Chart option={overdue.option} summary={overdue.summary} table={overdue.table} height={220} ariaLabel="Grafik jumlah layanan menunggak menurut umur tunggakan" />
        </ChartCard>
      )}
      {d.network && (
        <ChartCard title="Utilisasi PON" hint={`Pelanggan terpakai dari kapasitas 128 per PON. Peringatan mulai ${PON_WARN}%, kritis mulai ${PON_CRIT}%; nilai tertulis di ujung batang`}>
          {d.network.pon.length === 0 ? (
            <EmptyState title="Belum ada area">
              Mulai dari menu{" "}
              <Link to="/topology" className={INLINE_LINK}>
                Topologi FTTH
              </Link>
              .
            </EmptyState>
          ) : (
            (() => {
              const pon = ponChart(d);
              return <Chart option={pon.option} summary={pon.summary} table={pon.table} height={Math.max(160, d.network.pon.length * 36)} ariaLabel="Grafik batang utilisasi PON per area" />;
            })()
          )}
        </ChartCard>
      )}
      {d.network && (
        <ChartCard title="Pengisian ODP" hint={`${fmtNumber(d.network.odp.usedPorts)} dari ${fmtNumber(d.network.odp.totalPorts)} port terpakai`}>
          <StatRow className="gap-x-8">
            {d.network.odp.buckets.map((b) => (
              <Stat key={b.key} label={b.label} value={formatNumber(b.count)} />
            ))}
          </StatRow>
          {d.network.odp.nearlyFull.length > 0 && (
            <div className="mt-5">
              <h3 className="mb-1 text-sm font-semibold text-ink">Hampir penuh (≥ 75%)</h3>
              <ul className="divide-y divide-outline text-sm">
                {d.network.odp.nearlyFull.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="font-mono text-ink">{o.code}</span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums text-ink-muted">
                        {o.used}/{o.ports} port
                      </span>
                      <StatusTag meta={odpCapacityStatus(o.ports - o.used)} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </ChartCard>
      )}
      {profit && (
        <ChartCard title="Laba kas per bulan" hint="Kas masuk dikurangi kas keluar, tanpa transfer antar akun, kasbon, dan modal">
          <Chart option={profit.option} summary={profit.summary} table={profit.table} ariaLabel="Grafik kas masuk, kas keluar, dan laba kas per bulan" />
        </ChartCard>
      )}
      {d.cash && (
        <ChartCard title="Saldo per akun kas">
          {d.cash.accounts.length === 0 ? (
            <p className="text-sm text-ink-muted">Belum ada akun kas aktif.</p>
          ) : (
            <FactList facts={d.cash.accounts.map((a) => ({ label: a.name, value: <span className="font-medium tabular-nums">{fmtRupiah(a.balance)}</span> }))} />
          )}
        </ChartCard>
      )}
      {d.technicians && <Technicians d={d} />}
      {d.business && <LowStockWidget />}
    </div>
  );
}

export function DashboardPage() {
  const me = useQuery(meQuery);
  const q = useQuery(dashboardQuery(12));
  const roles = me.data?.roles ?? [];
  const d = q.data;
  const anyAccess = d ? Object.values(d.access).some(Boolean) : true;
  const showNetwork = canViewAlarms(roles);
  const showAttention = hasAnyAttention(attentionAccess(roles, canUseTickets(ticketPermissions(roles))));

  return (
    <Page>
      <PageHeader title="Dashboard" description="Ringkasan bisnis dan jaringan OMVI NET. Pembagian bulan mengikuti zona waktu Asia/Jakarta." />
      {me.data && (showAttention || showNetwork) && (
        <div className="mb-8 grid gap-6 lg:grid-cols-3">
          {showAttention && <NeedsAction roles={roles} wide={!showNetwork} />}
          {showNetwork && <NetworkCondition />}
        </div>
      )}
      {q.isPending ? (
        <LoadingState label="Memuat ringkasan…" rows={4} />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : !anyAccess ? (
        <EmptyState title="Tidak ada ringkasan untuk peran Anda">Pekerjaan Anda ada di menu Work Order dan Pelanggan.</EmptyState>
      ) : (
        <div className="space-y-8">
          <Kpis d={d!} />
          <Charts d={d!} />
        </div>
      )}
    </Page>
  );
}
