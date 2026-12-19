/** Tab Kasbon: pinjaman pegawai, pengembalian (tunai atau potong fee), sisa per pegawai. Hanya admin ke atas. */
import { ADVANCE_STATUS_LABELS, ADVANCE_STATUSES, formatDateId, REPAYMENT_METHOD_LABELS, todayLocal, type AdvanceStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { PiggyBank, Plus } from "lucide-react";
import { useRef, useState } from "react";
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  Field,
  FilterBar,
  Input,
  LoadingState,
  Pagination,
  Select,
  StatusTag,
  STRETCHED_LINK,
  Textarea,
  type Column,
} from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { StatusMeta } from "../../lib/status";
import { cn } from "../../lib/utils";
import { ADVANCE_STATUS } from "./model";
import { AccountSelect, AmountInput, advanceDetailQuery, advancesOutstandingQuery, advancesQuery, FINANCE_KEYS, Money, ReasonDialog, StaffSelect } from "./shared";
import type { AdvanceRow } from "./types";

const RUPIAH = new Intl.NumberFormat("id-ID");
const REPAYMENT_VOIDED: StatusMeta = { label: "Dibatalkan", family: "neutral" };

function AdvanceDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ staffId: "", accountId: "", amount: 0, advanceDate: todayLocal(), description: "" });
  const save = useApiMutation({
    fn: () => api("/finance/advances", { method: "POST", body: form }),
    invalidate: FINANCE_KEYS,
    success: "Kasbon dicatat (uang kas keluar)",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Kasbon baru"
      description="Uang keluar dari akun kas dan dicatat sebagai piutang pegawai (bukan biaya)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.staffId || !form.accountId || form.amount <= 0 || !form.description.trim()} onClick={() => save.mutate(undefined)}>
            Simpan kasbon
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Pegawai">{(id) => <StaffSelect id={id} value={form.staffId} onChange={(v) => setForm({ ...form, staffId: v })} />}</Field>
        <Field label="Diambil dari akun">{(id) => <AccountSelect id={id} value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />}</Field>
        <Field label="Nominal">{(id) => <AmountInput id={id} value={form.amount} onChange={(n) => setForm({ ...form, amount: n })} />}</Field>
        <Field label="Tanggal">{(id) => <Input id={id} type="date" max={todayLocal()} value={form.advanceDate} onChange={(e) => setForm({ ...form, advanceDate: e.target.value })} />}</Field>
        <Field label="Keterangan" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
        </Field>
      </div>
    </Dialog>
  );
}

