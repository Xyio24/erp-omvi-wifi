/**
 * Tab Ringkasan: satu angka kunci (total saldo), masuk/keluar bulan ini sebagai Stat, hal yang perlu dicek,
 * lalu daftar akun kas beserta pengelolaannya.
 */
import { CASH_ACCOUNT_TYPE_LABELS, CASH_ACCOUNT_TYPES, formatDateId, type CashAccountType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Pencil, Plus, Trash2, Wallet } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  KeyFigure,
  LoadingState,
  Select,
  Stat,
  StatRow,
  StatusGlyph,
  StatusTag,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { FAMILY_CLASSES, FAMILY_GLYPH } from "../../lib/status";
import { cn } from "../../lib/utils";
import { LEDGER_FLAG } from "../../lib/status";
import { useDialogState } from "./return-focus";
import { AmountInput, FINANCE_KEYS, Money, summaryQuery, useFinanceRole } from "./shared";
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
            {editing ? "Simpan perubahan" : "Tambah akun kas"}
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
          {(id, describedBy) => <AmountInput id={id} describedBy={describedBy} value={form.openingBalance} onChange={(n) => setForm({ ...form, openingBalance: n })} />}
        </Field>
        <Field label="No. rekening">
          {(id) => <Input id={id} className="font-mono" value={form.accountNumber} maxLength={40} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />}
        </Field>
        <Field label="Atas nama">
          {(id) => <Input id={id} value={form.holderName} maxLength={80} onChange={(e) => setForm({ ...form, holderName: e.target.value })} />}
        </Field>
        {editing && (
          <Checkbox className="sm:col-span-2" label="Akun aktif (bisa dipilih di transaksi baru)" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
        )}
      </div>
    </Dialog>
  );
}

/** Baris "perlu perhatian": glyph + teks; yang bisa dibuka diberi panah sebagai isyarat navigasi. */
function AttentionRow({ family, children, onOpen }: { family: "warning" | "neutral"; children: ReactNode; onOpen?: () => void }) {
  const body = (
    <>
      <StatusGlyph shape={FAMILY_GLYPH[family]} className={cn("size-3", FAMILY_CLASSES[family].text)} />
      <span className="min-w-0 flex-1">{children}</span>
      {onOpen && <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden />}
    </>
  );
  return onOpen ? (
    <li>
      <button type="button" onClick={onOpen} className="flex min-h-12 w-full items-center gap-3 px-5 py-2 text-left text-sm font-medium text-ink hover:bg-surface-raised">
        {body}
      </button>
    </li>
  ) : (
    <li className="flex min-h-12 items-center gap-3 px-5 py-2 text-sm text-ink">{body}</li>
  );
}

