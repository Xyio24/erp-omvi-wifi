/**
 * Tab Buku Kas: mutasi dengan saldo berjalan, filter, entri manual, detail, koreksi & tanda "perlu dicek".
 * Tata letak Ledger (rencana 6): titik fokus = saldo akhir (32px) di ujung satu persamaan
 * "saldo awal + masuk − keluar = saldo akhir"; tabel padat 40px; baris yang perlu dicek diberi tint DAN label.
 */
import { CASH_DIRECTION_LABELS, CASH_REF_TYPE_LABELS, cashRowLinkActions, categoryUsesStaff, formatDateId, todayLocal, type CashDirection } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Paperclip, Plus, TriangleAlert, Undo2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  Field,
  FilterBar,
  FilteredEmptyState,
  focusWhenLost,
  Input,
  LoadingState,
  Pagination,
  QuerySelect,
  SegmentedControl,
  Select,
  STRETCHED_LINK,
  StatusTag,
  Textarea,
  type Column,
} from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { LEDGER_FLAG } from "../../lib/status";
import { useDebounced } from "../../lib/use-debounced";
import { cn } from "../../lib/utils";
import { LinkRepaymentDialog, MakeAdvanceDialog } from "./ledger-links";
import { activeLedgerFilterCount, isNarrowed, ledgerBalance } from "./model";
import { AccountSelect, AmountInput, categoriesQuery, CustomerPicker, FINANCE_KEYS, ledgerDetailQuery, ledgerQuery, Money, ReasonDialog, StaffSelect, useFinanceRole } from "./shared";
import type { LedgerFilters, LedgerList, LedgerRow } from "./types";

