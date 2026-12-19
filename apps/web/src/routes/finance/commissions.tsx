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
import { HandCoins, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Checkbox, DataTable, Dialog, EmptyState, Field, FilterBar, Input, Pagination, Select, Stat, StatRow, StatusTag, Textarea, type Column } from "../../components/ui";
import { api } from "../../lib/api";
import { settingsQuery, useApiMutation } from "../../lib/queries";
import { COMMISSION_STATUS } from "./model";
import { AccountSelect, AmountInput, commissionsDueQuery, commissionsQuery, CustomerPicker, FINANCE_KEYS, Money, ReasonDialog, StaffSelect } from "./shared";
import type { CommissionPayResult, CommissionRow } from "./types";

const RUPIAH = new Intl.NumberFormat("id-ID");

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
      title="Catat fee atau cashback"
      description="Fee otomatis dicatat saat PSB divalidasi. Form ini untuk fee yang belum tercatat atau manual."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate(undefined)}>
            Simpan fee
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
            <Field label="Pelanggan terkait (opsional)">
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

function PayDialog({
  rows,
  advanceOutstanding,
  onClose,
  onPaid,
  returnFocus,
}: {
  rows: CommissionRow[];
  advanceOutstanding: number;
  onClose: () => void;
  onPaid: () => void;
  returnFocus: () => HTMLElement | null;
}) {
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
    success: (r) => `Dibayar Rp ${RUPIAH.format(r.paid)}${r.deducted ? ` (potong kasbon Rp ${RUPIAH.format(r.deducted)})` : ""}`,
    onSuccess: onPaid,
  });
  const recipient = rows[0]?.staffName ?? rows[0]?.customerName ?? "penerima";
  return (
    <Dialog
      open
      onClose={onClose}
      returnFocus={returnFocus}
      title="Bayar fee atau cashback"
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
        <dl className="flex flex-wrap gap-x-8 gap-y-2 sm:col-span-2">
          <div>
            <dt className="text-xs font-medium text-ink-muted">Total fee</dt>
            <dd className="text-xl font-semibold text-ink tabular-nums">
              <Money amount={total} />
            </dd>
          </div>
          {deduct > 0 && (
            <div>
              <dt className="text-xs font-medium text-ink-muted">Dibayar setelah potong kasbon</dt>
              <dd className="text-xl font-semibold text-ink tabular-nums">
                <Money amount={total - deduct} />
              </dd>
            </div>
          )}
        </dl>
        <Field label="Dibayar dari akun">{(id) => <AccountSelect id={id} value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />}</Field>
        <Field label="Tanggal bayar">{(id) => <Input id={id} type="date" max={todayLocal()} value={form.txDate} onChange={(e) => setForm({ ...form, txDate: e.target.value })} />}</Field>
        {maxDeduct > 0 && (
          <div className="space-y-3 rounded-control bg-surface-sunken px-3 py-3 sm:col-span-2">
            <Checkbox
              label={
                <>
                  Potong kasbon (sisa kasbon <Money amount={advanceOutstanding} />)
                </>
              }
              checked={form.deduct}
              onChange={(e) => setForm({ ...form, deduct: e.target.checked })}
            />
            {form.deduct && (
              <Field label="Nominal potongan" hint={`Maksimal Rp ${RUPIAH.format(maxDeduct)}. Kasbon tertua dilunasi lebih dulu.`}>
                {(id, describedBy) => <AmountInput id={id} describedBy={describedBy} value={form.deductAmount} onChange={(n) => setForm({ ...form, deductAmount: n })} />}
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
  const closeAdding = () => setAdding(false);
  const [paying, setPaying] = useState(false);
  const closePaying = () => setPaying(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const [cancelling, setCancelling] = useState<CommissionRow | null>(null);
  const closeCancelling = () => setCancelling(null);
  const [voiding, setVoiding] = useState<CommissionRow | null>(null);

  const cfg = (settings.data?.commissions ?? {}) as { psbFeePerInstall?: number; aeFeePerClosing?: number; defaultCashback?: number };
  const cancel = useApiMutation({
    fn: (v: { id: string; reason: string }) => api(`/finance/commissions/${v.id}/cancel`, { method: "POST", body: { reason: v.reason } }),
    invalidate: FINANCE_KEYS,
    success: "Fee dibatalkan",
    onSuccess: () => closeCancelling(),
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

  // Angka pengaturan hanya ditampilkan bila benar-benar termuat (bukan 0 palsu saat gagal)
  const setting = (n: number | undefined) => (settings.isPending ? "…" : settings.isError ? "Gagal dimuat" : <Money amount={n ?? 0} />);
  const activeCount = [filters.status !== "accrued" ? "x" : undefined, filters.type].filter(Boolean).length;

  const columns: Column<CommissionRow>[] = [
    {
      key: "select",
      header: <span className="sr-only">Pilih</span>,
      mobile: "meta",
      className: "w-10",
      cell: (r) =>
        r.status === "accrued" ? (
          // Label berukuran 44px di layar sentuh: seluruh area bisa diketuk, kotak centang tetap kecil (R-03)
          <label className="relative inline-flex min-h-6 min-w-6 items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11">
            <input
              type="checkbox"
              className="size-5 shrink-0 accent-primary-strong pointer-coarse:size-6"
              checked={selected.has(r.id)}
              onChange={() => toggle(r.id)}
              aria-label={`Pilih fee ${r.staffName ?? r.customerName ?? ""}`.trim()}
            />
          </label>
        ) : null,
    },
    { key: "recipient", header: "Penerima", mobile: "title", cell: (r) => <span className="font-medium text-ink">{r.staffName ?? r.customerName ?? "–"}</span> },
    { key: "type", header: "Jenis", mobile: "meta", cell: (r) => COMMISSION_TYPE_LABELS[r.type] },
    {
      key: "ref",
      header: "Terkait",
      mobile: "meta",
      cell: (r) => (
        <div>
          {[r.customerName && r.staffId ? `${r.customerCode} ${r.customerName}` : null, r.workOrderCode].filter(Boolean).join(" · ") || "–"}
          {r.notes && <p className="text-xs text-ink-muted">{r.notes}</p>}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      mobile: "meta",
      cell: (r) => (
        <div>
          <StatusTag map={COMMISSION_STATUS} value={r.status} />
          {r.status === "paid" && (
            <p className="mt-0.5 text-xs text-ink-muted">
              {r.paidDate ? formatDateId(r.paidDate) : null}
              {r.paidAccountName ? ` · ${r.paidAccountName}` : ""}
              {r.deductedAmount > 0 && (
                <>
                  {" "}
                  · potong kasbon <Money amount={r.deductedAmount} />
                </>
              )}
            </p>
          )}
          {r.status === "cancelled" && r.cancelReason && <p className="mt-0.5 text-xs text-ink-muted">{r.cancelReason}</p>}
        </div>
      ),
    },
    { key: "amount", header: "Nominal", numeric: true, mobile: "title", cell: (r) => <Money amount={r.amount} /> },
    {
      key: "actions",
      header: <span className="sr-only">Aksi</span>,
      mobile: "meta",
      className: "text-right",
      cell: (r) =>
        r.status === "accrued" ? (
          <Button size="sm" variant="ghost" aria-label={`Batalkan fee ${r.staffName ?? r.customerName ?? ""}`.trim()} onClick={() => setCancelling(r)}>
            Batalkan
          </Button>
        ) : r.status === "paid" && r.payoutId ? (
          <Button size="sm" variant="ghost" aria-label={`Batalkan bayar ${r.staffName ?? r.customerName ?? ""}`.trim()} onClick={() => setVoiding(r)}>
            Batalkan bayar
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-5">
      <section aria-labelledby="fee-pengaturan" className="space-y-2">
        <h2 id="fee-pengaturan" className="sr-only">
          Nominal fee dari pengaturan
        </h2>
        <StatRow>
          <Stat label="Fee PSB per pemasangan" value={setting(cfg.psbFeePerInstall)} hint="Dibagi rata ke teknisi yang bertugas" />
          <Stat label="Fee AE per closing" value={setting(cfg.aeFeePerClosing)} />
          <Stat label="Cashback bawaan" value={setting(cfg.defaultCashback)} />
        </StatRow>
        <p className="text-xs text-ink-muted">
          Nominal diatur di{" "}
          <Link to="/settings" className="font-medium text-primary-ink underline underline-offset-2 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
            Pengaturan, bagian Fee &amp; cashback
          </Link>
          . Bernilai 0 berarti fee belum dicatat otomatis.
        </p>
      </section>

      {(due.data ?? []).length > 0 && (
        <section aria-labelledby="fee-belum-dibayar">
          <h2 id="fee-belum-dibayar" className="mb-2 text-sm font-semibold text-ink">
            Belum dibayar per penerima
          </h2>
          <ul className="flex flex-wrap gap-2 text-sm">
            {(due.data ?? []).map((d) => (
              <li key={d.staffId ?? d.customerId} className="rounded-control bg-surface-raised px-3 py-1.5 text-ink">
                {d.staffName ?? d.customerName}: {d.count} item · <Money amount={d.total} className="font-medium" />
                {d.advanceOutstanding > 0 && (
                  <span className="text-ink-soft">
                    {" "}
                    · kasbon <Money amount={d.advanceOutstanding} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <FilterBar
        activeCount={activeCount}
        resultCount={list.data ? `${RUPIAH.format(list.data.total)} fee` : undefined}
        onClear={() => setFilters({ status: "accrued", page: 1 })}
        filters={
          <>
            <Field label="Status" className="w-full sm:w-44">
              {(id) => (
                <Select id={id} value={filters.status ?? ""} onChange={(e) => setFilters({ ...filters, status: (e.target.value || undefined) as CommissionStatus | undefined, page: 1 })}>
                  <option value="">Semua status</option>
                  {COMMISSION_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {COMMISSION_STATUS_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Jenis" className="w-full sm:w-44">
              {(id) => (
                <Select id={id} value={filters.type ?? ""} onChange={(e) => setFilters({ ...filters, type: (e.target.value || undefined) as CommissionType | undefined, page: 1 })}>
                  <option value="">Semua jenis</option>
                  {COMMISSION_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {COMMISSION_TYPE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-end gap-2">
        {selectedRows.length > 0 && (
          <>
            {!oneRecipient && <p className="text-sm text-ink-muted">Pilih fee milik satu penerima untuk dibayar sekaligus.</p>}
            <Button disabled={!oneRecipient} onClick={() => setPaying(true)}>
              <HandCoins className="size-4" aria-hidden /> Bayar {selectedRows.length} terpilih
            </Button>
          </>
        )}
        <Button ref={addRef} variant="outline" onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden /> Catat fee
        </Button>
      </div>

      <DataTable
        label="Daftar fee dan cashback"
        columns={columns}
        rows={list.data?.rows}
        rowKey={(r) => r.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        density="compact"
        isSelected={(r) => selected.has(r.id)}
        // Daftar HP (kit) memberi latar primary-subtle tanpa menaikkan teks redup: ink-muted di sana di bawah 4,5:1
        rowClassName={(r) => (selected.has(r.id) ? "[&_.text-ink-muted]:text-ink-soft" : undefined)}
        empty={
          <EmptyState icon={<HandCoins className="size-8" aria-hidden />} title="Tidak ada fee">
            Fee PSB dan AE tercatat otomatis saat PSB divalidasi, atau catat manual.
          </EmptyState>
        }
        pagination={
          list.data && list.data.total > list.data.pageSize ? (
            <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPageChange={(page) => setFilters({ ...filters, page })} />
          ) : undefined
        }
      />

      {adding && <CommissionDialog onClose={() => closeAdding()} defaults={{ psb: cfg.psbFeePerInstall ?? 0, ae: cfg.aeFeePerClosing ?? 0, cashback: cfg.defaultCashback ?? 0 }} />}
      {paying && selectedRows.length > 0 && (
        <PayDialog
          rows={selectedRows}
          advanceOutstanding={advanceOutstanding}
          // Batal mempertahankan pilihan, jadi tombol "Bayar N terpilih" tetap ada untuk menerima fokus kembali
          onClose={closePaying}
          onPaid={() => {
            closePaying();
            setSelected(new Set());
          }}
          // Setelah dibayar tombol pembuka hilang bersama pilihannya: fokus ke "Catat fee"
          returnFocus={() => addRef.current}
        />
      )}
      {cancelling && (
        <ReasonDialog
          title="Batalkan fee"
          confirmLabel="Batalkan fee"
          loading={cancel.isPending}
          onClose={() => closeCancelling()}
          onConfirm={(reason) => cancel.mutate({ id: cancelling.id, reason })}
        >
          <p className="text-sm text-ink">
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