function RepayDialog({ advanceId, outstanding, onClose }: { advanceId: string; outstanding: number; onClose: () => void }) {
  const [form, setForm] = useState({ accountId: "", amount: outstanding, repaymentDate: todayLocal(), notes: "" });
  const save = useApiMutation({
    fn: () => api(`/finance/advances/${advanceId}/repayments`, { method: "POST", body: form }),
    invalidate: FINANCE_KEYS,
    success: "Pengembalian dicatat",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Pengembalian kasbon"
      description="Uang masuk ke akun kas. Untuk memotong dari fee, gunakan tab Fee & Cashback saat membayar fee."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.accountId || form.amount <= 0 || form.amount > outstanding} onClick={() => save.mutate(undefined)}>
            Simpan pengembalian
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Masuk ke akun">{(id) => <AccountSelect id={id} value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />}</Field>
        <Field label="Nominal" hint={`Sisa kasbon Rp ${RUPIAH.format(outstanding)}`}>
          {(id, describedBy) => <AmountInput id={id} describedBy={describedBy} value={form.amount} onChange={(n) => setForm({ ...form, amount: n })} />}
        </Field>
        <Field label="Tanggal">{(id) => <Input id={id} type="date" max={todayLocal()} value={form.repaymentDate} onChange={(e) => setForm({ ...form, repaymentDate: e.target.value })} />}</Field>
        <Field label="Catatan">{(id) => <Input id={id} maxLength={500} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function AdvanceDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useQuery(advanceDetailQuery(id));
  const [repaying, setRepaying] = useState(false);
  const closeRepaying = () => setRepaying(false);
  const [cancelling, setCancelling] = useState(false);
  const closeCancelling = () => setCancelling(false);
  const [voiding, setVoiding] = useState<string | null>(null);
  const repayRef = useRef<HTMLButtonElement>(null);
  const cancel = useApiMutation({
    fn: (reason: string) => api(`/finance/advances/${id}/cancel`, { method: "POST", body: { reason } }),
    invalidate: FINANCE_KEYS,
    success: "Kasbon dibatalkan",
    onSuccess: () => closeCancelling(),
  });
  const voidRepayment = useApiMutation({
    fn: (v: { repaymentId: string; reason: string }) => api(`/finance/advances/repayments/${v.repaymentId}/void`, { method: "POST", body: { reason: v.reason } }),
    invalidate: FINANCE_KEYS,
    success: "Pengembalian dibatalkan",
    onSuccess: () => setVoiding(null),
  });
  const a = detail.data;
  return (
    <Dialog open wide onClose={onClose} title={a ? `Kasbon ${a.staffName}` : "Kasbon"}>
      {detail.isPending ? (
        <LoadingState label="Memuat kasbon…" />
      ) : detail.isError ? (
        <ErrorBlock error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        a && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm text-ink-muted">
                  {formatDateId(a.advanceDate)} · {a.accountName ?? "tanpa akun"}
                </p>
                <p className="mt-0.5 text-base text-ink">{a.description}</p>
              </div>
              <StatusTag map={ADVANCE_STATUS} value={a.status} />
            </div>
            <dl className="flex flex-wrap gap-x-10 gap-y-3">
              <div>
                <dt className="text-xs font-medium text-ink-muted">Sisa</dt>
                <dd className="text-display text-ink tabular-nums">
                  <Money amount={a.outstanding} />
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-ink-muted">Kasbon</dt>
                <dd className="mt-1 text-xl font-semibold text-ink tabular-nums">
                  <Money amount={a.amount} />
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-ink-muted">Sudah kembali</dt>
                <dd className="mt-1 text-xl font-semibold text-ink tabular-nums">
                  <Money amount={a.repaid} />
                </dd>
              </div>
            </dl>
            {a.cancelReason && <p className="rounded-control bg-surface-sunken px-3 py-2 text-sm text-ink">Dibatalkan: {a.cancelReason}</p>}

            <section aria-labelledby={`pengembalian-${id}`}>
              <h3 id={`pengembalian-${id}`} tabIndex={-1} className="mb-2 text-sm font-semibold text-ink">
                Pengembalian
              </h3>
              {a.repayments.length === 0 ? (
                <p className="text-sm text-ink-muted">Belum ada pengembalian.</p>
              ) : (
                <ul className="divide-y divide-outline rounded-control border border-outline text-sm">
                  {a.repayments.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-ink">
                      {/* Dibatalkan: dicoret DAN diberi label, bukan hanya abu-abu */}
                      <span className={r.voidedAt ? "line-through" : undefined}>
                        {formatDateId(r.repaymentDate)} · {REPAYMENT_METHOD_LABELS[r.method]}
                        {r.accountName ? ` · ${r.accountName}` : ""}
                      </span>
                      {r.voidedAt && <StatusTag meta={REPAYMENT_VOIDED} />}
                      <span className="flex-1" />
                      <Money amount={r.amount} className={r.voidedAt ? "line-through" : undefined} />
                      {!r.voidedAt && r.method === "cash" && a.status !== "cancelled" && (
                        <Button size="sm" variant="ghost" aria-label={`Batalkan pengembalian ${formatDateId(r.repaymentDate)}`} onClick={() => setVoiding(r.id)}>
                          Batalkan
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {a.status === "open" && (
              <div className="flex flex-wrap gap-2 border-t border-outline pt-4">
                <Button ref={repayRef} size="sm" onClick={() => setRepaying(true)}>
                  Catat pengembalian
                </Button>
                <Button size="sm" variant="outline" onClick={() => setCancelling(true)}>
                  Batalkan kasbon
                </Button>
              </div>
            )}
            {a.status === "settled" && <p className="text-sm text-ink-muted">Kasbon lunas. Batalkan pengembalian bila ada kesalahan.</p>}
          </div>
        )
      )}
      {repaying && a && <RepayDialog advanceId={id} outstanding={a.outstanding} onClose={() => closeRepaying()} />}
      {cancelling && (
        <ReasonDialog
          title="Batalkan kasbon"
          description="Uang kas yang keluar dibalik. Hanya bisa bila belum ada pengembalian."
          confirmLabel="Batalkan kasbon"
          loading={cancel.isPending}
          onClose={() => closeCancelling()}
          onConfirm={(reason) => cancel.mutate(reason)}
        />
      )}
      {voiding && (
        <ReasonDialog
          title="Batalkan pengembalian"
          description="Uang kas yang masuk dibalik dan kasbon kembali terbuka."
          confirmLabel="Batalkan pengembalian"
          loading={voidRepayment.isPending}
          onClose={() => setVoiding(null)}
          onConfirm={(reason) => voidRepayment.mutate({ repaymentId: voiding, reason })}
          // Tombol Batalkan di baris itu hilang setelah dibatalkan: fokus ke "Catat pengembalian" atau judul Pengembalian
          returnFocus={() => repayRef.current ?? document.getElementById(`pengembalian-${id}`)}
        />
      )}
    </Dialog>
  );
}

export function AdvancesTab() {
  const [filters, setFilters] = useState<{ staffId?: string; status?: AdvanceStatus; page: number }>({ page: 1 });
  const list = useQuery(advancesQuery({ ...filters, pageSize: 50 }));
  const outstanding = useQuery(advancesOutstandingQuery);
  const [adding, setAdding] = useState(false);
  const closeAdding = () => setAdding(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const activeCount = [filters.staffId, filters.status].filter(Boolean).length;

  const columns: Column<AdvanceRow>[] = [
    { key: "date", header: "Tanggal", mobile: "meta", className: "whitespace-nowrap", cell: (a) => formatDateId(a.advanceDate) },
    {
      key: "staff",
      header: "Pegawai",
      mobile: "title",
      cell: (a) => (
        // Seluruh baris bisa diklik lewat tombol yang direntangkan (bisa juga lewat Tab + Enter)
        <button type="button" className={cn("text-left font-medium text-ink hover:underline pointer-coarse:min-h-11", STRETCHED_LINK)} onClick={() => setDetailId(a.id)}>
          {a.staffName}
          <span className="sr-only">, buka detail kasbon</span>
        </button>
      ),
    },
    { key: "desc", header: "Keterangan", mobile: "meta", cell: (a) => a.description },
    { key: "status", header: "Status", mobile: "meta", cell: (a) => <StatusTag map={ADVANCE_STATUS} value={a.status} /> },
    { key: "amount", header: "Kasbon", numeric: true, mobile: "meta", cell: (a) => <Money amount={a.amount} /> },
    {
      key: "outstanding",
      header: "Sisa",
      numeric: true,
      mobile: "title",
      cell: (a) => (
        <span className="font-medium">
          <span className="font-normal md:hidden">Sisa </span>
          <Money amount={a.outstanding} />
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      {outstanding.isError ? (
        <ErrorBlock error={outstanding.error} onRetry={() => void outstanding.refetch()} />
      ) : (
        (outstanding.data ?? []).length > 0 && (
          <section aria-labelledby="kasbon-sisa">
            <h2 id="kasbon-sisa" className="mb-2 text-sm font-semibold text-ink">
              Sisa kasbon per pegawai
            </h2>
            <FactList
              className="max-w-xl"
              facts={outstanding.data!.map((o) => ({
                label: (
                  <button
                    type="button"
                    aria-pressed={filters.staffId === o.staffId && filters.status === "open"}
                    onClick={() => setFilters({ staffId: o.staffId, status: "open", page: 1 })}
                    className="text-left font-medium text-primary-ink underline underline-offset-2 aria-pressed:no-underline pointer-coarse:min-h-11"
                  >
                    {o.staffName} ({o.count} kasbon)
                  </button>
                ),
                value: <Money amount={o.outstanding} className="font-semibold" />,
              }))}
            />
          </section>
        )
      )}

      <FilterBar
        activeCount={activeCount}
        resultCount={list.data ? `${RUPIAH.format(list.data.total)} kasbon` : undefined}
        onClear={() => setFilters({ page: 1 })}
        filters={
          <>
            <Field label="Pegawai" className="w-full sm:w-48">
              {(id) => <StaffSelect id={id} value={filters.staffId ?? ""} placeholder="Semua pegawai" onChange={(v) => setFilters({ ...filters, staffId: v || undefined, page: 1 })} />}
            </Field>
            <Field label="Status" className="w-full sm:w-44">
              {(id) => (
                <Select id={id} value={filters.status ?? ""} onChange={(e) => setFilters({ ...filters, status: (e.target.value || undefined) as AdvanceStatus | undefined, page: 1 })}>
                  <option value="">Semua status</option>
                  {ADVANCE_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {ADVANCE_STATUS_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </>
        }
      />

      <div className="flex justify-end">
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden /> Kasbon baru
        </Button>
      </div>

      <DataTable
        label="Daftar kasbon"
        columns={columns}
        rows={list.data?.rows}
        rowKey={(a) => a.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        density="compact"
        interactiveRows
        empty={
          <EmptyState icon={<PiggyBank className="size-8" aria-hidden />} title={activeCount > 0 ? "Tidak ada kasbon yang cocok" : "Belum ada kasbon"} onClearFilter={activeCount > 0 ? () => setFilters({ page: 1 }) : undefined}>
            {activeCount > 0 ? "Ubah atau hapus filter untuk melihat kasbon lain." : "Pinjaman pegawai dicatat di sini beserta pengembaliannya."}
          </EmptyState>
        }
        pagination={
          list.data && list.data.total > list.data.pageSize ? (
            <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPageChange={(page) => setFilters({ ...filters, page })} />
          ) : undefined
        }
      />
      {adding && <AdvanceDialog onClose={() => closeAdding()} />}
      {detailId && <AdvanceDetailDialog id={detailId} onClose={() => setDetailId(null)} />}
    </div>
  );
}
