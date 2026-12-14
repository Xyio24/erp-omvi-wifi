/** Tab Kasbon: pinjaman pegawai, pengembalian (tunai atau potong fee), sisa per pegawai. Hanya admin ke atas. */
import { ADVANCE_STATUS_LABELS, ADVANCE_STATUSES, formatDateId, REPAYMENT_METHOD_LABELS, todayLocal, type AdvanceStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { PiggyBank, Plus } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import {
  AccountSelect,
  AmountInput,
  advanceDetailQuery,
  advancesOutstandingQuery,
  advancesQuery,
  DataTable,
  FINANCE_KEYS,
  Money,
  Pager,
  ReasonDialog,
  StaffSelect,
  Td,
  Th,
} from "./shared";

const STATUS_TONE = { open: "amber", settled: "green", cancelled: "slate" } as const;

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
            Simpan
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
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Masuk ke akun">{(id) => <AccountSelect id={id} value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />}</Field>
        <Field label="Nominal" hint={`Sisa kasbon Rp${new Intl.NumberFormat("id-ID").format(outstanding)}`}>
          {(id) => <AmountInput id={id} value={form.amount} onChange={(n) => setForm({ ...form, amount: n })} />}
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
  const [cancelling, setCancelling] = useState(false);
  const [voiding, setVoiding] = useState<string | null>(null);
  const cancel = useApiMutation({
    fn: (reason: string) => api(`/finance/advances/${id}/cancel`, { method: "POST", body: { reason } }),
    invalidate: FINANCE_KEYS,
    success: "Kasbon dibatalkan",
    onSuccess: () => setCancelling(false),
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
        <LoadingBlock />
      ) : detail.isError ? (
        <ErrorBlock error={detail.error} />
      ) : (
        a && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-sm text-slate-500">
                  {formatDateId(a.advanceDate)} · {a.accountName ?? "tanpa akun"}
                </p>
                <p className="mt-0.5 text-sm text-slate-800">{a.description}</p>
              </div>
              <Badge tone={STATUS_TONE[a.status]}>{ADVANCE_STATUS_LABELS[a.status]}</Badge>
            </div>
            <div className="grid grid-cols-3 gap-3 text-sm">
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <p className="text-xs text-slate-500">Kasbon</p>
                <Money amount={a.amount} className="font-semibold" />
              </div>
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <p className="text-xs text-slate-500">Sudah kembali</p>
                <Money amount={a.repaid} className="font-semibold" tone="in" />
              </div>
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <p className="text-xs text-slate-500">Sisa</p>
                <Money amount={a.outstanding} className="font-semibold" />
              </div>
            </div>
            {a.cancelReason && <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">Dibatalkan: {a.cancelReason}</p>}

            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">Pengembalian</p>
              {a.repayments.length === 0 ? (
                <p className="text-sm text-slate-500">Belum ada pengembalian.</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
                  {a.repayments.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                      <span className={r.voidedAt ? "text-slate-400 line-through" : undefined}>
                        {formatDateId(r.repaymentDate)} · {REPAYMENT_METHOD_LABELS[r.method]}
                        {r.accountName ? ` · ${r.accountName}` : ""}
                      </span>
                      {r.voidedAt && <Badge tone="slate">dibatalkan</Badge>}
                      <span className="flex-1" />
                      <Money amount={r.amount} />
                      {!r.voidedAt && r.method === "cash" && a.status !== "cancelled" && (
                        <Button size="sm" variant="ghost" onClick={() => setVoiding(r.id)}>
                          Batalkan
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {a.status === "open" && (
              <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                <Button size="sm" onClick={() => setRepaying(true)}>
                  Catat pengembalian
                </Button>
                <Button size="sm" variant="outline" onClick={() => setCancelling(true)}>
                  Batalkan kasbon
                </Button>
              </div>
            )}
            {a.status === "settled" && <p className="text-xs text-slate-500">Kasbon lunas. Batalkan pengembalian bila ada kesalahan.</p>}
          </div>
        )
      )}
      {repaying && a && <RepayDialog advanceId={id} outstanding={a.outstanding} onClose={() => setRepaying(false)} />}
      {cancelling && (
        <ReasonDialog
          title="Batalkan kasbon"
          description="Uang kas yang keluar dibalik. Hanya bisa bila belum ada pengembalian."
          confirmLabel="Batalkan kasbon"
          loading={cancel.isPending}
          onClose={() => setCancelling(false)}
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
  const [detailId, setDetailId] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {(outstanding.data ?? []).length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700">Sisa kasbon per pegawai</p>
          <div className="flex flex-wrap gap-2 text-sm">
            {outstanding.data!.map((o) => (
              <button
                key={o.staffId}
                type="button"
                onClick={() => setFilters({ staffId: o.staffId, status: "open", page: 1 })}
                className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-900 hover:bg-amber-100"
              >
                {o.staffName}: <Money amount={o.outstanding} className="font-semibold" /> ({o.count} kasbon)
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="w-48">
          <StaffSelect value={filters.staffId ?? ""} placeholder="Semua pegawai" onChange={(v) => setFilters({ ...filters, staffId: v || undefined, page: 1 })} />
        </div>
        <Select className="w-44" aria-label="Status" value={filters.status ?? ""} onChange={(e) => setFilters({ ...filters, status: (e.target.value || undefined) as AdvanceStatus | undefined, page: 1 })}>
          <option value="">Semua status</option>
          {ADVANCE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ADVANCE_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
        <div className="flex-1" />
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Kasbon baru
        </Button>
      </div>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.rows.length === 0 ? (
        <EmptyState icon={<PiggyBank className="size-8" />} title="Belum ada kasbon" />
      ) : (
        <>
          <DataTable
            head={
              <tr>
                <Th>Tanggal</Th>
                <Th>Pegawai</Th>
                <Th>Keterangan</Th>
                <Th>Status</Th>
                <Th right>Kasbon</Th>
                <Th right>Sisa</Th>
              </tr>
            }
          >
            {list.data.rows.map((a) => (
              <tr key={a.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setDetailId(a.id)}>
                <Td className="whitespace-nowrap">{formatDateId(a.advanceDate)}</Td>
                <Td className="font-medium">{a.staffName}</Td>
                <Td className="text-slate-600">{a.description}</Td>
                <Td>
                  <Badge tone={STATUS_TONE[a.status]}>{ADVANCE_STATUS_LABELS[a.status]}</Badge>
                </Td>
                <Td right>
                  <Money amount={a.amount} />
                </Td>
                <Td right>
                  <Money amount={a.outstanding} className="font-medium" />
                </Td>
              </tr>
            ))}
          </DataTable>
          <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(page) => setFilters({ ...filters, page })} />
        </>
      )}
      {adding && <AdvanceDialog onClose={() => setAdding(false)} />}
      {detailId && <AdvanceDetailDialog id={detailId} onClose={() => setDetailId(null)} />}
    </div>
  );
}
