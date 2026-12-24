/**
 * Tab RAB / Pembelian: daftar RAB, buat/ubah (draft), alur status, penerimaan barang (boleh bertahap).
 * Baris daftar adalah tautan sungguhan (?rab=<id>) ke detail RAB.
 */
import { formatRupiah, PURCHASE_REQUEST_STATUSES, PURCHASE_REQUEST_STATUS_LABELS, canReceivePurchase, isPurchaseRequestEditable, todayLocal, type PurchaseRequestStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ExternalLink, PackageCheck, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import {
  Button,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  Field,
  FilterBar,
  FilteredEmptyState,
  Input,
  LoadingState,
  QuerySelect,
  Select,
  StatusGlyph,
  STRETCHED_LINK,
  Td,
  Textarea,
  type Column,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import {
  INVENTORY_KEYS,
  itemsQuery,
  purchaseRequestQuery,
  purchaseRequestsQuery,
  suppliersQuery,
  type PurchaseLine,
  type PurchaseRequestDetail,
  type PurchaseRequestSummary,
} from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDate } from "../../lib/utils";
import { approvalNotice, detailRowLinkSelector } from "./model";
import { CELL_LINK, DANGER_GHOST, DANGER_TEXT, formatQty, HistoryList, parseNumberInput, PurchaseStatusBadge } from "./shared";

const COLUMNS: Column<PurchaseRequestSummary>[] = [
  {
    key: "code",
    header: "Kode",
    mobile: "title",
    cell: (r) => (
      <Link
        to="/inventory"
        search={{ tab: "rab", rab: r.id }}
        className={cn("font-mono font-semibold text-primary-ink underline-offset-2 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center", STRETCHED_LINK)}
      >
        {r.code}
      </Link>
    ),
  },
  {
    key: "title",
    header: "Judul",
    mobile: "meta",
    cell: (r) => (
      <div className="min-w-0">
        <p className="font-medium text-ink">{r.title}</p>
        <p className="text-xs text-ink-muted">{formatDate(r.createdAt)}</p>
      </div>
    ),
  },
  { key: "supplier", header: "Supplier", mobile: "meta", cell: (r) => r.supplierName ?? "–" },
  { key: "status", header: "Status", mobile: "meta", cell: (r) => <PurchaseStatusBadge status={r.status} /> },
  { key: "lines", header: "Baris", numeric: true, mobile: "meta", cell: (r) => `${r.lineCount} baris` },
  {
    key: "received",
    header: "Diterima",
    numeric: true,
    mobile: "meta",
    cell: (r) => (
      <span>
        {formatQty(r.qtyReceived)} dari {formatQty(r.qtyOrdered)}
      </span>
    ),
  },
  { key: "total", header: "Total", numeric: true, mobile: "title", className: "whitespace-nowrap font-medium", cell: (r) => formatRupiah(r.total) },
];

export function PurchaseTab({ openId }: { openId?: string }) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<PurchaseRequestStatus | "">("");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q.trim(), 300);
  const list = useQuery(purchaseRequestsQuery({ status: status || undefined, q: debouncedQ || undefined }));
  // Kit Dialog mengembalikan fokus ke pembuka saat dialog ditutup atau dilepas
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  const closeEditing = () => setEditing(null);
  const open = (id: string) => void navigate({ to: "/inventory", search: { tab: "rab", rab: id } });
  const closeDetail = () => void navigate({ to: "/inventory", search: { tab: "rab" }, replace: true });
  const activeCount = [debouncedQ, status].filter(Boolean).length;
  const clear = () => {
    setQ("");
    setStatus("");
  };
  const create = () => setEditing({ id: null });

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={create}>
          <Plus className="size-4" aria-hidden /> Buat RAB
        </Button>
      </div>
      <FilterBar
        search={{ label: "Cari RAB", value: q, onChange: setQ, placeholder: "Cari kode atau judul RAB…" }}
        filters={
          <Field label="Status" className="w-full sm:w-44">
            {(id) => (
              <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as PurchaseRequestStatus | "")}>
                <option value="">Semua status</option>
                {PURCHASE_REQUEST_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {PURCHASE_REQUEST_STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        }
        activeCount={activeCount}
        resultCount={list.data ? `${list.data.length} RAB` : undefined}
        onClear={clear}
      />

      <DataTable
        label="Daftar RAB"
        columns={COLUMNS}
        rows={list.data}
        rowKey={(r) => r.id}
        loading={list.isPending}
        error={list.error ?? undefined}
        onRetry={() => void list.refetch()}
        interactiveRows
        isSelected={(r) => r.id === openId}
        empty={
          activeCount > 0 ? (
            <FilteredEmptyState onClearFilter={clear} />
          ) : (
            <EmptyState
              title="Belum ada RAB"
              action={
                <Button size="sm" onClick={create}>
                  Buat RAB
                </Button>
              }
            >
              Buat rencana anggaran belanja untuk perangkat atau material yang akan dibeli.
            </EmptyState>
          )
        }
      />
      {editing && (
        <EditDialog
          id={editing.id}
          onClose={closeEditing}
          onSaved={(id) => {
            closeEditing();
            open(id);
          }}
        />
      )}
      {openId && !editing && (
        <DetailDialog
          key={openId}
          id={openId}
          onClose={closeDetail}
          onEdit={() => setEditing({ id: openId })}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Buat / ubah RAB (draft)
// ---------------------------------------------------------------------------

interface LineForm {
  key: number;
  itemId: string;
  itemName: string;
  qty: string;
  unit: string;
  unitPrice: string;
  link: string;
  notes: string;
}

let lineKey = 0;
const emptyLine = (): LineForm => ({ key: ++lineKey, itemId: "", itemName: "", qty: "1", unit: "", unitPrice: "0", link: "", notes: "" });

function EditDialog({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (id: string) => void }) {
  const existing = useQuery({ ...purchaseRequestQuery(id ?? ""), enabled: Boolean(id) });
  if (id && (existing.isPending || existing.isError)) {
    return (
      <Dialog open onClose={onClose} title="Ubah RAB">
        {existing.isPending ? <LoadingState label="Memuat RAB…" rows={3} /> : <ErrorBlock error={existing.error} onRetry={() => void existing.refetch()} />}
      </Dialog>
    );
  }
  return <EditForm pr={existing.data ?? null} onClose={onClose} onSaved={onSaved} />;
}

function EditForm({ pr, onClose, onSaved }: { pr: PurchaseRequestDetail | null; onClose: () => void; onSaved: (id: string) => void }) {
  const itemList = useQuery(itemsQuery({ active: "1" }));
  const supplierList = useQuery(suppliersQuery);
  const [title, setTitle] = useState(pr?.title ?? "");
  const [supplierId, setSupplierId] = useState(pr?.supplierId ?? "");
  const [notes, setNotes] = useState(pr?.notes ?? "");
  const [lines, setLines] = useState<LineForm[]>(
    pr
      ? pr.lines.map((l) => ({
          key: ++lineKey,
          itemId: l.itemId ?? "",
          itemName: l.itemId ? "" : l.itemName,
          qty: String(l.qty),
          unit: l.unit ?? "",
          unitPrice: String(l.unitPrice),
          link: l.link ?? "",
          notes: l.notes ?? "",
        }))
      : [emptyLine()],
  );
  const patchLine = (key: number, p: Partial<LineForm>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));

  const parsed = lines.map((l) => ({ qty: parseNumberInput(l.qty), price: parseNumberInput(l.unitPrice) }));
  const valid =
    title.trim() !== "" &&
    lines.length > 0 &&
    lines.every((l, i) => (l.itemId || l.itemName.trim()) && parsed[i]!.qty > 0 && Number.isInteger(parsed[i]!.price) && parsed[i]!.price >= 0);
  const total = lines.reduce((sum, _l, i) => sum + (Number.isFinite(parsed[i]!.qty) && Number.isFinite(parsed[i]!.price) ? parsed[i]!.qty * parsed[i]!.price : 0), 0);

  const save = useApiMutation({
    fn: () => {
      const body = {
        title,
        supplierId: supplierId || null,
        notes,
        lines: lines.map((l, i) => ({
          itemId: l.itemId || null,
          itemName: l.itemId ? undefined : l.itemName,
          qty: parsed[i]!.qty,
          unit: l.unit || undefined,
          unitPrice: parsed[i]!.price,
          link: l.link,
          notes: l.notes,
        })),
      };
      return pr
        ? api<{ id: string }>(`/inventory/purchase-requests/${pr.id}`, { method: "PATCH", body })
        : api<{ id: string }>("/inventory/purchase-requests", { method: "POST", body });
    },
    invalidate: INVENTORY_KEYS,
    success: pr ? "RAB disimpan" : "RAB dibuat",
    onSuccess: (r) => onSaved(r?.id ?? pr!.id),
  });

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={pr ? `Ubah ${pr.code}` : "Buat RAB"}
      footer={
        <>
          <p className="mr-auto text-sm text-ink">
            Total <b className="tabular-nums">{formatRupiah(total)}</b>
          </p>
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
        <Field label="Judul RAB">{(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Belanja ONT dan kabel drop Januari" />}</Field>
        <Field label="Supplier (opsional)">
          {(id) => (
            <QuerySelect
              id={id}
              query={supplierList}
              placeholder="Belum ditentukan"
              emptyLabel="Belum ada supplier"
              optionValue={(s) => s.id}
              optionLabel={(s) => s.name}
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            />
          )}
        </Field>
        <Field label="Catatan (opsional)" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
      </div>

      <h3 className="mt-6 mb-3 text-sm font-semibold text-ink">Baris belanja</h3>
      <div className="space-y-4">
        {lines.map((l, i) => (
          <fieldset key={l.key} className="rounded-control border border-outline p-4">
            <legend className="px-1 text-sm font-medium text-ink">Baris {i + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-6">
              <Field label="Barang" className="sm:col-span-3">
                {(id) => (
                  <QuerySelect
                    id={id}
                    query={itemList}
                    placeholder="Tulis nama sendiri (tanpa stok)"
                    emptyLabel="Belum ada barang; tulis nama sendiri"
                    optionValue={(it) => it.id}
                    optionLabel={(it) => `${it.name}${it.brand ? ` · ${it.brand}` : ""}`}
                    value={l.itemId}
                    onChange={(e) => {
                      const item = (itemList.data ?? []).find((x) => x.id === e.target.value);
                      patchLine(l.key, { itemId: e.target.value, unit: item?.unit ?? l.unit });
                    }}
                  />
                )}
              </Field>
              {!l.itemId && (
                <Field label="Nama barang" className="sm:col-span-3">
                  {(id) => <Input id={id} value={l.itemName} onChange={(e) => patchLine(l.key, { itemName: e.target.value })} />}
                </Field>
              )}
              <Field label="Jumlah" className="sm:col-span-1">
                {(id) => <Input id={id} inputMode="decimal" value={l.qty} onChange={(e) => patchLine(l.key, { qty: e.target.value })} />}
              </Field>
              <Field label="Satuan" className="sm:col-span-1">
                {(id) => <Input id={id} value={l.unit} onChange={(e) => patchLine(l.key, { unit: e.target.value })} placeholder="pcs" />}
              </Field>
              <Field label="Harga satuan (Rp)" className="sm:col-span-2">
                {(id) => <Input id={id} inputMode="numeric" value={l.unitPrice} onChange={(e) => patchLine(l.key, { unitPrice: e.target.value })} />}
              </Field>
              <Field label="Tautan produk (opsional)" className="sm:col-span-3">
                {(id) => <Input id={id} type="url" value={l.link} onChange={(e) => patchLine(l.key, { link: e.target.value })} placeholder="https://" />}
              </Field>
              <Field label="Catatan (opsional)" className="sm:col-span-3">
                {(id) => <Input id={id} value={l.notes} onChange={(e) => patchLine(l.key, { notes: e.target.value })} />}
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-ink tabular-nums">Subtotal {formatRupiah(Number.isFinite(parsed[i]!.qty * parsed[i]!.price) ? parsed[i]!.qty * parsed[i]!.price : 0)}</span>
              {lines.length > 1 && (
                <Button size="sm" variant="ghost" className={DANGER_TEXT} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                  <Trash2 className="size-4" aria-hidden /> Hapus baris {i + 1}
                </Button>
              )}
            </div>
          </fieldset>
        ))}
      </div>
      <Button className="mt-4" variant="outline" onClick={() => setLines((ls) => [...ls, emptyLine()])}>
        <Plus className="size-4" aria-hidden /> Tambah baris
      </Button>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Detail, alur status & penerimaan
// ---------------------------------------------------------------------------

const TRANSITION_LABELS: Partial<Record<PurchaseRequestStatus, string>> = {
  draft: "Kembalikan ke draft",
  submitted: "Ajukan",
  approved: "Setujui",
  ordered: "Tandai sudah dipesan",
  cancelled: "Batalkan RAB",
};

/** Satu tombol terisi saja: langkah maju (ajukan, setujui, pesan); mundur ke draft outline; batal merah ghost. */
function transitionVariant(s: PurchaseRequestStatus): { variant: "primary" | "outline" | "ghost"; className?: string } {
  if (s === "cancelled") return { variant: "ghost", className: DANGER_TEXT };
  if (s === "draft") return { variant: "outline" };
  return { variant: "primary" };
}

const LINE_COLUMNS: Column<PurchaseLine>[] = [
  { key: "no", header: "No.", mobile: "hidden", className: "text-ink-muted tabular-nums", cell: (l) => l.lineNo },
  {
    key: "item",
    header: "Barang",
    mobile: "title",
    cell: (l) => (
      <div className="min-w-0">
        <p className="font-medium text-ink">{l.itemName}</p>
        <p className="text-xs text-ink-muted">
          {l.itemId ? "Masuk ke stok" : "Tanpa stok (teks bebas)"}
          {l.notes ? ` · ${l.notes}` : ""}
        </p>
        {l.link && (
          // Ikon panah keluar: tautan membuka halaman produk di luar ERP (tab baru)
          <a href={l.link} target="_blank" rel="noopener noreferrer" className={cn(CELL_LINK, "inline-flex items-center gap-1 text-xs")}>
            Tautan produk <ExternalLink className="size-3.5" aria-hidden />
            <span className="sr-only">(tab baru)</span>
          </a>
        )}
      </div>
    ),
  },
  { key: "qty", header: "Jumlah", numeric: true, mobile: "meta", cell: (l) => `${formatQty(l.qty)} ${l.unit ?? ""}`.trim() },
  { key: "received", header: "Diterima", numeric: true, mobile: "meta", cell: (l) => `${formatQty(l.receivedQty)} diterima` },
  { key: "price", header: "Harga", numeric: true, mobile: "meta", className: "whitespace-nowrap", cell: (l) => formatRupiah(l.unitPrice) },
  { key: "subtotal", header: "Subtotal", numeric: true, mobile: "title", className: "whitespace-nowrap", cell: (l) => formatRupiah(l.subtotal) },
];

function DetailDialog({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: () => void }) {
  const detail = useQuery(purchaseRequestQuery(id));
  const [receiving, setReceiving] = useState(false);
  const closeReceiving = () => setReceiving(false);

  const changeStatus = useApiMutation({
    fn: (input: { status: PurchaseRequestStatus; reason?: string }) => api(`/inventory/purchase-requests/${id}/status`, { method: "POST", body: input }),
    invalidate: INVENTORY_KEYS,
    success: "Status RAB diperbarui",
  });
  const { confirm, prompt } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/inventory/purchase-requests/${id}`, { method: "DELETE" }),
    invalidate: INVENTORY_KEYS,
    // Detail ini masih terpasang sampai dialog tertutup: menyegarkannya hanya menghasilkan 404
    skipRefetch: [purchaseRequestQuery(id).queryKey],
    success: "RAB dihapus",
    onSuccess: onClose,
  });

  const pr = detail.data;
  const act = async (status: PurchaseRequestStatus) => {
    if (status === "cancelled") {
      const reason = await prompt({ title: "Batalkan RAB", label: "Alasan pembatalan RAB", required: true, confirmLabel: "Batalkan RAB" });
      if (reason) changeStatus.mutate({ status, reason });
      return;
    }
    changeStatus.mutate({ status });
  };
  const notice = pr?.status === "submitted" ? approvalNotice(pr.approval) : null;

  return (
    <>
      <Dialog
        open
        wide
        onClose={onClose}
        // Detail yang dibuka langsung dari URL tidak punya pembuka: fokus ke tautan baris RAB ini
        returnFocus={() => document.querySelector<HTMLElement>(detailRowLinkSelector("rab", id))}
        title={pr ? `${pr.code} · ${pr.title}` : "Detail RAB"}
        footer={
          pr && (
            <>
              {pr.status === "draft" && (
                <Button
                  variant="ghost"
                  className={DANGER_GHOST}
                  loading={remove.isPending}
                  onClick={async () => {
                    if (await confirm({ title: `Hapus ${pr.code}?`, confirmLabel: "Hapus pengajuan", destructive: true })) remove.mutate(undefined);
                  }}
                >
                  <Trash2 className="size-4" aria-hidden /> Hapus RAB
                </Button>
              )}
              {isPurchaseRequestEditable(pr.status) && (
                <Button variant="outline" onClick={onEdit}>
                  <Pencil className="size-4" aria-hidden /> Ubah
                </Button>
              )}
              {canReceivePurchase(pr.status) && (
                <Button variant="outline" onClick={() => setReceiving(true)}>
                  <PackageCheck className="size-4" aria-hidden /> Terima barang
                </Button>
              )}
              {pr.allowedTransitions
                .filter((s) => s !== "received" && (s !== "approved" || pr.approval.canApprove))
                .map((s) => {
                  const look = transitionVariant(s);
                  return (
                    <Button key={s} variant={look.variant} className={look.className} loading={changeStatus.isPending && changeStatus.variables?.status === s} onClick={() => void act(s)}>
                      {TRANSITION_LABELS[s] ?? PURCHASE_REQUEST_STATUS_LABELS[s]}
                    </Button>
                  );
                })}
            </>
          )
        }
      >
        {detail.isPending ? (
          <LoadingState label="Memuat detail RAB…" rows={4} />
        ) : detail.isError ? (
          <ErrorBlock error={detail.error} onRetry={() => void detail.refetch()} />
        ) : (
          <div className="space-y-6">
            {notice && (
              <p role="status" className="flex items-start gap-2 rounded-control bg-warning-tint px-4 py-3 text-sm text-ink">
                <StatusGlyph shape="triangle" className="mt-1 text-warning-ink" />
                <span>
                  <b className="font-semibold">Menunggu persetujuan.</b> {notice}
                </span>
              </p>
            )}
            {detail.data.status === "submitted" && detail.data.approval.canApprove && (
              <p role="status" className="flex items-start gap-2 rounded-control bg-primary-subtle px-4 py-3 text-sm text-ink">
                <StatusGlyph shape="info" className="mt-1 text-primary-ink" />
                RAB ini menunggu persetujuan Anda. Periksa baris belanja, lalu tekan Setujui atau kembalikan ke draft.
              </p>
            )}
            <FactList
              facts={[
                { label: "Status", value: <PurchaseStatusBadge status={detail.data.status} /> },
                { label: "Supplier", value: detail.data.supplierName },
                { label: "Diajukan oleh", value: detail.data.requestedByName },
                ...(detail.data.approvedAt ? [{ label: "Disetujui", value: `${detail.data.approvedByName ?? "–"} · ${formatDate(detail.data.approvedAt)}` }] : []),
                ...(detail.data.receivedAt ? [{ label: "Diterima", value: formatDate(detail.data.receivedAt) }] : []),
                ...(detail.data.cancelReason ? [{ label: "Alasan batal", value: detail.data.cancelReason }] : []),
                ...(detail.data.notes ? [{ label: "Catatan", value: <span className="whitespace-pre-wrap">{detail.data.notes}</span> }] : []),
              ]}
            />

            <section aria-labelledby="rab-baris" className="space-y-3">
              <h3 id="rab-baris" className="text-sm font-semibold text-ink">
                Baris belanja
              </h3>
              <DataTable
                label={`Baris belanja ${detail.data.code}`}
                columns={LINE_COLUMNS}
                rows={detail.data.lines}
                rowKey={(l) => l.id}
                density="compact"
                empty={<EmptyState title="RAB ini belum punya baris belanja" />}
                footer={
                  <tr>
                    <Td compact colSpan={LINE_COLUMNS.length - 1} className="text-right">
                      Total
                    </Td>
                    <Td compact numeric className="whitespace-nowrap">
                      {formatRupiah(detail.data.total)}
                    </Td>
                  </tr>
                }
              />
              {/* Daftar HP dari DataTable tidak membawa tfoot, jadi total juga ditulis di bawahnya untuk layar sempit */}
              <p className="text-right text-sm font-semibold text-ink tabular-nums md:hidden">Total {formatRupiah(detail.data.total)}</p>
            </section>

            <section aria-labelledby="rab-riwayat" className="space-y-3">
              <h3 id="rab-riwayat" className="text-sm font-semibold text-ink">
                Riwayat
              </h3>
              <HistoryList entries={detail.data.history} />
            </section>
          </div>
        )}
      </Dialog>
      {receiving && pr && <ReceiveDialog pr={pr} onClose={closeReceiving} />}
    </>
  );
}

function ReceiveDialog({ pr, onClose }: { pr: PurchaseRequestDetail; onClose: () => void }) {
  const baseId = useId();
  const open = (l: PurchaseLine) => Math.max(0, l.qty - l.receivedQty);
  const [qtys, setQtys] = useState<Record<string, string>>(() => Object.fromEntries(pr.lines.map((l) => [l.id, String(open(l))])));
  const [movedOn, setMovedOn] = useState(todayLocal());
  const [notes, setNotes] = useState("");
  const [close, setClose] = useState(false);

  const lines = pr.lines.map((l) => ({ lineId: l.id, qty: parseNumberInput(qtys[l.id] ?? "0") }));
  const anyQty = lines.some((l) => l.qty > 0);
  const invalid = lines.some((l, i) => !Number.isFinite(l.qty) || l.qty < 0 || l.qty > open(pr.lines[i]!) + 1e-9);

  const save = useApiMutation({
    fn: () => api(`/inventory/purchase-requests/${pr.id}/receive`, { method: "POST", body: { lines: lines.filter((l) => l.qty > 0), movedOn, notes, close } }),
    invalidate: INVENTORY_KEYS,
    success: "Penerimaan barang dicatat",
    onSuccess: onClose,
  });

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`Terima barang · ${pr.code}`}
      description="Baris yang terhubung ke master barang otomatis menambah stok. Boleh diterima bertahap."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={invalid || (!anyQty && !close)} onClick={() => save.mutate(undefined)}>
            Simpan penerimaan
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <ul className="divide-y divide-outline rounded-control border border-outline">
          {pr.lines.map((l) => (
            <li key={l.id} className="flex items-center gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p id={`${baseId}-${l.id}-nama`} className="font-medium text-ink [overflow-wrap:anywhere]">
                  {l.itemName}
                </p>
                <p className="text-xs text-ink-muted">
                  Dipesan {formatQty(l.qty)} · sudah diterima {formatQty(l.receivedQty)} · sisa {formatQty(open(l))} {l.unit ?? ""}
                </p>
              </div>
              <div className="w-28 shrink-0 space-y-1">
                {/* Label terlihat; nama kontrol = label + nama barang (aria-labelledby) supaya tiap baris punya nama unik */}
                <span id={`${baseId}-${l.id}-label`} className="block text-xs font-medium text-ink">
                  Jumlah diterima
                </span>
                <Input
                  className="text-right tabular-nums"
                  inputMode="decimal"
                  aria-labelledby={`${baseId}-${l.id}-label ${baseId}-${l.id}-nama`}
                  disabled={open(l) === 0}
                  value={qtys[l.id] ?? ""}
                  onChange={(e) => setQtys({ ...qtys, [l.id]: e.target.value })}
                />
              </div>
            </li>
          ))}
        </ul>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tanggal terima">{(id) => <Input id={id} type="date" value={movedOn} max={todayLocal()} onChange={(e) => setMovedOn(e.target.value)} />}</Field>
          <Field label="Catatan (opsional)">{(id) => <Input id={id} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        </div>
        <Checkbox label="Tutup RAB ini (sisa barang tidak akan datang)" checked={close} onChange={(e) => setClose(e.target.checked)} />
      </div>
    </Dialog>
  );
}
