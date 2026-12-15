/** Rekonsiliasi harian: charge vs pembayaran vs buku kas. Dijalankan worker tiap tengah malam; bisa dijalankan manual. */
import { formatDateId, RECONCILIATION_ISSUE_LABELS, todayLocal, type ReconciliationIssue } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Play, Scale } from "lucide-react";
import { useState } from "react";
import { Badge, Button, EmptyState, ErrorBlock, Field, Input, LoadingBlock } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { DataTable, Money, StatCard, Td, Th } from "../finance/shared";
import { GATEWAY_KEYS, reconciliationQuery, reconciliationsQuery } from "./queries";

function RunDetail({ id }: { id: string }) {
  const q = useQuery(reconciliationQuery(id));
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} />;
  const run = q.data;
  const findings = run.findings ?? [];
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Tagihan diperiksa" value={run.summary.charges ?? 0} />
        <StatCard label="Lunas" value={run.summary.paid ?? 0} hint={<Money amount={run.summary.paidAmount ?? 0} />} tone="in" />
        <StatCard label="Temuan" value={run.summary.findings ?? 0} />
      </div>
      {run.error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{run.error}</p>}
      {findings.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-green-700">
          <CheckCircle2 className="size-4" /> Semua cocok: tagihan, pembayaran, dan kas sesuai.
        </p>
      ) : (
        <DataTable
          head={
            <tr>
              <Th>Temuan</Th>
              <Th>Referensi</Th>
              <Th>Pembayaran</Th>
              <Th>Detail</Th>
            </tr>
          }
        >
          {findings.map((f, i) => (
            <tr key={`${f.issue}-${f.chargeId ?? f.paymentId}-${i}`}>
              <Td>
                <Badge tone="amber">{RECONCILIATION_ISSUE_LABELS[f.issue as ReconciliationIssue] ?? f.issue}</Badge>
              </Td>
              <Td className="font-mono text-xs">{f.externalId ?? "–"}</Td>
              <Td className="font-mono text-xs">{f.paymentCode ?? "–"}</Td>
              <Td className="text-xs text-slate-600">{f.detail}</Td>
            </tr>
          ))}
        </DataTable>
      )}
    </div>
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
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-xl text-sm text-slate-600">Mencocokkan tagihan online, pembayaran, dan baris kas. Worker menjalankannya otomatis setiap tengah malam untuk hari sebelumnya.</p>
        <div className="flex items-end gap-2">
          <Field label="Tanggal">{(id) => <Input id={id} type="date" max={todayLocal()} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
            <Play className="size-4" /> Jalankan
          </Button>
        </div>
      </div>
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<Scale className="size-8" />} title="Belum ada rekonsiliasi" />
      ) : (
        <DataTable
          head={
            <tr>
              <Th>Tanggal</Th>
              <Th>Dijalankan</Th>
              <Th>Status</Th>
              <Th right>Tagihan</Th>
              <Th right>Temuan</Th>
              <Th />
            </tr>
          }
        >
          {list.data.items.map((r) => (
            <tr key={r.id} className={selected === r.id ? "bg-brand-50/40" : undefined}>
              <Td className="whitespace-nowrap">{formatDateId(r.businessDate)}</Td>
              <Td className="whitespace-nowrap">
                {formatDateTime(r.startedAt)} <span className="text-xs text-slate-500">({r.trigger === "schedule" ? "terjadwal" : "manual"})</span>
              </Td>
              <Td>{r.status === "success" ? <Badge tone="green">Selesai</Badge> : r.status === "failed" ? <Badge tone="red">Gagal</Badge> : <Badge tone="amber">Berjalan</Badge>}</Td>
              <Td right>{r.summary.charges ?? 0}</Td>
              <Td right>{r.findingCount ?? 0}</Td>
              <Td right>
                <Button size="sm" variant="ghost" onClick={() => setSelected(selected === r.id ? null : r.id)}>
                  {selected === r.id ? "Tutup" : "Lihat"}
                </Button>
              </Td>
            </tr>
          ))}
        </DataTable>
      )}
      {selected && <RunDetail key={selected} id={selected} />}
    </div>
  );
}
