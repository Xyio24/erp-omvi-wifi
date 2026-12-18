/** Tab Barang: master barang + saldo (view stock_balances), penanda stok menipis, riwayat per barang. */
import { useQuery } from "@tanstack/react-query";
import { ArrowDownUp, History, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Button,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  FilterBar,
  FilteredEmptyState,
  Input,
  QuerySelect,
  StatusTag,
  Textarea,
  type Column,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { INVENTORY_KEYS, itemsQuery, movementsQuery, type InventoryItem, type StockMovement } from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDateTime } from "../../lib/utils";
import { ITEM_INACTIVE } from "./model";
import { useDialogState } from "../finance/return-focus";
import { MovementDialog } from "./movement-dialog";
import { DANGER_GHOST, derived, formatQty, MovementTypeText, parseNumberInput, SignedQty, StockLevelBadge, TablePagination, useInventoryPermissions } from "./shared";

type DialogState =
  | { kind: "edit"; item: InventoryItem | null }
  | { kind: "move"; item: InventoryItem | null }
  | { kind: "history"; item: InventoryItem }
  | null;

export function ItemsTab() {
  const perms = useInventoryPermissions();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const debouncedQ = useDebounced(q.trim(), 300);
  const list = useQuery(
    itemsQuery({ q: debouncedQ || undefined, category: category || undefined, low: lowOnly ? "1" : undefined, active: showInactive ? "all" : "1" }),
  );
  const all = useQuery(itemsQuery({ active: "all" }));
  const categories = all.data ? [...new Set(all.data.map((i) => i.category))].sort() : undefined;
  // Fokus kembali ke tombol pembuka bila dialog ditutup lewat Batal atau Tutup (temuan klik aman: Ubah barang)
  const [dialog, setDialog, close] = useDialogState<NonNullable<DialogState>>();
  const activeCount = [debouncedQ, category, lowOnly, showInactive].filter(Boolean).length;
  const clear = () => {
    setQ("");
    setCategory("");
    setLowOnly(false);
    setShowInactive(false);
  };

  const columns: Column<InventoryItem>[] = [
    {
      key: "name",
      header: "Barang",
      mobile: "title",
      cell: (i) => (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
            {i.name} {!i.active && <StatusTag meta={ITEM_INACTIVE} />}
          </p>
          <p className="text-xs font-normal text-ink-muted">{[i.sku && `SKU ${i.sku}`, i.brand, i.isSerialized && "berserial"].filter(Boolean).join(" · ") || "–"}</p>
        </div>
      ),
    },
    { key: "category", header: "Kategori", mobile: "meta", cell: (i) => i.category },
    {
      key: "balance",
      header: "Saldo",
      numeric: true,
      mobile: "title",
      cell: (i) => (
        <span className={cn("font-semibold", i.balance < 0 ? "text-danger" : "text-ink")}>
          {formatQty(i.balance)} <span className="text-xs font-normal text-ink-muted">{i.unit}</span>
        </span>
      ),
    },
    { key: "min", header: "Minimum", numeric: true, mobile: "meta", cell: (i) => (i.minStock ? <span className="text-ink-muted">min. {formatQty(i.minStock)}</span> : "–") },
    { key: "level", header: "Status", mobile: "meta", cell: (i) => <StockLevelBadge level={i.level} /> },
    ...(perms.canManage
      ? [
          {
            key: "actions",
            header: <span className="sr-only">Aksi</span>,
            mobile: "meta" as const,
            cell: (i: InventoryItem) => (
              <div className="flex justify-end gap-1">
                <Button size="icon" variant="ghost" title="Catat mutasi" aria-label={`Catat mutasi ${i.name}`} onClick={() => setDialog({ kind: "move", item: i })}>
                  <ArrowDownUp className="size-4" aria-hidden />
                </Button>
                <Button size="icon" variant="ghost" title="Riwayat" aria-label={`Riwayat ${i.name}`} onClick={() => setDialog({ kind: "history", item: i })}>
                  <History className="size-4" aria-hidden />
                </Button>
                <Button size="icon" variant="ghost" title="Ubah" aria-label={`Ubah ${i.name}`} onClick={() => setDialog({ kind: "edit", item: i })}>
                  <Pencil className="size-4" aria-hidden />
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      {perms.canManage && (
        <div className="mb-4 flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog({ kind: "move", item: null })}>
            <ArrowDownUp className="size-4" aria-hidden /> Catat mutasi
          </Button>
          <Button onClick={() => setDialog({ kind: "edit", item: null })}>
            <Plus className="size-4" aria-hidden /> Tambah barang
          </Button>
        </div>
      )}
      <FilterBar
        search={{ label: "Cari barang", value: q, onChange: setQ, placeholder: "Cari nama, SKU, merek…" }}
        filters={
          <Field label="Kategori" className="w-full sm:w-48">
            {(id) => (
              <QuerySelect
                id={id}
                query={derived(all, categories)}
                placeholder="Semua kategori"
                emptyLabel="Belum ada kategori"
                optionValue={(c) => c}
                optionLabel={(c) => c}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
            )}
          </Field>
        }
        chips={[
          { key: "low", label: "Hanya stok menipis", pressed: lowOnly, onToggle: () => setLowOnly((v) => !v) },
          ...(perms.canManage ? [{ key: "inactive", label: "Tampilkan nonaktif", pressed: showInactive, onToggle: () => setShowInactive((v) => !v) }] : []),
        ]}
        activeCount={activeCount}
        resultCount={list.data ? `${list.data.length} barang` : undefined}
        onClear={clear}
      />

      <DataTable
        label="Daftar barang"
        columns={columns}
        rows={list.data}
        rowKey={(i) => i.id}
        loading={list.isPending}
        error={list.error ?? undefined}
        onRetry={() => void list.refetch()}
        empty={
          activeCount > 0 ? (
            <FilteredEmptyState onClearFilter={clear} />
          ) : (
            <EmptyState
              title="Belum ada barang"
              action={
                perms.canManage ? (
                  <Button size="sm" onClick={() => setDialog({ kind: "edit", item: null })}>
                    Tambah barang
                  </Button>
                ) : undefined
              }
            >
              {perms.canManage ? "Tambahkan master barang (kabel drop, patchcord, adaptor, dan lainnya) beserta stok awalnya." : "Admin belum menambahkan master barang."}
            </EmptyState>
          )
        }
      />

      {dialog?.kind === "edit" && <ItemDialog item={dialog.item} categories={categories ?? []} onClose={close} />}
      {dialog?.kind === "move" && <MovementDialog item={dialog.item ?? undefined} initialType={dialog.item ? "out" : "in"} onClose={close} />}
      {dialog?.kind === "history" && <ItemHistoryDialog item={dialog.item} onClose={close} />}
    </>
  );
}

function ItemDialog({ item, categories, onClose }: { item: InventoryItem | null; categories: string[]; onClose: () => void }) {
  const editing = Boolean(item);
  const [form, setForm] = useState({
    sku: item?.sku ?? "",
    name: item?.name ?? "",
    category: item?.category ?? "",
    brand: item?.brand ?? "",
    unit: item?.unit ?? "pcs",
    minStock: item ? String(item.minStock) : "0",
    isSerialized: item?.isSerialized ?? false,
    active: item?.active ?? true,
    notes: item?.notes ?? "",
    openingQty: "",
  });
  const minStock = parseNumberInput(form.minStock);
  const openingQty = parseNumberInput(form.openingQty);

  const save = useApiMutation({
    fn: () => {
      const body = {
        sku: form.sku,
        name: form.name,
        category: form.category,
        brand: form.brand,
        unit: form.unit,
        minStock: Number.isFinite(minStock) ? minStock : 0,
        isSerialized: form.isSerialized,
        active: form.active,
        notes: form.notes,
      };
      return editing
        ? api(`/inventory/items/${item!.id}`, { method: "PATCH", body })
        : api("/inventory/items", { method: "POST", body: { ...body, ...(openingQty > 0 ? { openingQty } : {}) } });
    },
    invalidate: INVENTORY_KEYS,
    success: editing ? "Barang disimpan" : "Barang ditambahkan",
    onSuccess: onClose,
  });
  const { confirm } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/inventory/items/${item!.id}`, { method: "DELETE" }),
    invalidate: INVENTORY_KEYS,
    success: "Barang dihapus",
    onSuccess: onClose,
  });

  const valid = form.name.trim() && form.category.trim() && form.unit.trim() && (form.minStock === "" || minStock >= 0) && (form.openingQty === "" || openingQty > 0);

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={editing ? `Ubah ${item!.name}` : "Tambah barang"}
      footer={
        <>
          {editing && (
            <Button
              variant="ghost"
              className={DANGER_GHOST}
              loading={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: `Hapus ${item!.name}?`, message: "Barang yang sudah punya mutasi tidak bisa dihapus (nonaktifkan saja).", confirmLabel: "Hapus barang", destructive: true })) remove.mutate(undefined);
              }}
            >
              <Trash2 className="size-4" aria-hidden /> Hapus barang
            </Button>
          )}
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
        <Field label="Nama barang" className="sm:col-span-2">
          {(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Kabel drop 1 core" />}
        </Field>
        <Field label="Kategori">
          {(id) => (
            <>
              <Input id={id} list="inventory-categories" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Kabel" />
              <datalist id="inventory-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <Field label="Merek (opsional)">{(id) => <Input id={id} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} />}</Field>
        <Field label="SKU / kode barang (opsional)">{(id) => <Input id={id} value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />}</Field>
        <Field label="Satuan">{(id) => <Input id={id} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="pcs, m, roll" />}</Field>
        <Field label="Stok minimum" hint="Saldo sama dengan atau di bawah angka ini dianggap menipis">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} inputMode="decimal" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value })} />}
        </Field>
        {!editing && (
          <Field label="Stok awal (opsional)" hint="Dicatat sebagai mutasi masuk">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} inputMode="decimal" value={form.openingQty} onChange={(e) => setForm({ ...form, openingQty: e.target.value })} />}
          </Field>
        )}
        <Field label="Catatan (opsional)" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}
        </Field>
        <div className="flex flex-wrap gap-4 sm:col-span-2">
          <Checkbox label="Berserial (dihitung per unit)" checked={form.isSerialized} onChange={(e) => setForm({ ...form, isSerialized: e.target.checked })} />
          {editing && <Checkbox label="Aktif" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />}
        </div>
      </div>
    </Dialog>
  );
}

const HISTORY_COLUMNS: Column<StockMovement>[] = [
  { key: "at", header: "Tanggal", mobile: "title", className: "whitespace-nowrap", cell: (m) => formatDateTime(m.movedAt) },
  { key: "type", header: "Jenis", mobile: "meta", cell: (m) => <MovementTypeText type={m.type} /> },
  { key: "qty", header: "Jumlah", numeric: true, mobile: "title", cell: (m) => <SignedQty type={m.type} qty={m.qty} /> },
  { key: "after", header: "Saldo", numeric: true, mobile: "meta", cell: (m) => <span className="text-ink-muted">saldo {formatQty(m.balanceAfter)}</span> },
  {
    key: "note",
    header: "Keterangan",
    mobile: "meta",
    cell: (m) => [m.staffName, m.customerCode && `${m.customerCode} ${m.customerName ?? ""}`, m.supplierName, m.refCode, m.notes].filter(Boolean).join(" · ") || "–",
  },
];

function ItemHistoryDialog({ item, onClose }: { item: InventoryItem; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const history = useQuery(movementsQuery({ itemId: item.id, page, pageSize: 20 }));
  return (
    <Dialog open wide onClose={onClose} title={`Riwayat ${item.name}`} description={`Saldo sekarang ${formatQty(item.balance)} ${item.unit}`}>
      <DataTable
        label={`Riwayat mutasi ${item.name}`}
        columns={HISTORY_COLUMNS}
        rows={history.data?.items}
        rowKey={(m) => m.id}
        loading={history.isPending}
        error={history.error ?? undefined}
        onRetry={() => void history.refetch()}
        density="compact"
        empty={<EmptyState title="Belum ada mutasi untuk barang ini" />}
        pagination={history.data && <TablePagination page={page} pageSize={20} total={history.data.total} onPage={setPage} />}
      />
    </Dialog>
  );
}
