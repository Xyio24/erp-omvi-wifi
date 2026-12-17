/** Rekonsiliasi harian: charge vs pembayaran vs buku kas. Dijalankan worker tiap tengah malam; bisa dijalankan manual. */
import { formatDateId, formatRupiah, RECONCILIATION_ISSUE_LABELS, todayLocal, type ReconciliationIssue } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Play, Scale } from "lucide-react";
import { useState } from "react";
import { Button, DataTable, EmptyState, ErrorBlock, Field, Input, LoadingState, Stat, StatRow, StatusGlyph, StatusTag, type Column } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { StatusMeta } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import { GATEWAY_KEYS, reconciliationQuery, reconciliationsQuery } from "./queries";
import type { ReconciliationFinding, ReconciliationRun } from "./types";

/** Status rekonsiliasi. Berjalan = netral + jam (bukan kuning: belum tentu ada masalah). */
const RUN_STATUS: Record<ReconciliationRun["status"], StatusMeta> = {
  running: { label: "Berjalan", family: "neutral", glyph: "clock" },
  success: { label: "Selesai", family: "success" },
  failed: { label: "Gagal", family: "danger" },
};

const issueMeta = (issue: string): StatusMeta => ({ label: RECONCILIATION_ISSUE_LABELS[issue as ReconciliationIssue] ?? issue, family: "warning" });

const FINDING_COLUMNS: Column<ReconciliationFinding>[] = [
  { key: "temuan", header: "Temuan", mobile: "title", cell: (f) => <StatusTag meta={issueMeta(f.issue)} /> },
  { key: "referensi", header: "Referensi", cell: (f) => <span className="font-mono text-xs">{f.externalId ?? "–"}</span> },
  { key: "pembayaran", header: "Pembayaran", cell: (f) => <span className="font-mono text-xs">{f.paymentCode ?? "–"}</span> },
  { key: "detail", header: "Detail", cell: (f) => <span className="text-xs">{f.detail}</span> },
];

function RunDetail({ id }: { id: string }) {
  const q = useQuery(reconciliationQuery(id));
  if (q.isPending) return <LoadingState label="Memuat hasil rekonsiliasi…" rows={3} />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const run = q.data;
  const findings = run.findings ?? [];
  return (
    <section aria-label={`Hasil rekonsiliasi ${formatDateId(run.businessDate)}`} className="space-y-4">
      <h2 className="text-base font-semibold text-ink">Hasil {formatDateId(run.businessDate)}</h2>
      <StatRow>
        <Stat label="Tagihan diperiksa" value={run.summary.charges ?? 0} />
        <Stat label="Lunas" value={run.summary.paid ?? 0} hint={formatRupiah(run.summary.paidAmount ?? 0)} />
        <Stat label="Temuan" value={run.summary.findings ?? 0} />
      </StatRow>
      {run.error && (
        <p className="flex gap-2 rounded-control bg-danger-tint px-3 py-2 text-sm text-ink">
          <StatusGlyph shape="square" className="mt-1 text-danger" />
          <span>{run.error}</span>
        </p>
      )}
      {findings.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-ink">
          <StatusGlyph shape="dot" className="text-success" /> Semua cocok: tagihan, pembayaran, dan kas sesuai.
        </p>
      ) : (
        <DataTable label="Temuan rekonsiliasi" columns={FINDING_COLUMNS} rows={findings} rowKey={(f) => `${f.issue}-${f.chargeId ?? f.paymentId}-${findings.indexOf(f)}`} />
      )}
    </section>
  );
}

export function ReconciliationPanel() {
  const list = useQuery(reconciliationsQuery);
  const [selected, setSelected] = useState<string | null>(null);
  const [date, setDate] = useState(todayLocal());
  const run = useApiMutation({
    fn: () => api<{ id: string } | null>("/payment-gateway/reconciliations/run", { method: "POST", body: { businessDate: date } }),
    invalidate: GATEWAY_KEYS,
    success: "Rekonsiliasi selesai",
    onSuccess: (r) => r && setSelected(r.id),
  });

  const columns: Column<ReconciliationRun>[] = [
    { key: "tanggal", header: "Tanggal", mobile: "title", cell: (r) => formatDateId(r.businessDate) },
    {
      key: "dijalankan",
      header: "Dijalankan",
      cell: (r) => (
        <>
          {formatDateTime(r.startedAt)} <span className="text-xs text-ink-muted">({r.trigger === "schedule" ? "terjadwal" : "manual"})</span>
        </>
      ),
    },
    { key: "status", header: "Status", mobile: "title", cell: (r) => <StatusTag meta={RUN_STATUS[r.status]} /> },
    { key: "tagihan", header: "Tagihan", numeric: true, cell: (r) => r.summary.charges ?? 0 },
    { key: "temuan", header: "Temuan", numeric: true, cell: (r) => r.findingCount ?? 0 },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (r) => (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={selected === r.id}
          aria-label={`${selected === r.id ? "Tutup" : "Lihat"} rekonsiliasi ${formatDateId(r.businessDate)}`}
          onClick={() => setSelected(selected === r.id ? null : r.id)}
        >
          {selected === r.id ? "Tutup" : "Lihat"}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-read text-sm text-ink-muted">Mencocokkan tagihan online, pembayaran, dan baris kas. Worker menjalankannya otomatis setiap tengah malam untuk hari sebelumnya.</p>
        <div className="flex items-end gap-2">
          <Field label="Tanggal">{(id) => <Input id={id} type="date" max={todayLocal()} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
            <Play className="size-4" aria-hidden /> Jalankan
          </Button>
        </div>
      </div>
      <DataTable
        label="Riwayat rekonsiliasi"
        columns={columns}
        rows={list.data?.items}
        rowKey={(r) => r.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        isSelected={(r) => r.id === selected}
        empty={
          <EmptyState icon={<Scale className="size-8" />} title="Belum ada rekonsiliasi">
            Pilih tanggal lalu tekan Jalankan, atau tunggu worker menjalankannya tengah malam.
          </EmptyState>
        }
      />
      {selected && <RunDetail key={selected} id={selected} />}
    </div>
  );
}