const DIRECTION_OPTIONS = [
  { value: "out" as const, label: "Uang keluar" },
  { value: "in" as const, label: "Uang masuk" },
];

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
  const usable = categories.data?.filter((c) => c.active && c.manualEntry && (c.direction === "both" || c.direction === form.direction));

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
            Simpan transaksi
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          {/* Arah dengan tombol aria-pressed; terpilih ditandai bentuk dan tebal, bukan hijau/merah */}
          <SegmentedControl label="Arah transaksi" options={DIRECTION_OPTIONS} value={form.direction} onChange={(d) => setForm({ ...form, direction: d, categoryId: "" })} />
        </div>
        <Field label="Akun kas">{(id) => <AccountSelect id={id} value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />}</Field>
        <Field label="Tanggal">
          {(id) => <Input id={id} type="date" value={form.txDate} max={todayLocal()} onChange={(e) => setForm({ ...form, txDate: e.target.value })} />}
        </Field>
        <Field label="Nominal">{(id) => <AmountInput id={id} value={form.amount} onChange={(n) => setForm({ ...form, amount: n })} />}</Field>
        <Field label="Kategori">
          {(id) => (
            <QuerySelect
              id={id}
              query={{ data: usable, error: categories.error, isPending: categories.isPending, isError: categories.isError, refetch: categories.refetch }}
              placeholder="Pilih kategori"
              emptyLabel={`Belum ada kategori ${form.direction === "in" ? "pemasukan" : "pengeluaran"}`}
              optionValue={(c) => c.id}
              optionLabel={(c) => c.name}
              value={form.categoryId}
              onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
            />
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
        <Field label="Pihak terkait (opsional)" hint="Toko, penerima, atau pemberi">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={form.counterparty} maxLength={120} onChange={(e) => setForm({ ...form, counterparty: e.target.value })} />}
        </Field>
        <Field label="Pegawai terkait (opsional)">
          {(id) => <StaffSelect id={id} value={form.staffId} placeholder="Tanpa pegawai" onChange={(v) => setForm({ ...form, staffId: v })} />}
        </Field>
        <Field label="Pelanggan terkait (opsional)" className="sm:col-span-2">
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
function sourceLabel(row: LedgerRow): string | null {
  const parts = [row.transferGroupId ? "Transfer antar akun" : null, row.refType ? (CASH_REF_TYPE_LABELS[row.refType] ?? row.refType) : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function DetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useQuery(ledgerDetailQuery(id));
  const { isManager, canEnter } = useFinanceRole();
  const categories = useQuery(categoriesQuery);
  const [reversing, setReversing] = useState(false);
  const closeReversing = () => setReversing(false);
  const [editing, setEditing] = useState<{ description: string; counterparty: string; categoryId: string; staffId: string } | null>(null);
  const [linking, setLinking] = useState<"advance" | "repayment" | null>(null);
  // Mode ubah mengganti tombolnya sendiri: setelah Batal atau simpan, fokus kembali ke "Ubah keterangan"
  const editRef = useRef<HTMLButtonElement>(null);
  const stopEditing = () => {
    setEditing(null);
    focusWhenLost(() => editRef.current);
  };

  const update = useApiMutation({
    fn: (body: object) => api(`/finance/transactions/${id}`, { method: "PATCH", body }),
    invalidate: FINANCE_KEYS,
    success: "Perubahan disimpan",
    onSuccess: stopEditing,
  });
  const reverse = useApiMutation({
    fn: (reason: string) => api(`/finance/transactions/${id}/reverse`, { method: "POST", body: { reason } }),
    invalidate: FINANCE_KEYS,
    success: "Koreksi dicatat",
    onSuccess: () => {
      closeReversing();
      onClose();
    },
  });
  const review = useApiMutation({
    fn: (needsReview: boolean) => api("/finance/transactions/review", { method: "POST", body: { ids: [id], needsReview } }),
    invalidate: FINANCE_KEYS,
    success: "Tanda diperbarui",
  });

  const row = detail.data;
  const editCategories = categories.data?.filter((c) => row && (c.manualEntry || c.id === row.categoryId) && (c.direction === "both" || c.direction === row.direction));
  return (
    <Dialog open wide onClose={onClose} title="Detail transaksi kas" dismissOnBackdrop={!editing}>
      {detail.isPending ? (
        <LoadingState label="Memuat transaksi…" />
      ) : detail.isError ? (
        <ErrorBlock error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        row && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-ink-muted">{CASH_DIRECTION_LABELS[row.direction]}</p>
                <p className={cn("text-display text-ink", row.reversedById && "line-through")}>
                  <Money amount={row.amount} tone={row.direction} signed />
                </p>
                <p className="mt-1 text-sm text-ink-muted">
                  {formatDateId(row.txDate)} · {row.accountName}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {row.needsReview && <StatusTag meta={LEDGER_FLAG.review} />}
                {row.reversalOfId && <StatusTag meta={LEDGER_FLAG.correction} />}
                {row.reversedById && <StatusTag meta={LEDGER_FLAG.corrected} />}
              </div>
            </div>

            {editing ? (
              <div className="grid gap-4">
                <Field label="Keterangan">
                  {/* Dialog sudah terbuka saat mode ubah muncul, jadi autoFocus berlaku: fokus tidak jatuh ke <body> */}
                  {(fid) => <Textarea id={fid} rows={2} value={editing.description} maxLength={500} autoFocus onChange={(e) => setEditing({ ...editing, description: e.target.value })} />}
                </Field>
                <Field label="Pihak terkait">{(fid) => <Input id={fid} value={editing.counterparty} maxLength={120} onChange={(e) => setEditing({ ...editing, counterparty: e.target.value })} />}</Field>
                {row.lock.canEditClassification && (
                  <Field label="Kategori">
                    {(fid) => (
                      <QuerySelect
                        id={fid}
                        query={{ data: editCategories, error: categories.error, isPending: categories.isPending, isError: categories.isError, refetch: categories.refetch }}
                        placeholder="Tanpa kategori"
                        optionValue={(c) => c.id}
                        optionLabel={(c) => c.name}
                        value={editing.categoryId}
                        onChange={(e) => setEditing({ ...editing, categoryId: e.target.value })}
                      />
                    )}
                  </Field>
                )}
                {row.lock.canEditClassification && categoryUsesStaff((categories.data ?? []).find((c) => c.id === editing.categoryId)?.systemKey) && (
                  <Field label="Pegawai (opsional)" hint="Pegawai penerima fee atau kasbon ini. Mengisi pegawai tidak menambah baris kas.">
                    {(fid) => <StaffSelect id={fid} value={editing.staffId} placeholder="Tanpa pegawai" onChange={(v) => setEditing({ ...editing, staffId: v })} />}
                  </Field>
                )}
                <div className="flex flex-wrap gap-2">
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
                    Simpan perubahan
                  </Button>
                  <Button size="sm" variant="outline" onClick={stopEditing}>
                    Batal
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-base whitespace-pre-wrap text-ink">{row.description}</p>
                <FactList
                  layout="stack"
                  facts={[
                    { label: "Kategori", value: row.categoryName ?? "Belum dikategorikan" },
                    { label: "Pihak terkait", value: row.counterparty ?? row.picLabel },
                    { label: "Pegawai", value: row.staffName },
                    { label: "Pelanggan", value: row.customerName ? `${row.customerCode} · ${row.customerName}` : null },
                    ...(row.transferPeerAccountName ? [{ label: row.direction === "out" ? "Ke akun" : "Dari akun", value: row.transferPeerAccountName }] : []),
                    ...(sourceLabel(row) ? [{ label: "Sumber", value: sourceLabel(row) }] : []),
                    { label: "Dicatat", value: `${new Date(row.createdAt).toLocaleString("id-ID")}${row.createdByName ? ` oleh ${row.createdByName}` : ""}` },
                    ...(row.link ? [{ label: "Tertaut", value: row.link.label }] : []),
                  ]}
                />
                {row.original && (
                  <p className="rounded-control bg-surface-sunken px-3 py-2 text-sm text-ink">
                    Koreksi atas: {row.original.description} ({formatDateId(row.original.txDate)})
                  </p>
                )}
                {row.reversal && (
                  <p className="rounded-control bg-surface-sunken px-3 py-2 text-sm text-ink">
                    Sudah dikoreksi pada {formatDateId(row.reversal.txDate)}: {row.reversal.description}
                  </p>
                )}
              </>
            )}

            {row.lock.reason && !row.lock.canReverse && <p className="rounded-control bg-surface-raised px-3 py-2 text-sm text-ink-muted">{row.lock.reason}</p>}

            <section aria-labelledby={`bukti-${id}`}>
              <h3 id={`bukti-${id}`} className="mb-2 text-sm font-semibold text-ink">
                Bukti
              </h3>
              <AttachmentGallery ownerType="cash_transaction" ownerId={id} editable={canEnter} emptyText="Belum ada bukti (nota, bukti transfer)." />
            </section>

            {isManager && !editing && (
              <div className="flex flex-wrap gap-2 border-t border-outline pt-4">
                {row.lock.canEditText && (
                  <Button
                    ref={editRef}
                    size="sm"
                    variant="outline"
                    onClick={() => setEditing({ description: row.description, counterparty: row.counterparty ?? "", categoryId: row.categoryId ?? "", staffId: row.staffId ?? "" })}
                  >
                    Ubah keterangan
                  </Button>
                )}
                <Button size="sm" variant="outline" loading={review.isPending} onClick={() => review.mutate(!row.needsReview)}>
                  <TriangleAlert className="size-4" aria-hidden /> {row.needsReview ? "Hapus tanda perlu dicek" : "Tandai perlu dicek"}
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
                    <Undo2 className="size-4" aria-hidden /> Koreksi (balik)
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
          onClose={() => closeReversing()}
          onConfirm={(reason) => reverse.mutate(reason)}
        >
          <p className="text-sm text-ink">
            {row.description} · <Money amount={row.amount} tone={row.direction} signed />
            {row.transferGroupId && " (kedua sisi transfer akan dibalik)"}
          </p>
        </ReasonDialog>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Persamaan saldo (titik fokus)
// ---------------------------------------------------------------------------
/**
 * Di HP suku disusun dua kolom (lebar tetap, tidak bergantung panjang angka; tiga kolom di 360px menyisakan 80px per
 * angka jutaan sehingga operator menempel ke digit) dan saldo akhir satu baris penuh; dari sm ke atas satu baris
 * mengalir. Bentuknya sama saat memuat dan sesudahnya (tanpa CLS).
 */
function Term({ label, children, op }: { label: string; children: ReactNode; op?: string }) {
  return (
    <div className="flex min-w-0 items-end gap-2 sm:gap-3">
      {op && (
        <span aria-hidden className="pb-0.5 text-base text-ink-muted sm:text-xl">
          {op}
        </span>
      )}
      <div className="min-w-0">
        <p className="text-xs font-medium text-ink-muted">{label}</p>
        <p className="mt-0.5 text-base font-semibold text-ink tabular-nums [overflow-wrap:anywhere] sm:text-xl">{children}</p>
      </div>
    </div>
  );
}

const EQUATION_ROW = "grid grid-cols-2 items-end gap-x-3 gap-y-3 sm:flex sm:flex-wrap";

/**
 * Saat memuat, bentuk yang sama digambar dengan angka contoh tak terlihat (lebar nominal jutaan) supaya
 * tata letak tidak bergeser ketika angka asli datang (CLS).
 */
function LedgerEquation({ list, narrowed }: { list: LedgerList | undefined; narrowed: boolean }) {
  const b = list ? ledgerBalance(list, narrowed) : ({ kind: narrowed ? "filtered" : "equation", opening: 0, totalIn: 0, totalOut: 0, closing: 0 } as const);
  const loading = !list;
  const money = (n: number, tone: "auto" | undefined = "auto") =>
    loading ? (
      <span aria-hidden className="invisible">
        Rp 0.000.000
      </span>
    ) : (
      <Money amount={n} tone={tone} />
    );
  return (
    <section aria-label="Saldo periode" aria-busy={loading || undefined} className="w-full min-w-0 sm:w-auto">
      {loading && <span className="sr-only">Memuat saldo…</span>}
      {b.kind === "equation" ? (
        // Persamaan lengkap; operator disembunyikan dari pembaca layar, label tiap angka cukup menjelaskan
        <div className={cn(EQUATION_ROW, "sm:gap-x-4")}>
          <Term label="Saldo awal periode">{money(b.opening)}</Term>
          <Term label="Masuk" op="+">
            {money(b.totalIn, undefined)}
          </Term>
          <Term label="Keluar" op="−">
            {money(b.totalOut, undefined)}
          </Term>
          <div className="col-span-2 flex min-w-0 items-end gap-3">
            <span aria-hidden className="pb-1.5 text-xl text-ink-muted">
              =
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink-muted">Saldo akhir</p>
              <p className="text-display text-ink tabular-nums [overflow-wrap:anywhere]">{money(b.closing)}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className={cn(EQUATION_ROW, "sm:gap-x-8")}>
          <div className="col-span-2 min-w-0">
            <p className="text-sm font-medium text-ink-muted">Saldo akhir periode (semua transaksi)</p>
            <p className="text-display text-ink tabular-nums [overflow-wrap:anywhere]">{money(b.closing)}</p>
          </div>
          <Term label="Saldo awal periode">{money(b.opening)}</Term>
          <Term label="Masuk (hasil filter)">{money(b.totalIn, undefined)}</Term>
          <Term label="Keluar (hasil filter)">{money(b.totalOut, undefined)}</Term>
          <p className="col-span-2 w-full text-xs text-ink-muted">Filter kategori, arah, pencarian, atau perlu dicek hanya menampilkan sebagian transaksi, jadi masuk dan keluar di sini tidak menjumlah ke saldo akhir.</p>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Tab
// ---------------------------------------------------------------------------
const EMPTY_FILTERS = { page: 1, pageSize: 50 } satisfies LedgerFilters;

export function LedgerTab({ initialAccountId, initialReview }: { initialAccountId?: string; initialReview?: boolean }) {
  const { isManager, canEnter } = useFinanceRole();
  const [filters, setFilters] = useState<LedgerFilters>({
    ...EMPTY_FILTERS,
    accountId: initialAccountId,
    needsReview: initialReview ? "1" : undefined,
  });
  const [qInput, setQInput] = useState("");
  const q = useDebounced(qInput.trim(), 400);
  const effective = { ...filters, q: q || undefined };
  const list = useQuery(ledgerQuery(effective));
  const categories = useQuery(categoriesQuery);
  const [entryOpen, setEntryOpen] = useState(false);
  const closeEntryOpen = () => setEntryOpen(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const set = (patch: Partial<LedgerFilters>) => setFilters((f) => ({ ...f, ...patch, page: 1 }));
  const clear = () => {
    setFilters(EMPTY_FILTERS);
    setQInput("");
  };
  const review = useApiMutation({
    fn: (needsReview: boolean) => api("/finance/transactions/review", { method: "POST", body: { ids: [...selected], needsReview } }),
    invalidate: FINANCE_KEYS,
    success: "Tanda diperbarui",
    onSuccess: () => setSelected(new Set()),
  });

  const toggle = (rid: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(rid)) n.delete(rid);
      else n.add(rid);
      return n;
    });

  const showAccount = !filters.accountId;
  const columns: Column<LedgerRow>[] = [
    ...(isManager
      ? [
          {
            key: "select",
            header: <span className="sr-only">Pilih</span>,
            mobile: "hidden" as const,
            className: "w-10",
            // relative z-10: kotak centang di atas tautan baris yang direntangkan
            cell: (r: LedgerRow) => (
              <input type="checkbox" className="relative z-10 size-5 accent-primary-strong" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Pilih ${r.description}`} />
            ),
          },
        ]
      : []),
    { key: "date", header: "Tanggal", mobile: "meta", className: "whitespace-nowrap", cell: (r) => formatDateId(r.txDate) },
    {
      key: "desc",
      header: "Keterangan",
      mobile: "title",
      className: "min-w-56",
      cell: (r) => (
        <div className="min-w-0">
          <button type="button" className={cn("text-left font-medium text-ink hover:underline pointer-coarse:min-h-11", STRETCHED_LINK)} onClick={() => setDetailId(r.id)}>
            <span className={r.reversedById ? "line-through" : undefined}>{r.description}</span>
            {r.attachmentCount > 0 && (
              <>
                <Paperclip className="ml-1.5 inline size-3.5 align-[-2px] text-ink-soft" aria-hidden />
                <span className="sr-only"> (ada bukti)</span>
              </>
            )}
          </button>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-muted">
            {[r.customerName, r.staffName, r.counterparty, r.transferGroupId ? "Transfer" : null, r.refType && r.refType !== "migration" ? (CASH_REF_TYPE_LABELS[r.refType] ?? r.refType) : null]
              .filter(Boolean)
              .join(" · ")}
            {r.needsReview && <StatusTag meta={LEDGER_FLAG.review} />}
            {r.reversalOfId && <StatusTag meta={LEDGER_FLAG.correction} />}
            {r.reversedById && <StatusTag meta={LEDGER_FLAG.corrected} />}
          </div>
        </div>
      ),
    },
    { key: "cat", header: "Kategori", mobile: "meta", cell: (r) => r.categoryName ?? "Tanpa kategori" },
    ...(showAccount ? [{ key: "account", header: "Akun", mobile: "meta" as const, className: "whitespace-nowrap", cell: (r: LedgerRow) => r.accountName }] : []),
    { key: "in", header: "Masuk", numeric: true, mobile: "title", cell: (r) => (r.direction === "in" ? <Money amount={r.amount} tone="in" signed /> : null) },
    { key: "out", header: "Keluar", numeric: true, mobile: "title", cell: (r) => (r.direction === "out" ? <Money amount={r.amount} tone="out" signed /> : null) },
    {
      key: "balance",
      header: "Saldo",
      numeric: true,
      mobile: "meta",
      cell: (r) => (
        <span className="font-medium">
          <span className="font-normal md:hidden">Saldo </span>
          <Money amount={r.runningBalance} tone="auto" />
        </span>
      ),
    },
  ];

  const activeCount = activeLedgerFilterCount(effective);
  const narrowed = isNarrowed(effective);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <LedgerEquation list={list.data} narrowed={narrowed} />
        {canEnter && (
          <Button onClick={() => setEntryOpen(true)}>
            <Plus className="size-4" aria-hidden /> Catat transaksi
          </Button>
        )}
      </div>

      {/* Tidak lengket: filter lengkap di tablet setinggi ~150px dan menutupi baris yang difokus; kepala tabel yang lengket */}
      <FilterBar
        search={{ label: "Cari transaksi", value: qInput, onChange: setQInput, placeholder: "Keterangan, pelanggan" }}
        chips={[{ key: "review", label: "Perlu dicek", pressed: filters.needsReview === "1", onToggle: () => set({ needsReview: filters.needsReview === "1" ? undefined : "1" }) }]}
        activeCount={activeCount}
        // Selalu terisi (juga saat memuat) supaya baris jumlah hasil tidak muncul belakangan dan menggeser tabel
        resultCount={list.data ? `${new Intl.NumberFormat("id-ID").format(list.data.total)} transaksi` : "Memuat transaksi…"}
        onClear={clear}
        filters={
          <>
            <Field label="Akun" className="w-full sm:w-44">
              {(id) => <AccountSelect id={id} value={filters.accountId ?? ""} onChange={(v) => set({ accountId: v || undefined })} allLabel="Semua akun" includeInactive />}
            </Field>
            <Field label="Dari tanggal" className="w-full sm:w-40">
              {(id) => <Input id={id} type="date" value={filters.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} />}
            </Field>
            <Field label="Sampai tanggal" className="w-full sm:w-40">
              {(id) => <Input id={id} type="date" value={filters.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} />}
            </Field>
            <Field label="Kategori" className="w-full sm:w-44">
              {(id) => (
                <div className="space-y-1">
                  {/* Tidak dinonaktifkan saat memuat: peralihan warna disabled ke aktif sempat terbaca axe sebagai kontras 4,39:1 */}
                  <Select id={id} value={filters.categoryId ?? ""} aria-busy={categories.isPending || undefined} onChange={(e) => set({ categoryId: e.target.value || undefined })}>
                    <option value="">{categories.isPending ? "Memuat pilihan…" : "Semua kategori"}</option>
                    <option value="none">Tanpa kategori</option>
                    {(categories.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  {categories.isError && (
                    <p className="flex flex-wrap items-center gap-2 text-xs text-danger">
                      Kategori gagal dimuat.
                      <button type="button" className="font-semibold text-primary-ink underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => void categories.refetch()}>
                        Coba lagi
                      </button>
                    </p>
                  )}
                </div>
              )}
            </Field>
            <Field label="Arah" className="w-full sm:w-36">
              {(id) => (
                <Select id={id} value={filters.direction ?? ""} onChange={(e) => set({ direction: (e.target.value || undefined) as CashDirection | undefined })}>
                  <option value="">Masuk dan keluar</option>
                  <option value="in">{CASH_DIRECTION_LABELS.in}</option>
                  <option value="out">{CASH_DIRECTION_LABELS.out}</option>
                </Select>
              )}
            </Field>
          </>
        }
      />

      {isManager && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-control bg-primary-subtle px-4 py-2 text-sm text-ink" role="region" aria-label="Aksi baris terpilih">
          <span className="font-medium">{selected.size} dipilih</span>
          <Button size="sm" variant="outline" loading={review.isPending} onClick={() => review.mutate(true)}>
            Tandai perlu dicek
          </Button>
          <Button size="sm" variant="outline" loading={review.isPending} onClick={() => review.mutate(false)}>
            Hapus tanda
          </Button>
          <Button size="sm" variant="ghost" className="text-ink-soft" onClick={() => setSelected(new Set())}>
            Batalkan pilihan
          </Button>
        </div>
      )}

      <DataTable
        label="Mutasi buku kas"
        columns={columns}
        rows={list.data?.rows}
        rowKey={(r) => r.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        density="compact"
        interactiveRows
        maxHeight="70vh"
        isSelected={(r) => selected.has(r.id)}
        // Perlu dicek: tint DAN label "Perlu dicek" di baris (tidak hanya warna); teks redup naik ke ink-soft di atas tint
        rowClassName={(r) =>
          selected.has(r.id) ? "[&_.text-ink-muted]:text-ink-soft" : r.needsReview ? "bg-warning-tint hover:bg-warning-tint [&_.text-ink-muted]:text-ink-soft" : undefined
        }
        empty={
          activeCount > 0 ? (
            <FilteredEmptyState onClearFilter={clear} />
          ) : (
            <EmptyState
              title="Belum ada transaksi kas"
              action={
                canEnter ? (
                  <Button size="sm" onClick={() => setEntryOpen(true)}>
                    Catat transaksi
                  </Button>
                ) : undefined
              }
            >
              Pembayaran pelanggan dari Kasir dan transaksi manual akan muncul di sini.
            </EmptyState>
          )
        }
        pagination={
          list.data && list.data.total > list.data.pageSize ? (
            <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPageChange={(page) => setFilters((f) => ({ ...f, page }))} />
          ) : undefined
        }
      />

      {entryOpen && (
        <EntryDialog
          defaultAccountId={filters.accountId}
          onClose={() => closeEntryOpen()}
          onCreated={(rid) => {
            closeEntryOpen();
            setDetailId(rid);
          }}
        />
      )}
      {detailId && <DetailDialog id={detailId} onClose={() => setDetailId(null)} />}
    </div>
  );
}
