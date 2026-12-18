/**
 * Laporan lanjutan: pendapatan, piutang, pelanggan, operasional, keuangan dan inventaris dengan filter periode
 * (bulan penuh, Asia/Jakarta), area dan paket, serta ekspor CSV/XLSX. Hanya baca; bagian yang tidak boleh dilihat
 * peran peminta tidak dikirim oleh API sehingga tidak tampil di sini.
 *
 * Tata letak tipe Report (rencana 6): titik fokus adalah tabel laporan. Bilah filter kaca lengket di bawah bilah
 * atas, angka ringkas sebaris (bukan kartu), total di <tfoot>, tautan XLSX dan CSV tetap <a href> (spec 12), dan
 * kontrol disembunyikan saat dicetak supaya cetakan berisi judul, periode, dan tabel saja.
 */
import { REPORT_MAX_MONTHS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { FileSpreadsheet } from "lucide-react";
import { Page } from "../../components/layout/app-shell";
import { buttonClass, EmptyState, ErrorBlock, Field, FilterBar, Input, LoadingState, PageHeader, Select, Stat, StatRow, TabPanel, Tabs } from "../../components/ui";
import { formatReportCell } from "./format";
import { reportFilterCount, reportParams, reportPeriodSentence } from "./model";
import { reportCatalogQuery, reportExportUrl, reportQuery, type ReportCatalog, type ReportCatalogEntry } from "./queries";
import { ReportTableSection } from "./report-table";
import type { ReportsSearch } from "./search";

const TITLE = "Laporan";
const DESCRIPTION = "Laporan lanjutan dan ekspor. Periode memakai bulan penuh Asia/Jakarta.";
const ID_BASE = "laporan";

export function ReportsPage() {
  const search = useSearch({ from: "/app/laporan" }) as ReportsSearch;
  const navigate = useNavigate();
  const catalog = useQuery(reportCatalogQuery);

  if (catalog.isPending || catalog.isError) {
    return (
      <Page>
        <PageHeader title={TITLE} description={DESCRIPTION} />
        {catalog.isPending ? <LoadingState label="Memuat daftar laporan…" rows={4} /> : <ErrorBlock error={catalog.error} onRetry={() => void catalog.refetch()} />}
      </Page>
    );
  }

  const reports = catalog.data.reports;
  if (!reports.length) {
    return (
      <Page>
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <EmptyState title="Tidak ada laporan untuk akun Anda">Laporan hanya tersedia untuk admin, kasir dan NOC sesuai bagian yang boleh dilihat.</EmptyState>
      </Page>
    );
  }
  const current = reports.find((r) => r.id === search.report) ?? reports[0]!;
  const effective: ReportsSearch = { ...search, report: current.id };
  const set = (patch: Partial<ReportsSearch>) => void navigate({ to: "/laporan", search: { ...search, ...patch }, replace: true });
  const xlsx = reportExportUrl(reportParams(current, effective), "xlsx");

  return (
    <Page>
      <PageHeader
        title={TITLE}
        description={DESCRIPTION}
        actions={
          <a href={xlsx} download className={buttonClass("outline", "md", "print:hidden")}>
            <FileSpreadsheet className="size-4" aria-hidden /> Unduh semua tabel (XLSX)
          </a>
        }
      />
      <Tabs
        className="mb-4 print:hidden"
        label="Jenis laporan"
        idBase={ID_BASE}
        items={reports.map((r) => ({ key: r.id, label: r.title }))}
        value={current.id}
        onChange={(id) => set({ report: id })}
      />
      <TabPanel idBase={ID_BASE} tabKey={current.id}>
        <ReportView key={current.id} entry={current} search={effective} onChange={set} catalog={catalog.data} />
      </TabPanel>
    </Page>
  );
}

function ReportView({
  entry,
  search,
  onChange,
  catalog,
}: {
  entry: ReportCatalogEntry;
  search: ReportsSearch;
  onChange: (patch: Partial<ReportsSearch>) => void;
  catalog: ReportCatalog;
}) {
  const { today, defaultPeriod, options } = catalog;
  const params = reportParams(entry, search);
  const q = useQuery(reportQuery(params));
  const active = reportFilterCount(entry, search);
  const clear = () => onChange({ from: undefined, to: undefined, asOf: undefined, area: undefined, package: undefined });

  const filters = (
    <>
      {entry.usesPeriod && (
        <>
          <Field label="Dari bulan" className="w-full sm:w-40">
            {(id) => <Input id={id} type="month" value={search.from ?? defaultPeriod.fromMonth} max={search.to ?? defaultPeriod.toMonth} onChange={(e) => onChange({ from: e.target.value || undefined })} />}
          </Field>
          <Field label="Sampai bulan" className="w-full sm:w-40">
            {(id) => <Input id={id} type="month" value={search.to ?? defaultPeriod.toMonth} min={search.from ?? defaultPeriod.fromMonth} onChange={(e) => onChange({ to: e.target.value || undefined })} />}
          </Field>
        </>
      )}
      <Field label="Per tanggal" className="w-full sm:w-44">
        {(id) => <Input id={id} type="date" value={search.asOf ?? ""} max={today} onChange={(e) => onChange({ asOf: e.target.value || undefined })} />}
      </Field>
      {entry.filters.includes("area") && (
        <Field label="Area" className="w-full sm:w-48">
          {(id) => (
            <Select id={id} value={search.area ?? ""} onChange={(e) => onChange({ area: e.target.value || undefined })}>
              <option value="">Semua area</option>
              {options.areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {entry.filters.includes("package") && (
        <Field label="Paket" className="w-full sm:w-48">
          {(id) => (
            <Select id={id} value={search.package ?? ""} onChange={(e) => onChange({ package: e.target.value || undefined })}>
              <option value="">Semua paket</option>
              {options.packages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </>
  );

  return (
    <div className="space-y-6">
      <FilterBar sticky className="mb-0 print:hidden" filters={filters} activeCount={active} onClear={clear} />
      <div className="space-y-1 text-sm">
        <p className="text-ink">{entry.description}</p>
        {/* Baris periode selalu menempati satu baris supaya tabel tidak bergeser saat data tiba */}
        <p className="min-h-5 text-ink-muted">
          {q.data ? reportPeriodSentence(q.data.period, q.data.asOf) : null}{" "}
          {/* Jangan menulis frasa "Per tanggal" di sini: spec 12 mencari teks label itu dan harus tepat satu */}
          <span className="print:hidden">
            {entry.usesPeriod ? `Rentang paling panjang ${REPORT_MAX_MONTHS} bulan. ` : ""}Tanggal acuan kosong berarti hari ini.
          </span>
        </p>
      </div>

      {q.isPending ? (
        <LoadingState label={`Memuat laporan ${entry.title.toLowerCase()}…`} rows={6} />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {q.data.kpis.length > 0 && (
            <StatRow className="border-y border-outline py-4">
              {q.data.kpis.map((k) => (
                <Stat key={k.key} label={k.label} value={formatReportCell(k.value, k)} />
              ))}
            </StatRow>
          )}
          <div className="space-y-10">
            {q.data.tables.map((t) => (
              <ReportTableSection key={`${t.key}:${JSON.stringify(params)}`} table={t} params={params} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
