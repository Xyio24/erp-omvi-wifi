/** Tab Barang: master barang + saldo (view stock_balances), penanda stok menipis, riwayat per barang. */
import { useQuery } from "@tanstack/react-query";
import { ArrowDownUp, History, Package, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, Checkbox, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { INVENTORY_KEYS, itemsQuery, movementsQuery, type InventoryItem } from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDateTime } from "../../lib/utils";
import { MovementDialog } from "./movement-dialog";
import { formatQty, MovementTypeBadge, Pagination, parseNumberInput, SignedQty, StockLevelBadge, useInventoryPermissions } from "./shared";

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
  const categories = [...new Set((all.data ?? []).map((i) => i.category))].sort();
  const [dialog, setDialog] = useState<DialogState>(null);
  const close = () => setDialog(null);

  return (
    <>
      <Card className="mb-4 flex flex-wrap items-center gap-2 p-3">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama, SKU, merek…" className="pl-8" aria-label="Cari barang" />
        </div>
        <Select className="w-full sm:w-48" aria-label="Kategori" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Semua kategori</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Checkbox label="Hanya stok menipis" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} />
        {perms.canManage && <Checkbox label="Tampilkan nonaktif" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />}
        <div className="flex-1" />
        {perms.canManage && (
          <>
            <Button variant="outline" onClick={() => setDialog({ kind: "move", item: null })}>
              <ArrowDownUp className="size-4" /> Catat mutasi
            </Button>
            <Button onClick={() => setDialog({ kind: "edit", item: null })}>
              <Plus className="size-4" /> Tambah barang
            </Button>
          </>
        )}
      </Card>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<Package className="size-8" />} title={debouncedQ || category || lowOnly ? "Tidak ada barang yang cocok" : "Belum ada barang"}>
          {perms.canManage && !debouncedQ && !category && !lowOnly && "Tambahkan master barang (kabel drop, patchcord, adaptor, ...) beserta stok awalnya."}
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Barang</th>
                <th className="px-4 py-2.5">Kategori</th>
                <th className="px-4 py-2.5 text-right">Saldo</th>
                <th className="px-4 py-2.5 text-right">Min.</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((i) => (
                <tr key={i.id} className={cn(!i.active && "text-slate-400", i.level !== "ok" && i.active && "bg-amber-50/40")}>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-900">
                      {i.name} {!i.active && <Badge tone="slate">nonaktif</Badge>}
                    </p>
                    <p className="text-xs text-slate-500">
                      {[i.sku && `SKU ${i.sku}`, i.brand, i.isSerialized && "berserial"].filter(Boolean).join(" · ") || "–"}
                    </p>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{i.category}</td>
                  <td className={cn("px-4 py-2.5 text-right font-semibold tabular-nums", i.balance < 0 ? "text-red-700" : "text-slate-900")}>
                    {formatQty(i.balance)} <span className="text-xs font-normal text-slate-500">{i.unit}</span>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">{i.minStock ? formatQty(i.minStock) : "–"}</td>
                  <td className="px-4 py-2.5">
                    <StockLevelBadge level={i.level} />
                  </td>
                  <td className="px-4 py-2.5">
                    {perms.canManage && (
                      <div className="flex justify-end gap-1">
                        <Button size="icon" variant="ghost" title="Catat mutasi" aria-label="Catat mutasi" onClick={() => setDialog({ kind: "move", item: i })}>
                          <ArrowDownUp className="size-4" />
                        </Button>
                        <Button size="icon" variant="ghost" title="Riwayat" aria-label="Riwayat" onClick={() => setDialog({ kind: "history", item: i })}>
                          <History className="size-4" />
                        </Button>
                        <Button size="icon" variant="ghost" title="Ubah" aria-label="Ubah" onClick={() => setDialog({ kind: "edit", item: i })}>
                          <Pencil className="size-4" />
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {dialog?.kind === "edit" && <ItemDialog item={dialog.item} categories={categories} onClose={close} />}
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
              className="mr-auto text-red-600"
              loading={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: `Hapus ${item!.name}?`, message: "Barang yang sudah punya mutasi tidak bisa dihapus (nonaktifkan saja).", confirmLabel: "Hapus barang", destructive: true })) remove.mutate(undefined);
              }}
            >
              <Trash2 className="size-4" /> Hapus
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
        <Field label="Merek">{(id) => <Input id={id} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} />}</Field>
        <Field label="SKU / kode barang">{(id) => <Input id={id} value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />}</Field>
        <Field label="Satuan">{(id) => <Input id={id} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="pcs, m, roll" />}</Field>
        <Field label="Stok minimum" hint="Di bawah/sama dengan angka ini dianggap menipis">
          {(id) => <Input id={id} inputMode="decimal" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value })} />}
        </Field>
        {!editing && (
          <Field label="Stok awal" hint="Opsional, dicatat sebagai mutasi masuk">
            {(id) => <Input id={id} inputMode="decimal" value={form.openingQty} onChange={(e) => setForm({ ...form, openingQty: e.target.value })} />}
          </Field>
        )}
        <Field label="Catatan" className="sm:col-span-2">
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

function ItemHistoryDialog({ item, onClose }: { item: InventoryItem; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const history = useQuery(movementsQuery({ itemId: item.id, page, pageSize: 20 }));
  return (
    <Dialog open wide onClose={onClose} title={`Riwayat ${item.name}`} description={`Saldo sekarang ${formatQty(item.balance)} ${item.unit}`}>
      {history.isPending ? (
        <LoadingBlock />
      ) : history.isError ? (
        <ErrorBlock error={history.error} />
      ) : history.data.items.length === 0 ? (
        <p className="text-sm text-slate-500">Belum ada mutasi.</p>
      ) : (
        <div className="-mx-5">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2">Tanggal</th>
                <th className="px-2 py-2">Jenis</th>
                <th className="px-2 py-2 text-right">Jumlah</th>
                <th className="px-2 py-2 text-right">Saldo</th>
                <th className="px-5 py-2">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.data.items.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap px-5 py-2 text-slate-600">{formatDateTime(m.movedAt)}</td>
                  <td className="px-2 py-2">
                    <MovementTypeBadge type={m.type} />
                  </td>
                  <td className="px-2 py-2 text-right">
                    <SignedQty type={m.type} qty={m.qty} />
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{formatQty(m.balanceAfter)}</td>
                  <td className="px-5 py-2 text-xs text-slate-600">
                    {[m.staffName, m.customerCode && `${m.customerCode} ${m.customerName ?? ""}`, m.supplierName, m.refCode, m.notes].filter(Boolean).join(" · ") || "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={20} total={history.data.total} onPage={setPage} />
        </div>
      )}
    </Dialog>
  );
}
