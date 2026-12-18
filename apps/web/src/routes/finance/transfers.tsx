/** Tab Transfer: pindah uang antar akun kas (dua baris atomik, saldo gabungan tetap). */
import { formatDateId, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Plus, Undo2 } from "lucide-react";
import { useState } from "react";
import { Button, DataTable, Dialog, EmptyState, Field, Input, Pagination, StatusTag, Textarea, type Column } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { LEDGER_FLAG } from "../../lib/status";
import { AccountSelect, AmountInput, FINANCE_KEYS, Money, ReasonDialog, transfersQuery, useFinanceRole } from "./shared";
import type { TransferRow } from "./types";

function TransferDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ fromAccountId: "", toAccountId: "", amount: 0, txDate: todayLocal(), description: "" });
  const save = useApiMutation({
    fn: () => api("/finance/transfers", { method: "POST", body: form }),
    invalidate: FINANCE_KEYS,
    success: "Transfer dicatat",
    onSuccess: onClose,
  });
  const valid = form.fromAccountId && form.toAccountId && form.fromAccountId !== form.toAccountId && form.amount > 0;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Transfer antar akun"
      description="Contoh: menyetor uang tunai ke rekening bank, atau menarik tunai dari bank."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate(undefined)}>
            Catat transfer
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Dari akun">{(id) => <AccountSelect id={id} value={form.fromAccountId} onChange={(v) => setForm({ ...form, fromAccountId: v })} exclude={form.toAccountId} />}</Field>
        <Field label="Ke akun">{(id) => <AccountSelect id={id} value={form.toAccountId} onChange={(v) => setForm({ ...form, toAccountId: v })} exclude={form.fromAccountId} />}</Field>
        <Field label="Nominal">{(id) => <AmountInput id={id} value={form.amount} onChange={(n) => setForm({ ...form, amount: n })} />}</Field>
        <Field label="Tanggal">{(id) => <Input id={id} type="date" max={todayLocal()} value={form.txDate} onChange={(e) => setForm({ ...form, txDate: e.target.value })} />}</Field>
        <Field label="Keterangan" hint="Kosongkan untuk keterangan otomatis" className="sm:col-span-2">
          {(id, describedBy) => (
            <Textarea id={id} aria-describedby={describedBy} rows={2} maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

export function TransfersTab() {
  const { isManager, canEnter } = useFinanceRole();
  const [page, setPage] = useState(1);
  const list = useQuery(transfersQuery({ page }));
  const [open, setOpen] = useState(false);
  const closeTransfer = () => setOpen(false);
  const [reversing, setReversing] = useState<TransferRow | null>(null);
  const closeReversing = () => setReversing(null);
  const reverse = useApiMutation({
    fn: (v: { id: string; reason: string }) => api(`/finance/transactions/${v.id}/reverse`, { method: "POST", body: { reason: v.reason } }),
    invalidate: FINANCE_KEYS,
    success: "Transfer dikoreksi (kedua sisi dibalik)",
    onSuccess: () => closeReversing(),
  });

  const columns: Column<TransferRow>[] = [
    { key: "date", header: "Tanggal", mobile: "meta", className: "whitespace-nowrap", cell: (t) => formatDateId(t.txDate) },
    {
      key: "route",
      header: "Dari dan ke akun",
      mobile: "title",
      cell: (t) => (
        <span>
          {t.fromAccountName} <span className="text-ink-muted">ke</span> {t.toAccountName ?? "akun tidak dikenal"}
        </span>
      ),
    },
    {
      key: "desc",
      header: "Keterangan",
      mobile: "meta",
      cell: (t) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span className={t.reversedById ? "line-through" : undefined}>{t.description}</span>
          {t.reversalOfId && <StatusTag meta={LEDGER_FLAG.correction} />}
          {t.reversedById && <StatusTag meta={LEDGER_FLAG.corrected} />}
        </span>
      ),
    },
    { key: "amount", header: "Nominal", numeric: true, mobile: "title", cell: (t) => <Money amount={t.amount} /> },
    ...(isManager
      ? [
          {
            key: "actions",
            header: <span className="sr-only">Aksi</span>,
            mobile: "meta" as const,
            className: "text-right",
            cell: (t: TransferRow) =>
              !t.reversedById && !t.reversalOfId ? (
                <Button size="sm" variant="ghost" aria-label={`Koreksi transfer ${t.description}`} onClick={() => setReversing(t)}>
                  <Undo2 className="size-3.5" aria-hidden /> Koreksi
                </Button>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Transfer tidak dihitung sebagai pemasukan atau pengeluaran di laporan.</p>
        {canEnter && (
          <Button onClick={() => setOpen(true)}>
            <Plus className="size-4" aria-hidden /> Transfer baru
          </Button>
        )}
      </div>
      <DataTable
        label="Daftar transfer antar akun"
        columns={columns}
        rows={list.data?.rows}
        rowKey={(t) => t.transferGroupId + t.outId}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        density="compact"
        empty={
          <EmptyState
            icon={<ArrowLeftRight className="size-8" aria-hidden />}
            title="Belum ada transfer"
            action={
              canEnter ? (
                <Button size="sm" onClick={() => setOpen(true)}>
                  Transfer baru
                </Button>
              ) : undefined
            }
          >
            Setoran tunai ke bank atau tarik tunai dicatat di sini.
          </EmptyState>
        }
        pagination={
          list.data && list.data.total > list.data.pageSize ? <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPageChange={setPage} /> : undefined
        }
      />
      {open && <TransferDialog onClose={() => closeTransfer()} />}
      {reversing && (
        <ReasonDialog
          title="Koreksi transfer"
          description="Kedua sisi transfer dibalik dengan baris pembalik; baris asli tetap tercatat."
          confirmLabel="Buat koreksi"
          loading={reverse.isPending}
          onClose={() => closeReversing()}
          onConfirm={(reason) => reverse.mutate({ id: reversing.outId, reason })}
        >
          <p className="text-sm text-ink">
            {reversing.fromAccountName} ke {reversing.toAccountName} · <Money amount={reversing.amount} />
          </p>
        </ReasonDialog>
      )}
    </div>
  );
}
