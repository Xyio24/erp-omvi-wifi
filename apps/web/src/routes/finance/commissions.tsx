/** Tab Fee & Cashback: fee PSB teknisi, fee AE/sales, cashback pelanggan. Hanya admin ke atas. */
import {
  COMMISSION_STATUS_LABELS,
  COMMISSION_STATUSES,
  COMMISSION_TYPE_LABELS,
  COMMISSION_TYPES,
  formatDateId,
  todayLocal,
  type CommissionStatus,
  type CommissionType,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { HandCoins, Plus, Settings2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { settingsQuery, useApiMutation } from "../../lib/queries";
import {
  AccountSelect,
  AmountInput,
  commissionsDueQuery,
  commissionsQuery,
  CustomerPicker,
  DataTable,
  FINANCE_KEYS,
  Money,
  Pager,
  ReasonDialog,
  StaffSelect,
  StatCard,
  Td,
  Th,
} from "./shared";
import type { CommissionPayResult, CommissionRow } from "./types";

const STATUS_TONE = { accrued: "amber", paid: "green", cancelled: "slate" } as const;

function CommissionDialog({ onClose, defaults }: { onClose: () => void; defaults: { psb: number; ae: number; cashback: number } }) {
  const [form, setForm] = useState({
    type: "psb_fee" as CommissionType,
    staffId: "",
    customerId: "",
    customerLabel: "",
    amount: defaults.psb,
    notes: "",
  });
  const setType = (type: CommissionType) =>
    setForm((f) => ({ ...f, type, amount: type === "psb_fee" ? defaults.psb : type === "ae_fee" ? defaults.ae : type === "cashback" ? defaults.cashback : f.amount }));
  const save = useApiMutation({
    fn: () =>
      api("/finance/commissions", {
        method: "POST",
        body: { type: form.type, staffId: form.staffId || null, customerId: form.customerId || null, amount: form.amount, notes: form.notes },
      }),
    invalidate: FINANCE_KEYS,
    success: "Fee dicatat",
    onSuccess: onClose,
  });
  const isCashback = form.type === "cashback";
  const valid = form.amount > 0 && (isCashback ? form.customerId : form.staffId);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Catat fee / cashback"
      description="Fee otomatis dicatat saat PSB divalidasi. Form ini untuk fee yang belum tercatat atau manual."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Jenis">
          {(id) => (
            <Select id={id} value={form.type} onChange={(e) => setType(e.target.value as CommissionType)}>
              {COMMISSION_TYPES.map((t) => (
                <option key={t} value={t}>
                  {COMMISSION_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {isCashback ? (
          <Field label="Pelanggan penerima cashback">
            {(id) => <CustomerPicker id={id} value={form.customerId} label={form.customerLabel} onChange={(cid, label) => setForm({ ...form, customerId: cid, customerLabel: label })} />}
          </Field>
        ) : (
          <>
            <Field label="Pegawai penerima">{(id) => <StaffSelect id={id} value={form.staffId} onChange={(v) => setForm({ ...form, staffId: v })} />}</Field>
            <Field label="Pelanggan terkait" hint="Opsional">
              {(id) => <CustomerPicker id={id} value={form.customerId} label={form.customerLabel} onChange={(cid, label) => setForm({ ...form, customerId: cid, customerLabel: label })} />}
            </Field>
          </>
        )}
        <Field label="Nominal">{(id) => <AmountInput id={id} value={form.amount} onChange={(n) => setForm({ ...form, amount: n })} />}</Field>
        <Field label="Catatan">{(id) => <Textarea id={id} rows={2} maxLength={500} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function PayDialog({ rows, advanceOutstanding, onClose }: { rows: CommissionRow[]; advanceOutstanding: number; onClose: () => void }) {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const hasStaff = Boolean(rows[0]?.staffId);
  const maxDeduct = hasStaff ? Math.min(advanceOutstanding, total) : 0;
  const [form, setForm] = useState({ accountId: "", txDate: todayLocal(), deduct: false, deductAmount: maxDeduct });
  const deduct = form.deduct ? Math.min(form.deductAmount, maxDeduct) : 0;
  const pay = useApiMutation({
    fn: () =>
      api<CommissionPayResult>("/finance/commissions/pay", {
        method: "POST",
        body: { commissionIds: rows.map((r) => r.id), accountId: form.accountId, txDate: form.txDate, deductAmount: deduct },
      }),
    invalidate: FINANCE_KEYS,
    success: (r) => `Dibayar Rp${new Intl.NumberFormat("id-ID").format(r.paid)}${r.deducted ? ` (potong kasbon Rp${new Intl.NumberFormat("id-ID").format(r.deducted)})` : ""}`,
    onSuccess: onClose,
  });
  const recipient = rows[0]?.staffName ?? rows[0]?.customerName ?? "penerima";
  return (
    <Dialog
      open
      onClose={onClose}
      title="Bayar fee / cashback"
      description={`${rows.length} item untuk ${recipient}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={pay.isPending} disabled={!form.accountId || total - deduct < 0} onClick={() => pay.mutate(undefined)}>
            Bayar <Money amount={total - deduct} />
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2 rounded-md bg-slate-50 px-3 py-2 text-sm">
          Total fee: <Money amount={total} className="font-semibold" />
        </div>
        <Field label="Dibayar dari akun">{(id) => <AccountSelect id={id} value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />}</Field>
        <Field label="Tanggal bayar">{(id) => <Input id={id} type="date" max={todayLocal()} value={form.txDate} onChange={(e) => setForm({ ...form, txDate: e.target.value })} />}</Field>
        {maxDeduct > 0 && (
          <div className="sm:col-span-2 space-y-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-amber-900">
              <input type="checkbox" className="size-4 accent-brand-700" checked={form.deduct} onChange={(e) => setForm({ ...form, deduct: e.target.checked })} />
              Potong kasbon (sisa kasbon <Money amount={advanceOutstanding} />)
            </label>
            {form.deduct && (
              <Field label="Nominal potongan" hint={`Maksimal ${new Intl.NumberFormat("id-ID").format(maxDeduct)}. Kasbon tertua dilunasi lebih dulu.`}>
                {(id) => <AmountInput id={id} value={form.deductAmount} onChange={(n) => setForm({ ...form, deductAmount: n })} />}
              </Field>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function CommissionsTab() {
  const [filters, setFilters] = useState<{ status?: CommissionStatus; type?: CommissionType; page: number }>({ status: "accrued", page: 1 });
  const list = useQuery(commissionsQuery({ ...filters, pageSize: 50 }));
  const due = useQuery(commissionsDueQuery);
  const settings = useQuery(settingsQuery);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState(false);
  const [cancelling, setCancelling] = useState<CommissionRow | null>(null);
  const [voiding, setVoiding] = useState<CommissionRow | null>(null);

  const cfg = (settings.data?.commissions ?? {}) as { psbFeePerInstall?: number; aeFeePerClosing?: number; defaultCashback?: number };
  const cancel = useApiMutation({
    fn: (v: { id: string; reason: string }) => api(`/finance/commissions/${v.id}/cancel`, { method: "POST", body: { reason: v.reason } }),
    invalidate: FINANCE_KEYS,
    success: "Fee dibatalkan",
    onSuccess: () => setCancelling(null),
  });
  const voidPayout = useApiMutation({
    fn: (v: { payoutId: string; reason: string }) => api(`/finance/commissions/payouts/${v.payoutId}/void`, { method: "POST", body: { reason: v.reason } }),
    invalidate: FINANCE_KEYS,
    success: "Pembayaran dibatalkan, fee kembali belum dibayar",
    onSuccess: () => setVoiding(null),
  });

  const rows = list.data?.rows ?? [];
  const selectedRows = rows.filter((r) => selected.has(r.id) && r.status === "accrued");
  // Pembayaran per satu penerima
  const recipientKey = (r: CommissionRow) => r.staffId ?? `c:${r.customerId}`;
  const oneRecipient = new Set(selectedRows.map(recipientKey)).size === 1;
  const advanceOutstanding = (due.data ?? []).find((d) => d.staffId && d.staffId === selectedRows[0]?.staffId)?.advanceOutstanding ?? 0;

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Fee PSB per pemasangan" value={<Money amount={cfg.psbFeePerInstall ?? 0} />} hint="Dibagi rata ke teknisi yang bertugas" />
        <StatCard label="Fee AE per closing" value={<Money amount={cfg.aeFeePerClosing ?? 0} />} />
        <StatCard label="Cashback bawaan" value={<Money amount={cfg.defaultCashback ?? 0} />} />
      </div>
      <p className="flex items-center gap-1.5 text-xs text-slate-500">
        <Settings2 className="size-3.5" /> Nominal diatur di{" "}
        <Link to="/settings" className="text-brand-700 hover:underline">
          Pengaturan → Fee & cashback
        </Link>
        . Bernilai 0 berarti fee belum dicatat otomatis.
      </p>

      {(due.data ?? []).length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm">
          {(due.data ?? []).map((d) => (
            <span key={d.staffId ?? d.customerId} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5">
              {d.staffName ?? d.customerName}: {d.count} item · <Money amount={d.total} className="font-medium" />
              {d.advanceOutstanding > 0 && <span className="text-amber-700"> · kasbon <Money amount={d.advanceOutstanding} /></span>}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Select className="w-44" aria-label="Status" value={filters.status ?? ""} onChange={(e) => setFilters({ ...filters, status: (e.target.value || undefined) as CommissionStatus | undefined, page: 1 })}>
          <option value="">Semua status</option>
          {COMMISSION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {COMMISSION_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
        <Select className="w-44" aria-label="Jenis" value={filters.type ?? ""} onChange={(e) => setFilters({ ...filters, type: (e.target.value || undefined) as CommissionType | undefined, page: 1 })}>
          <option value="">Semua jenis</option>
          {COMMISSION_TYPES.map((t) => (
            <option key={t} value={t}>
              {COMMISSION_TYPE_LABELS[t]}
            </option>
          ))}
        </Select>
        <div className="flex-1" />
        {selectedRows.length > 0 && (
          <Button disabled={!oneRecipient} title={oneRecipient ? undefined : "Pilih fee milik satu penerima"} onClick={() => setPaying(true)}>
            <HandCoins className="size-4" /> Bayar {selectedRows.length} terpilih
          </Button>
        )}
        <Button variant="outline" onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Catat fee
        </Button>
      </div>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<HandCoins className="size-8" />} title="Tidak ada fee">
          Fee PSB & AE tercatat otomatis saat PSB divalidasi, atau catat manual.
        </EmptyState>
      ) : (
        <>
          <DataTable
            head={
              <tr>
                <Th className="w-8" />
                <Th>Penerima</Th>
                <Th>Jenis</Th>
                <Th>Terkait</Th>
                <Th>Status</Th>
                <Th right>Nominal</Th>
                <Th />
              </tr>
            }
          >
            {rows.map((r) => (
              <tr key={r.id}>
                <Td>
                  {r.status === "accrued" && <input type="checkbox" className="size-4 accent-brand-700" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label="Pilih fee" />}
                </Td>
                <Td className="font-medium">{r.staffName ?? r.customerName ?? "–"}</Td>
                <Td>{COMMISSION_TYPE_LABELS[r.type]}</Td>
                <Td className="text-slate-600">
                  {[r.customerName && r.staffId ? `${r.customerCode} ${r.customerName}` : null, r.workOrderCode].filter(Boolean).join(" · ") || "–"}
                  {r.notes && <p className="text-xs text-slate-500">{r.notes}</p>}
                </Td>
                <Td>
                  <Badge tone={STATUS_TONE[r.status]}>{COMMISSION_STATUS_LABELS[r.status]}</Badge>
                  {r.status === "paid" && (
                    <p className="mt-0.5 text-xs text-slate-500">
                      {formatDateId(r.paidDate!)}
                      {r.paidAccountName ? ` · ${r.paidAccountName}` : ""}
                      {r.deductedAmount > 0 && <> · potong kasbon <Money amount={r.deductedAmount} /></>}
                    </p>
                  )}
                  {r.status === "cancelled" && r.cancelReason && <p className="mt-0.5 text-xs text-slate-500">{r.cancelReason}</p>}
                </Td>
                <Td right>
                  <Money amount={r.amount} />
                </Td>
                <Td right>
                  {r.status === "accrued" && (
                    <Button size="sm" variant="ghost" onClick={() => setCancelling(r)}>
                      Batalkan
                    </Button>
                  )}
                  {r.status === "paid" && r.payoutId && (
                    <Button size="sm" variant="ghost" onClick={() => setVoiding(r)}>
                      Batalkan bayar
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </DataTable>
          <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(page) => setFilters({ ...filters, page })} />
        </>
      )}

      {adding && <CommissionDialog onClose={() => setAdding(false)} defaults={{ psb: cfg.psbFeePerInstall ?? 0, ae: cfg.aeFeePerClosing ?? 0, cashback: cfg.defaultCashback ?? 0 }} />}
      {paying && selectedRows.length > 0 && (
        <PayDialog
          rows={selectedRows}
          advanceOutstanding={advanceOutstanding}
          onClose={() => {
            setPaying(false);
            setSelected(new Set());
          }}
        />
      )}
      {cancelling && (
        <ReasonDialog
          title="Batalkan fee"
          confirmLabel="Batalkan fee"
          loading={cancel.isPending}
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => cancel.mutate({ id: cancelling.id, reason })}
        >
          <p className="text-sm text-slate-600">
            {COMMISSION_TYPE_LABELS[cancelling.type]} · {cancelling.staffName ?? cancelling.customerName} · <Money amount={cancelling.amount} />
          </p>
        </ReasonDialog>
      )}
      {voiding && voiding.payoutId && (
        <ReasonDialog
          title="Batalkan pembayaran fee"
          description="Semua fee dalam pembayaran ini kembali menjadi belum dibayar; uang kas dibalik, potongan kasbon dibatalkan."
          confirmLabel="Batalkan pembayaran"
          loading={voidPayout.isPending}
          onClose={() => setVoiding(null)}
          onConfirm={(reason) => voidPayout.mutate({ payoutId: voiding.payoutId!, reason })}
        />
      )}
    </div>
  );
}
