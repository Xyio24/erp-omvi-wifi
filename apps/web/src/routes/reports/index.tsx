/**
 * Laporan lanjutan: pendapatan, piutang, pelanggan, operasional, keuangan dan inventaris dengan filter periode
 * (bulan penuh, Asia/Jakarta), area dan paket, serta ekspor CSV/XLSX. Hanya baca; bagian yang tidak boleh dilihat
 * peran peminta tidak dikirim oleh API sehingga tidak tampil di sini.
 */
import { REPORT_MAX_MONTHS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { FileSpreadsheet, FileX } from "lucide-react";
import { Page } from "../../components/layout/app-shell";
import { Card, CardContent, EmptyState, ErrorBlock, Field, Input, LoadingBlock, PageHeader, Select, Tabs, buttonClass } from "../../components/ui";
import { cn } from "../../lib/utils";
import { formatReportCell, ReportTableCard } from "./report-table";
import { reportCatalogQuery, reportExportUrl, reportQuery, type ReportCatalogEntry, type ReportParams } from "./queries";
import type { ReportsSearch } from "./search";

export function ReportsPage() {
  const search = useSearch({ from: "/app/laporan" }) as ReportsSearch;
  const navigate = useNavigate();
  const catalog = useQuery(reportCatalogQuery);

  if (catalog.isPending) return <Page><LoadingBlock /></Page>;
  if (catalog.isError) return <Page><ErrorBlock error={catalog.error} onRetry={() => void catalog.refetch()} /></Page>;

  const reports = catalog.data.reports;
  if (!reports.length) {
    return (
      <Page>
        <PageHeader title="Laporan" />
        <EmptyState icon={<FileX className="size-6" />} title="Tidak ada laporan untuk akun Anda">
          Laporan hanya tersedia untuk admin, kasir dan NOC sesuai bagian yang boleh dilihat.
        </EmptyState>
      </Page>
    );
  }
  const current = reports.find((r) => r.id === search.report) ?? reports[0]!;
  const set = (patch: Partial<ReportsSearch>) => void navigate({ to: "/laporan", search: { ...search, ...patch }, replace: true });
  return (
    <Page>
      <PageHeader title="Laporan" description="Laporan lanjutan dan ekspor. Periode memakai bulan penuh Asia/Jakarta." />
      <Tabs
        className="mb-4"
        items={reports.map((r) => ({ key: r.id, label: r.title }))}
        value={current.id}
        onChange={(id) => set({ report: id })}
      />
      <ReportView key={current.id} entry={current} search={{ ...search, report: current.id }} onChange={set} today={catalog.data.today} defaultPeriod={catalog.data.defaultPeriod} options={catalog.data.options} />
    </Page>
  );
}

function ReportView({
  entry,
  search,
  onChange,
  today,
  defaultPeriod,
  options,
}: {
  entry: ReportCatalogEntry;
  search: ReportsSearch;
  onChange: (patch: Partial<ReportsSearch>) => void;
  today: string;
  defaultPeriod: { fromMonth: string; toMonth: string };
  options: { areas: { id: string; name: string }[]; packages: { id: string; name: string }[] };
}) {
  const params: ReportParams = {
    id: entry.id,
    from: entry.usesPeriod ? search.from : undefined,
    to: entry.usesPeriod ? search.to : undefined,
    asOf: search.asOf,
    areaId: entry.filters.includes("area") ? search.area : undefined,
    packageId: entry.filters.includes("package") ? search.package : undefined,
  };
  const q = useQuery(reportQuery(params));
  const xlsx = reportExportUrl(params, "xlsx");

  return (
    <div className="space-y-4">
      <Card>
        <CardContent>
          <p className="mb-3 text-sm text-slate-600">{entry.description}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {entry.usesPeriod ? (
              <>
                <Field label="Dari bulan" hint={`Maksimal ${REPORT_MAX_MONTHS} bulan`}>
                  {(id) => <Input id={id} type="month" value={search.from ?? defaultPeriod.fromMonth} max={search.to ?? defaultPeriod.toMonth} onChange={(e) => onChange({ from: e.target.value || undefined })} />}
                </Field>
                <Field label="Sampai bulan">
                  {(id) => <Input id={id} type="month" value={search.to ?? defaultPeriod.toMonth} min={search.from ?? defaultPeriod.fromMonth} onChange={(e) => onChange({ to: e.target.value || undefined })} />}
                </Field>
              </>
            ) : null}
            <Field label="Per tanggal" hint="Kosong = hari ini">
              {(id) => <Input id={id} type="date" value={search.asOf ?? ""} max={today} onChange={(e) => onChange({ asOf: e.target.value || undefined })} />}
            </Field>
            {entry.filters.includes("area") && (
              <Field label="Area">
                {(id) => (
                  <Select id={id} value={search.area ?? ""} onChange={(e) => onChange({ area: e.target.value || undefined })}>
                    <option value="">Semua area</option>
                    {options.areas.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            {entry.filters.includes("package") && (
              <Field label="Paket">
                {(id) => (
                  <Select id={id} value={search.package ?? ""} onChange={(e) => onChange({ package: e.target.value || undefined })}>
                    <option value="">Semua paket</option>
                    {options.packages.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <a href={xlsx} download className={cn(buttonClass("outline", "sm"))}>
              <FileSpreadsheet className="size-4" aria-hidden /> Unduh semua tabel (XLSX)
            </a>
            {q.data && <span className="text-xs text-slate-500">{q.data.period ? `Periode ${q.data.period.from} s/d ${q.data.period.to} · ` : ""}per {q.data.asOf}</span>}
          </div>
        </CardContent>
      </Card>

      {q.isPending && <LoadingBlock />}
      {q.isError && <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <>
          {q.data.kpis.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {q.data.kpis.map((k) => (
                <Card key={k.key}>
                  <CardContent>
                    <p className="text-xs font-medium text-slate-500">{k.label}</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{formatReportCell(k.value, { key: k.key, label: k.label, type: k.type })}</p>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
          {q.data.tables.map((t) => (
            <ReportTableCard key={`${t.key}:${JSON.stringify(params)}`} table={t} params={params} />
          ))}
        </>
      )}
    </div>
  );
}