export function SummaryTab({ onOpenLedger }: { onOpenLedger: (accountId?: string, review?: boolean) => void }) {
  const summary = useQuery(summaryQuery);
  const { isManager } = useFinanceRole();
  const { confirm } = useConfirm();
  const [dialog, setDialog, closeDialog] = useDialogState<{ account: CashAccount | null }>();
  const del = useApiMutation({
    fn: (id: string) => api(`/finance/accounts/${id}`, { method: "DELETE" }),
    invalidate: FINANCE_KEYS,
    success: "Akun kas dihapus",
  });

  async function askDelete(a: CashAccount) {
    const ok = await confirm({
      title: "Hapus akun kas?",
      message: `Akun "${a.name}" belum punya transaksi, jadi aman dihapus. Akun yang sudah punya transaksi cukup dinonaktifkan.`,
      confirmLabel: "Hapus akun kas",
      destructive: true,
    });
    if (ok) del.mutate(a.id);
  }

  if (summary.isPending) return <LoadingState label="Memuat ringkasan keuangan…" rows={4} />;
  if (summary.isError) return <ErrorBlock error={summary.error} onRetry={() => void summary.refetch()} />;
  const s = summary.data;
  const hasAttention = s.needsReviewCount > 0 || (s.commissionsDue?.count ?? 0) > 0 || (s.advancesOpen?.count ?? 0) > 0;

  return (
    <div className="space-y-8">
      <section aria-label="Saldo dan arus bulan ini" className="flex flex-wrap items-end gap-x-12 gap-y-5">
        <KeyFigure label="Total saldo" value={<Money amount={s.totals.balance} tone="auto" />} sub="Semua akun kas" />
        <StatRow>
          <Stat label="Masuk bulan ini" value={<Money amount={s.totals.monthIn} />} hint={`${formatDateId(s.period.from)} sampai ${formatDateId(s.period.to)}`} />
          <Stat label="Keluar bulan ini" value={<Money amount={s.totals.monthOut} />} hint="Tanpa transfer antar akun" />
          <Stat label="Selisih bulan ini" value={<Money amount={s.totals.monthIn - s.totals.monthOut} tone="auto" />} />
        </StatRow>
      </section>

      {hasAttention && (
        <section aria-labelledby="keuangan-perhatian" className="rounded-control border border-outline bg-surface">
          <h2 id="keuangan-perhatian" className="px-5 pt-4 pb-1 text-base font-semibold text-ink">
            Perlu perhatian
          </h2>
          <ul className="divide-y divide-outline pb-1">
            {s.needsReviewCount > 0 && (
              <AttentionRow family="warning" onOpen={() => onOpenLedger(undefined, true)}>
                {s.needsReviewCount} transaksi {LEDGER_FLAG.review.label.toLowerCase()}
              </AttentionRow>
            )}
            {s.commissionsDue && s.commissionsDue.count > 0 && (
              <AttentionRow family="neutral">
                Fee dan cashback belum dibayar: {s.commissionsDue.count} (<Money amount={s.commissionsDue.total} />)
              </AttentionRow>
            )}
            {s.advancesOpen && s.advancesOpen.count > 0 && (
              <AttentionRow family="neutral">
                Kasbon belum lunas: {s.advancesOpen.count} (<Money amount={s.advancesOpen.total} />)
              </AttentionRow>
            )}
          </ul>
        </section>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Akun kas</CardTitle>
          {isManager && (
            <Button size="sm" onClick={() => setDialog({ account: null })}>
              <Plus className="size-4" aria-hidden /> Tambah akun
            </Button>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {s.accounts.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<Wallet className="size-8" aria-hidden />}
                title="Belum ada akun kas"
                action={
                  isManager ? (
                    <Button size="sm" onClick={() => setDialog({ account: null })}>
                      Tambah akun kas
                    </Button>
                  ) : undefined
                }
              >
                Tambahkan Kas Tunai dan rekening bank atau e-wallet yang dipakai, lengkap dengan saldo awalnya.
              </EmptyState>
            </div>
          ) : (
            <ul className="divide-y divide-outline">
              {s.accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                  <button type="button" className="min-h-11 min-w-[9rem] flex-1 rounded-control text-left hover:underline" onClick={() => onOpenLedger(a.id)}>
                    <span className="flex flex-wrap items-center gap-2 font-medium text-ink">
                      {a.name}
                      {!a.active && <StatusTag meta={LEDGER_FLAG.inactive} />}
                    </span>
                    <span className="block text-xs text-ink-muted">
                      {CASH_ACCOUNT_TYPE_LABELS[a.type]}
                      {a.accountNumber && (
                        <>
                          {" · "}
                          <span className="font-mono">{a.accountNumber}</span>
                        </>
                      )}
                      {a.holderName ? ` a.n. ${a.holderName}` : ""}
                    </span>
                  </button>
                  <dl className="grid grid-cols-[auto_auto] gap-x-2 text-right text-xs text-ink-muted">
                    <dt>Masuk</dt>
                    <dd className="text-ink tabular-nums">
                      <Money amount={a.monthIn} />
                    </dd>
                    <dt>Keluar</dt>
                    <dd className="text-ink tabular-nums">
                      <Money amount={a.monthOut} />
                    </dd>
                  </dl>
                  <p className="w-36 text-right text-base font-semibold">
                    <span className="sr-only">Saldo </span>
                    <Money amount={a.balance} tone="auto" />
                  </p>
                  {isManager && (
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" aria-label={`Ubah ${a.name}`} onClick={() => setDialog({ account: a })}>
                        <Pencil className="size-4" aria-hidden />
                      </Button>
                      {a.txCount === 0 && (
                        <Button size="icon" variant="ghost" aria-label={`Hapus ${a.name}`} onClick={() => void askDelete(a)}>
                          <Trash2 className="size-4 text-danger" aria-hidden />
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

      {dialog && <AccountDialog account={dialog.account} onClose={() => closeDialog()} />}
    </div>
  );
}
