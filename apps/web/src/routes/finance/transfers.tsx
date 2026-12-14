/** Tab Transfer: pindah uang antar akun kas (dua baris atomik, saldo gabungan tetap). */
import { formatDateId, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ArrowRight, Plus, Undo2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { AccountSelect, AmountInput, DataTable, FINANCE_KEYS, Money, Pager, ReasonDialog, Td, Th, transfersQuery, useFinanceRole } from "./shared";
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
            Transfer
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
          {(id) => <Textarea id={id} rows={2} maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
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
  const [reversing, setReversing] = useState<TransferRow | null>(null);
  const reverse = useApiMutation({
    fn: (v: { id: string; reason: string }) => api(`/finance/transactions/${v.id}/reverse`, { method: "POST", body: { reason: v.reason } }),
    invalidate: FINANCE_KEYS,
    success: "Transfer dikoreksi (kedua sisi dibalik)",
    onSuccess: () => setReversing(null),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">Transfer tidak dihitung sebagai pemasukan/pengeluaran di laporan.</p>
        {canEnter && (
          <Button onClick={() => setOpen(true)}>
            <Plus className="size-4" /> Transfer baru
          </Button>
        )}
      </div>
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.rows.length === 0 ? (
        <EmptyState icon={<ArrowLeftRight className="size-8" />} title="Belum ada transfer" />
      ) : (
        <>
          <DataTable
            head={
              <tr>
                <Th>Tanggal</Th>
                <Th>Dari → ke</Th>
                <Th>Keterangan</Th>
                <Th right>Nominal</Th>
                {isManager && <Th />}
              </tr>
            }
          >
            {list.data.rows.map((t) => (
              <tr key={t.transferGroupId + t.outId} className={t.reversedById || t.reversalOfId ? "bg-slate-50/60 text-slate-500" : undefined}>
                <Td className="whitespace-nowrap">{formatDateId(t.txDate)}</Td>
                <Td>
                  <span className="inline-flex items-center gap-1.5">
                    {t.fromAccountName} <ArrowRight className="size-3.5 text-slate-400" /> {t.toAccountName ?? "?"}
                  </span>
                </Td>
                <Td>
                  <span className={t.reversedById ? "line-through" : undefined}>{t.description}</span>{" "}
                  {t.reversalOfId && <Badge tone="purple">koreksi</Badge>}
                  {t.reversedById && <Badge tone="slate">dikoreksi</Badge>}
                </Td>
                <Td right>
                  <Money amount={t.amount} />
                </Td>
                {isManager && (
                  <Td right>
                    {!t.reversedById && !t.reversalOfId && (
                      <Button size="sm" variant="ghost" onClick={() => setReversing(t)}>
                        <Undo2 className="size-3.5" /> Koreksi
                      </Button>
                    )}
                  </Td>
                )}
              </tr>
            ))}
          </DataTable>
          <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
        </>
      )}
      {open && <TransferDialog onClose={() => setOpen(false)} />}
      {reversing && (
        <ReasonDialog
          title="Koreksi transfer"
          description="Kedua sisi transfer dibalik dengan baris pembalik; baris asli tetap tercatat."
          confirmLabel="Buat koreksi"
          loading={reverse.isPending}
          onClose={() => setReversing(null)}
          onConfirm={(reason) => reverse.mutate({ id: reversing.outId, reason })}
        >
          <p className="text-sm text-slate-600">
            {reversing.fromAccountName} → {reversing.toAccountName} · <Money amount={reversing.amount} />
          </p>
        </ReasonDialog>
      )}
    </div>
  );
}
