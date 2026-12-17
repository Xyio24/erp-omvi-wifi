/** Tab Buku Kas: mutasi dengan saldo berjalan, filter, entri manual, detail, koreksi & tanda "perlu dicek". */
import { CASH_DIRECTION_LABELS, CASH_REF_TYPE_LABELS, cashRowLinkActions, categoryUsesStaff, formatDateId, todayLocal, type CashDirection } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ArrowLeftRight, BookOpen, Paperclip, Plus, Search, Undo2 } from "lucide-react";
import { useState } from "react";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Badge, Button, Checkbox, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { useDebounced } from "../../lib/use-debounced";
import {
  AccountSelect,
  AmountInput,
  categoriesQuery,
  CustomerPicker,
  DataTable,
  FINANCE_KEYS,
  ledgerDetailQuery,
  ledgerQuery,
  Money,
  Pager,
  ReasonDialog,
  StaffSelect,
  StatCard,
  Td,
  Th,
  useFinanceRole,
} from "./shared";
import { LinkRepaymentDialog, MakeAdvanceDialog } from "./ledger-links";
import type { LedgerFilters, LedgerRow } from "./types";

// ---------------------------------------------------------------------------
// Entri manual
// ---------------------------------------------------------------------------
function EntryDialog({ defaultAccountId, onClose, onCreated }: { defaultAccountId?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const categories = useQuery(categoriesQuery);
  const [form, setForm] = useState({
    accountId: defaultAccountId ?? "",
    direction: "out" as CashDirection,
    amount: 0,
    txDate: todayLocal(),
    categoryId: "",
    description: "",
    counterparty: "",
    staffId: "",
    customerId: "",
    customerLabel: "",
  });
  const usable = (categories.data ?? []).filter((c) => c.active && c.manualEntry && (c.direction === "both" || c.direction === form.direction));

  const save = useApiMutation({
    fn: () =>
      api<{ id: string }>("/finance/transactions", {
        method: "POST",
        body: {
          accountId: form.accountId,
          direction: form.direction,
          amount: form.amount,
          txDate: form.txDate,
          categoryId: form.categoryId,
          description: form.description,
          counterparty: form.counterparty,
          staffId: form.staffId || null,
          customerId: form.customerId || null,
        },
      }),
    invalidate: FINANCE_KEYS,
    success: "Transaksi dicatat. Anda bisa menambahkan bukti.",
    onSuccess: (r) => onCreated(r.id),
  });
  const valid = form.accountId && form.categoryId && form.amount > 0 && form.description.trim() && form.txDate;

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Catat transaksi kas"
      description="Pemasukan atau pengeluaran manual. Pembayaran pelanggan dicatat dari menu Kasir."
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
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <div className="inline-flex rounded-lg border border-slate-300 p-0.5 text-sm">
            {(["out", "in"] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setForm({ ...form, direction: d, categoryId: "" })}
                className={
                  form.direction === d
                    ? d === "in"
                      ? "rounded-md bg-green-600 px-4 py-1.5 font-medium text-white"
                      : "rounded-md bg-red-600 px-4 py-1.5 font-medium text-white"
                    : "rounded-md px-4 py-1.5 text-slate-600 hover:bg-slate-100"
                }
              >
                {d === "in" ? "Uang masuk" : "Uang keluar"}
              </button>
            ))}
          </div>
        </div>
        <Field label="Akun kas">{(id) => <AccountSelect id={id} value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />}</Field>
        <Field label="Tanggal">
          {(id) => <Input id={id} type="date" value={form.txDate} max={todayLocal()} onChange={(e) => setForm({ ...form, txDate: e.target.value })} />}
        </Field>
        <Field label="Nominal">{(id) => <AmountInput id={id} value={form.amount} onChange={(n) => setForm({ ...form, amount: n })} />}</Field>
        <Field label="Kategori">
          {(id) => (
            <Select id={id} value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
              <option value="">Pilih kategori…</option>
              {usable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Keterangan" className="sm:col-span-2">
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              maxLength={500}
              placeholder="mis. Beli kabel drop 500 m"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          )}
        </Field>
        <Field label="Pihak terkait" hint="Toko, penerima, atau pemberi (opsional)">
          {(id) => <Input id={id} value={form.counterparty} maxLength={120} onChange={(e) => setForm({ ...form, counterparty: e.target.value })} />}
        </Field>
        <Field label="Pegawai terkait" hint="Opsional">
          {(id) => <StaffSelect id={id} value={form.staffId} placeholder="Tanpa pegawai" onChange={(v) => setForm({ ...form, staffId: v })} />}
        </Field>
        <Field label="Pelanggan terkait" hint="Opsional" className="sm:col-span-2">
          {(id) => (
            <CustomerPicker id={id} value={form.customerId} label={form.customerLabel} onChange={(cid, label) => setForm({ ...form, customerId: cid, customerLabel: label })} />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------
function DetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useQuery(ledgerDetailQuery(id));
  const { isManager, canEnter } = useFinanceRole();
  const categories = useQuery(categoriesQuery);
  const [reversing, setReversing] = useState(false);
  const [editing, setEditing] = useState<{ description: string; counterparty: string; categoryId: string; staffId: string } | null>(null);
  const [linking, setLinking] = useState<"advance" | "repayment" | null>(null);

  const update = useApiMutation({
    fn: (body: object) => api(`/finance/transactions/${id}`, { method: "PATCH", body }),
    invalidate: FINANCE_KEYS,
    success: "Perubahan disimpan",
    onSuccess: () => setEditing(null),
  });
  const reverse = useApiMutation({
    fn: (reason: string) => api(`/finance/transactions/${id}/reverse`, { method: "POST", body: { reason } }),
    invalidate: FINANCE_KEYS,
    success: "Koreksi dicatat",
    onSuccess: () => {
      setReversing(false);
      onClose();
    },
  });
  const review = useApiMutation({
    fn: (needsReview: boolean) => api("/finance/transactions/review", { method: "POST", body: { ids: [id], needsReview } }),
    invalidate: FINANCE_KEYS,
    success: "Tanda diperbarui",
  });

  const row = detail.data;
  return (
    <Dialog open wide onClose={onClose} title="Detail transaksi kas">
      {detail.isPending ? (
        <LoadingBlock />
      ) : detail.isError ? (
        <ErrorBlock error={detail.error} />
      ) : (
        row && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className={row.direction === "in" ? "text-2xl font-semibold text-green-700" : "text-2xl font-semibold text-red-700"}>
                  {row.direction === "in" ? "+" : "−"} <Money amount={row.amount} />
                </p>
                <p className="text-sm text-slate-500">
                  {formatDateId(row.txDate)} · {row.accountName}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {row.needsReview && <Badge tone="amber">Perlu dicek</Badge>}
                {row.reversalOfId && <Badge tone="purple">Koreksi</Badge>}
                {row.reversedById && <Badge tone="slate">Sudah dikoreksi</Badge>}
                {row.transferGroupId && <Badge tone="blue">Transfer</Badge>}
                {row.refType && <Badge tone="brand">{CASH_REF_TYPE_LABELS[row.refType] ?? row.refType}</Badge>}
              </div>
            </div>

            {editing ? (
              <div className="grid gap-4">
                <Field label="Keterangan">{(fid) => <Textarea id={fid} rows={2} value={editing.description} maxLength={500} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />}</Field>
                <Field label="Pihak terkait">{(fid) => <Input id={fid} value={editing.counterparty} maxLength={120} onChange={(e) => setEditing({ ...editing, counterparty: e.target.value })} />}</Field>
                {row.lock.canEditClassification && (
                  <Field label="Kategori">
                    {(fid) => (
                      <Select id={fid} value={editing.categoryId} onChange={(e) => setEditing({ ...editing, categoryId: e.target.value })}>
                        <option value="">Tanpa kategori</option>
                        {(categories.data ?? [])
                          .filter((c) => (c.manualEntry || c.id === row.categoryId) && (c.direction === "both" || c.direction === row.direction))
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </Select>
                    )}
                  </Field>
                )}
                {row.lock.canEditClassification && categoryUsesStaff((categories.data ?? []).find((c) => c.id === editing.categoryId)?.systemKey) && (
                  <Field label="Pegawai" hint="Pegawai penerima fee/kasbon ini (opsional). Mengisi pegawai tidak menambah baris kas.">
                    {(fid) => <StaffSelect id={fid} value={editing.staffId} placeholder="Tanpa pegawai" onChange={(v) => setEditing({ ...editing, staffId: v })} />}
                  </Field>
                )}
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    loading={update.isPending}
                    disabled={!editing.description.trim()}
                    onClick={() =>
                      update.mutate({
                        description: editing.description,
                        counterparty: editing.counterparty,
                        ...(row.lock.canEditClassification && editing.categoryId && editing.categoryId !== row.categoryId ? { categoryId: editing.categoryId } : {}),
                        ...(row.lock.canEditClassification && editing.staffId !== (row.staffId ?? "") ? { staffId: editing.staffId || null } : {}),
                      })
                    }
                  >
                    Simpan
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                    Batal
                  </Button>
                </div>
              </div>
            ) : (
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-500">Keterangan</dt>
                  <dd className="whitespace-pre-wrap text-slate-900">{row.description}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Kategori</dt>
                  <dd>{row.categoryName ?? "Belum dikategorikan"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Pihak terkait</dt>
                  <dd>{row.counterparty ?? row.picLabel ?? "–"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Pegawai</dt>
                  <dd>{row.staffName ?? "–"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Pelanggan</dt>
                  <dd>{row.customerName ? `${row.customerCode} · ${row.customerName}` : "–"}</dd>
                </div>
                {row.transferPeerAccountName && (
                  <div>
                    <dt className="text-xs text-slate-500">{row.direction === "out" ? "Ke akun" : "Dari akun"}</dt>
                    <dd>{row.transferPeerAccountName}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-xs text-slate-500">Dicatat</dt>
                  <dd>
                    {new Date(row.createdAt).toLocaleString("id-ID")} {row.createdByName ? `oleh ${row.createdByName}` : ""}
                  </dd>
                </div>
                {row.link && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-slate-500">Tertaut</dt>
                    <dd>{row.link.label}</dd>
                  </div>
                )}
                {row.original && (
                  <div className="sm:col-span-2 rounded-md bg-purple-50 px-3 py-2 text-purple-800">
                    Koreksi atas: {row.original.description} ({formatDateId(row.original.txDate)})
                  </div>
                )}
                {row.reversal && (
                  <div className="sm:col-span-2 rounded-md bg-slate-100 px-3 py-2 text-slate-700">
                    Sudah dikoreksi pada {formatDateId(row.reversal.txDate)}: {row.reversal.description}
                  </div>
                )}
              </dl>
            )}

            {row.lock.reason && !row.lock.canReverse && <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">{row.lock.reason}</p>}

            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">Bukti</p>
              <AttachmentGallery ownerType="cash_transaction" ownerId={id} editable={canEnter} emptyText="Belum ada bukti (nota, bukti transfer)." />
            </div>

            {isManager && !editing && (
              <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                {row.lock.canEditText && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setEditing({ description: row.description, counterparty: row.counterparty ?? "", categoryId: row.categoryId ?? "", staffId: row.staffId ?? "" })}
                  >
                    Ubah keterangan
                  </Button>
                )}
                <Button size="sm" variant="outline" loading={review.isPending} onClick={() => review.mutate(!row.needsReview)}>
                  <AlertTriangle className="size-3.5" /> {row.needsReview ? "Hapus tanda perlu dicek" : "Tandai perlu dicek"}
                </Button>
                {cashRowLinkActions(row).makeAdvance && (
                  <Button size="sm" variant="outline" onClick={() => setLinking("advance")}>
                    Jadikan kasbon
                  </Button>
                )}
                {cashRowLinkActions(row).linkRepayment && (
                  <Button size="sm" variant="outline" onClick={() => setLinking("repayment")}>
                    Tautkan pengembalian
                  </Button>
                )}
                {row.lock.canReverse && (
                  <Button size="sm" variant="danger" onClick={() => setReversing(true)}>
                    <Undo2 className="size-3.5" /> Koreksi (balik)
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      )}
      {linking === "advance" && row && <MakeAdvanceDialog row={row} onClose={() => setLinking(null)} onDone={() => setLinking(null)} />}
      {linking === "repayment" && row && <LinkRepaymentDialog row={row} onClose={() => setLinking(null)} onDone={() => setLinking(null)} />}
      {reversing && row && (
        <ReasonDialog
          title="Koreksi transaksi"
          description="Dibuat baris pembalik; baris asli tidak dihapus dan saldo kembali benar."
          confirmLabel="Buat koreksi"
          loading={reverse.isPending}
          onClose={() => setReversing(false)}
          onConfirm={(reason) => reverse.mutate(reason)}
        >
          <p className="text-sm text-slate-600">
            {row.description} · <Money amount={row.amount} />
            {row.transferGroupId && " (kedua sisi transfer akan dibalik)"}
          </p>
        </ReasonDialog>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Tab
// ---------------------------------------------------------------------------
export function LedgerTab({ initialAccountId, initialReview }: { initialAccountId?: string; initialReview?: boolean }) {
  const { isManager, canEnter } = useFinanceRole();
  const [filters, setFilters] = useState<LedgerFilters>({
    accountId: initialAccountId,
    needsReview: initialReview ? "1" : undefined,
    page: 1,
    pageSize: 50,
  });
  const [qInput, setQInput] = useState("");
  const q = useDebounced(qInput.trim(), 400);
  const effective = { ...filters, q: q || undefined };
  const list = useQuery(ledgerQuery(effective));
  const categories = useQuery(categoriesQuery);
  const [entryOpen, setEntryOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const set = (patch: Partial<LedgerFilters>) => setFilters((f) => ({ ...f, ...patch, page: 1 }));
  const review = useApiMutation({
    fn: (needsReview: boolean) => api("/finance/transactions/review", { method: "POST", body: { ids: [...selected], needsReview } }),
    invalidate: FINANCE_KEYS,
    success: "Tanda diperbarui",
    onSuccess: () => setSelected(new Set()),
  });

  const rows = list.data?.rows ?? [];
  const toggle = (rid: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(rid)) n.delete(rid);
      else n.add(rid);
      return n;
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-44">
          <AccountSelect value={filters.accountId ?? ""} onChange={(v) => set({ accountId: v || undefined })} allLabel="Semua akun" includeInactive />
        </div>
        <Input type="date" className="w-[calc(50%-0.375rem)] sm:w-40" aria-label="Dari tanggal" value={filters.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} />
        <Input type="date" className="w-[calc(50%-0.375rem)] sm:w-40" aria-label="Sampai tanggal" value={filters.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} />
        <Select className="w-full sm:w-44" aria-label="Kategori" value={filters.categoryId ?? ""} onChange={(e) => set({ categoryId: e.target.value || undefined })}>
          <option value="">Semua kategori</option>
          <option value="none">Tanpa kategori</option>
          {(categories.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select className="w-full sm:w-36" aria-label="Arah" value={filters.direction ?? ""} onChange={(e) => set({ direction: (e.target.value || undefined) as CashDirection | undefined })}>
          <option value="">Masuk & keluar</option>
          <option value="in">{CASH_DIRECTION_LABELS.in}</option>
          <option value="out">{CASH_DIRECTION_LABELS.out}</option>
        </Select>
        <div className="relative w-full min-w-48 sm:w-auto sm:flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-8" aria-label="Cari transaksi" placeholder="Cari keterangan, pelanggan, pegawai…" value={qInput} onChange={(e) => setQInput(e.target.value)} />
        </div>
        <Checkbox label="Perlu dicek" checked={filters.needsReview === "1"} onChange={(e) => set({ needsReview: e.target.checked ? "1" : undefined })} />
        {canEnter && (
          <Button onClick={() => setEntryOpen(true)}>
            <Plus className="size-4" /> Catat transaksi
          </Button>
        )}
      </div>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            <StatCard label="Saldo awal periode" value={<Money amount={list.data.openingBalance} />} />
            <StatCard label="Masuk (hasil filter)" tone="in" value={<Money amount={list.data.totalIn} />} />
            <StatCard label="Keluar (hasil filter)" tone="out" value={<Money amount={list.data.totalOut} />} />
            <StatCard label="Saldo akhir" value={<Money amount={list.data.closingBalance} tone="auto" />} />
          </div>

          {isManager && selected.size > 0 && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm">
              <span>{selected.size} dipilih</span>
              <Button size="sm" variant="outline" loading={review.isPending} onClick={() => review.mutate(true)}>
                Tandai perlu dicek
              </Button>
              <Button size="sm" variant="outline" loading={review.isPending} onClick={() => review.mutate(false)}>
                Hapus tanda
              </Button>
            </div>
          )}

          {rows.length === 0 ? (
            <EmptyState icon={<BookOpen className="size-8" />} title="Tidak ada transaksi">
              Ubah filter atau catat transaksi baru.
            </EmptyState>
          ) : (
            <DataTable
              head={
                <tr>
                  {isManager && <Th className="w-8" />}
                  <Th>Tanggal</Th>
                  <Th>Keterangan</Th>
                  <Th>Kategori</Th>
                  {!filters.accountId && <Th>Akun</Th>}
                  <Th right>Masuk</Th>
                  <Th right>Keluar</Th>
                  <Th right>Saldo</Th>
                </tr>
              }
            >
              {rows.map((r) => (
                <LedgerLine key={r.id} row={r} showAccount={!filters.accountId} selectable={isManager} checked={selected.has(r.id)} onToggle={() => toggle(r.id)} onOpen={() => setDetailId(r.id)} />
              ))}
            </DataTable>
          )}
          <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(page) => setFilters((f) => ({ ...f, page }))} />
        </>
      )}

      {entryOpen && (
        <EntryDialog
          defaultAccountId={filters.accountId}
          onClose={() => setEntryOpen(false)}
          onCreated={(rid) => {
            setEntryOpen(false);
            setDetailId(rid);
          }}
        />
      )}
      {detailId && <DetailDialog id={detailId} onClose={() => setDetailId(null)} />}
    </div>
  );
}

function LedgerLine({
  row: r,
  showAccount,
  selectable,
  checked,
  onToggle,
  onOpen,
}: {
  row: LedgerRow;
  showAccount: boolean;
  selectable: boolean;
  checked: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const dim = Boolean(r.reversedById || r.reversalOfId);
  return (
    <tr className={dim ? "bg-slate-50/60 text-slate-500" : r.needsReview ? "bg-amber-50/50" : undefined}>
      {selectable && (
        <Td>
          <input type="checkbox" className="size-4 accent-brand-700" checked={checked} onChange={onToggle} aria-label="Pilih baris" />
        </Td>
      )}
      <Td className="whitespace-nowrap">{formatDateId(r.txDate)}</Td>
      <Td>
        <button type="button" className="text-left hover:underline" onClick={onOpen}>
          <span className="flex items-center gap-1.5">
            {r.transferGroupId ? (
              <ArrowLeftRight className="size-3.5 shrink-0 text-blue-600" />
            ) : r.direction === "in" ? (
              <ArrowDownLeft className="size-3.5 shrink-0 text-green-600" />
            ) : (
              <ArrowUpRight className="size-3.5 shrink-0 text-red-600" />
            )}
            <span className={r.reversedById ? "line-through" : undefined}>{r.description}</span>
            {r.attachmentCount > 0 && <Paperclip className="size-3.5 shrink-0 text-slate-400" aria-label="Ada bukti" />}
          </span>
        </button>
        <div className="mt-0.5 flex flex-wrap gap-1 text-xs text-slate-500">
          {r.customerName && <span>{r.customerName}</span>}
          {r.staffName && <span>· {r.staffName}</span>}
          {r.counterparty && <span>· {r.counterparty}</span>}
          {r.reversalOfId && <Badge tone="purple">koreksi</Badge>}
          {r.needsReview && <Badge tone="amber">perlu dicek</Badge>}
          {r.refType && r.refType !== "migration" && <Badge tone="brand">{CASH_REF_TYPE_LABELS[r.refType] ?? r.refType}</Badge>}
        </div>
      </Td>
      <Td className="text-slate-600">{r.categoryName ?? <span className="text-slate-400">–</span>}</Td>
      {showAccount && <Td className="whitespace-nowrap text-slate-600">{r.accountName}</Td>}
      <Td right>{r.direction === "in" ? <Money amount={r.amount} tone="in" /> : null}</Td>
      <Td right>{r.direction === "out" ? <Money amount={r.amount} tone="out" /> : null}</Td>
      <Td right className="font-medium">
        <Money amount={r.runningBalance} tone="auto" />
      </Td>
    </tr>
  );
}
