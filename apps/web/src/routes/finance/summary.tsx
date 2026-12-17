/** Tab Ringkasan: saldo per akun, masuk/keluar bulan ini, dan pengelolaan akun kas. */
import { CASH_ACCOUNT_TYPE_LABELS, CASH_ACCOUNT_TYPES, formatDateId, type CashAccountType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Landmark, Pencil, Plus, Trash2, Wallet } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { AmountInput, FINANCE_KEYS, Money, StatCard, summaryQuery, useFinanceRole } from "./shared";
import type { CashAccount } from "./types";

function AccountDialog({ account, onClose }: { account: CashAccount | null; onClose: () => void }) {
  const editing = Boolean(account);
  const [form, setForm] = useState({
    name: account?.name ?? "",
    type: (account?.type ?? "bank") as CashAccountType,
    accountNumber: account?.accountNumber ?? "",
    holderName: account?.holderName ?? "",
    openingBalance: account?.openingBalance ?? 0,
    active: account?.active ?? true,
  });
  const save = useApiMutation({
    fn: () =>
      api(editing ? `/finance/accounts/${account!.id}` : "/finance/accounts", {
        method: editing ? "PATCH" : "POST",
        body: form,
      }),
    invalidate: FINANCE_KEYS,
    success: editing ? "Akun kas disimpan" : "Akun kas ditambahkan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={editing ? `Ubah ${account!.name}` : "Tambah akun kas"}
      description="Kas tunai, rekening bank, atau e-wallet."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.name.trim()} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama akun" className="sm:col-span-2">
          {(id) => <Input id={id} value={form.name} maxLength={60} placeholder="mis. Kas Tunai, Bank BRI" onChange={(e) => setForm({ ...form, name: e.target.value })} />}
        </Field>
        <Field label="Jenis">
          {(id) => (
            <Select id={id} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as CashAccountType })}>
              {CASH_ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {CASH_ACCOUNT_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Saldo awal" hint="Saldo sebelum transaksi pertama dicatat di sistem.">
          {(id) => <AmountInput id={id} value={form.openingBalance} onChange={(n) => setForm({ ...form, openingBalance: n })} />}
        </Field>
        <Field label="No. rekening">
          {(id) => <Input id={id} value={form.accountNumber} maxLength={40} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />}
        </Field>
        <Field label="Atas nama">
          {(id) => <Input id={id} value={form.holderName} maxLength={80} onChange={(e) => setForm({ ...form, holderName: e.target.value })} />}
        </Field>
        {editing && <Checkbox label="Akun aktif (bisa dipilih di transaksi baru)" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />}
      </div>
    </Dialog>
  );
}

function ConfirmDelete({ account, onClose }: { account: CashAccount; onClose: () => void }) {
  const del = useApiMutation({
    fn: () => api(`/finance/accounts/${account.id}`, { method: "DELETE" }),
    invalidate: FINANCE_KEYS,
    success: "Akun kas dihapus",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Hapus akun kas?"
      description={`Akun "${account.name}" belum punya transaksi, jadi aman dihapus.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(undefined)}>
            Hapus
          </Button>
        </>
      }
    >
      <p className="text-sm text-slate-600">Akun yang sudah punya transaksi tidak bisa dihapus, cukup dinonaktifkan.</p>
    </Dialog>
  );
}

export function SummaryTab({ onOpenLedger }: { onOpenLedger: (accountId?: string, review?: boolean) => void }) {
  const summary = useQuery(summaryQuery);
  const { isManager } = useFinanceRole();
  const [dialog, setDialog] = useState<{ account: CashAccount | null } | null>(null);
  const [deleting, setDeleting] = useState<CashAccount | null>(null);

  if (summary.isPending) return <LoadingBlock />;
  if (summary.isError) return <ErrorBlock error={summary.error} onRetry={() => void summary.refetch()} />;
  const s = summary.data;

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total saldo" value={<Money amount={s.totals.balance} />} hint="Semua akun kas" />
        <StatCard label="Masuk bulan ini" tone="in" value={<Money amount={s.totals.monthIn} />} hint={`${formatDateId(s.period.from)} – ${formatDateId(s.period.to)}`} />
        <StatCard label="Keluar bulan ini" tone="out" value={<Money amount={s.totals.monthOut} />} hint="Tanpa transfer antar akun" />
        <StatCard label="Selisih bulan ini" value={<Money amount={s.totals.monthIn - s.totals.monthOut} tone="auto" />} />
      </div>

      {(s.needsReviewCount > 0 || s.commissionsDue || s.advancesOpen) && (
        <div className="flex flex-wrap gap-2 text-sm">
          {s.needsReviewCount > 0 && (
            <button
              type="button"
              onClick={() => onOpenLedger(undefined, true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-800 hover:bg-amber-100"
            >
              <AlertTriangle className="size-4" /> {s.needsReviewCount} transaksi perlu dicek
            </button>
          )}
          {s.commissionsDue && s.commissionsDue.count > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700">
              Fee & cashback belum dibayar: {s.commissionsDue.count} ({<Money amount={s.commissionsDue.total} />})
            </span>
          )}
          {s.advancesOpen && s.advancesOpen.count > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700">
              Kasbon belum lunas: {s.advancesOpen.count} ({<Money amount={s.advancesOpen.total} />})
            </span>
          )}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Akun kas</CardTitle>
          {isManager && (
            <Button size="sm" onClick={() => setDialog({ account: null })}>
              <Plus className="size-4" /> Tambah akun
            </Button>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {s.accounts.length === 0 ? (
            <div className="p-5">
              <EmptyState icon={<Wallet className="size-8" />} title="Belum ada akun kas">
                Tambahkan Kas Tunai dan rekening bank/e-wallet yang dipakai, lengkap dengan saldo awalnya.
              </EmptyState>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {s.accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <Landmark className="size-5 shrink-0 text-slate-400" />
                  <button type="button" className="min-w-[9rem] flex-1 text-left" onClick={() => onOpenLedger(a.id)}>
                    <p className={a.active ? "font-medium text-slate-900" : "font-medium text-slate-400"}>
                      {a.name} {!a.active && <Badge tone="red">nonaktif</Badge>}
                    </p>
                    <p className="text-xs text-slate-500">
                      {CASH_ACCOUNT_TYPE_LABELS[a.type]}
                      {a.accountNumber ? ` · ${a.accountNumber}` : ""}
                      {a.holderName ? ` a.n. ${a.holderName}` : ""}
                    </p>
                  </button>
                  <div className="text-right text-xs text-slate-500">
                    <p>
                      Masuk <Money amount={a.monthIn} tone="in" />
                    </p>
                    <p>
                      Keluar <Money amount={a.monthOut} tone="out" />
                    </p>
                  </div>
                  <p className="w-36 text-right text-base font-semibold">
                    <Money amount={a.balance} tone="auto" />
                  </p>
                  {isManager && (
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" aria-label={`Ubah ${a.name}`} onClick={() => setDialog({ account: a })}>
                        <Pencil className="size-4" />
                      </Button>
                      {a.txCount === 0 && (
                        <Button size="icon" variant="ghost" aria-label={`Hapus ${a.name}`} onClick={() => setDeleting(a)}>
                          <Trash2 className="size-4 text-red-600" />
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {dialog && <AccountDialog account={dialog.account} onClose={() => setDialog(null)} />}
      {deleting && <ConfirmDelete account={deleting} onClose={() => setDeleting(null)} />}
    </div>
  );
}
