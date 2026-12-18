/** Tab Supplier: daftar pemasok untuk RAB & mutasi masuk. */
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, DataTable, Dialog, EmptyState, Field, Input, Textarea, type Column } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { INVENTORY_KEYS, suppliersQuery, type Supplier } from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { cn } from "../../lib/utils";
import { useDialogState } from "../finance/return-focus";
import { CELL_LINK, DANGER_GHOST } from "./shared";

const supplierColumns = (onEdit: (s: Supplier) => void): Column<Supplier>[] => [
  {
    key: "name",
    header: "Supplier",
    mobile: "title",
    cell: (s) => (
      <div className="min-w-0">
        <p className="font-medium text-ink">{s.name}</p>
        {s.notes && <p className="text-xs text-ink-muted">{s.notes}</p>}
      </div>
    ),
  },
  { key: "contact", header: "Kontak", mobile: "meta", cell: (s) => s.contact ?? "–" },
  {
    key: "url",
    header: "Tautan toko",
    mobile: "meta",
    cell: (s) =>
      s.url ? (
        // Ikon panah keluar: tautan ini membuka situs toko di luar ERP (tab baru)
        <a href={s.url} target="_blank" rel="noopener noreferrer" className={cn(CELL_LINK, "inline-flex items-center gap-1")}>
          Buka toko <ExternalLink className="size-3.5" aria-hidden />
          <span className="sr-only">{s.name} (tab baru)</span>
        </a>
      ) : (
        "–"
      ),
  },
  { key: "count", header: "Jumlah RAB", numeric: true, mobile: "meta", cell: (s) => <span>{s.purchaseCount ?? 0} RAB</span> },
  {
    key: "actions",
    header: <span className="sr-only">Aksi</span>,
    mobile: "meta",
    cell: (s) => (
      <div className="flex justify-end">
        <Button size="icon" variant="ghost" aria-label={`Ubah ${s.name}`} title="Ubah" onClick={() => onEdit(s)}>
          <Pencil className="size-4" aria-hidden />
        </Button>
      </div>
    ),
  },
];

export function SuppliersTab() {
  const list = useQuery(suppliersQuery);
  // Fokus kembali ke tombol pembuka bila dialog ditutup lewat Batal atau Tutup
  const [dialog, setDialog, closeDialog] = useDialogState<{ supplier: Supplier | null }>();
  const add = () => setDialog({ supplier: null });

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={add}>
          <Plus className="size-4" aria-hidden /> Tambah supplier
        </Button>
      </div>
      <DataTable
        label="Daftar supplier"
        columns={supplierColumns((supplier) => setDialog({ supplier }))}
        rows={list.data}
        rowKey={(s) => s.id}
        loading={list.isPending}
        error={list.error ?? undefined}
        onRetry={() => void list.refetch()}
        empty={
          <EmptyState
            title="Belum ada supplier"
            action={
              <Button size="sm" onClick={add}>
                Tambah supplier
              </Button>
            }
          >
            Catat toko atau pemasok tempat membeli perangkat dan material.
          </EmptyState>
        }
      />
      {dialog && <SupplierDialog supplier={dialog.supplier} onClose={closeDialog} />}
    </>
  );
}

function SupplierDialog({ supplier, onClose }: { supplier: Supplier | null; onClose: () => void }) {
  const editing = Boolean(supplier);
  const [form, setForm] = useState({
    name: supplier?.name ?? "",
    contact: supplier?.contact ?? "",
    url: supplier?.url ?? "",
    notes: supplier?.notes ?? "",
  });
  const save = useApiMutation({
    fn: () =>
      editing
        ? api(`/inventory/suppliers/${supplier!.id}`, { method: "PATCH", body: form })
        : api("/inventory/suppliers", { method: "POST", body: form }),
    invalidate: INVENTORY_KEYS,
    success: editing ? "Supplier disimpan" : "Supplier ditambahkan",
    onSuccess: onClose,
  });
  const { confirm } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/inventory/suppliers/${supplier!.id}`, { method: "DELETE" }),
    invalidate: INVENTORY_KEYS,
    success: "Supplier dihapus",
    onSuccess: onClose,
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={editing ? `Ubah ${supplier!.name}` : "Tambah supplier"}
      footer={
        <>
          {editing && (
            <Button
              variant="ghost"
              className={DANGER_GHOST}
              loading={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: `Hapus supplier ${supplier!.name}?`, confirmLabel: "Hapus supplier", destructive: true })) remove.mutate(undefined);
              }}
            >
              <Trash2 className="size-4" aria-hidden /> Hapus supplier
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.name.trim()} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Nama supplier">{(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="Kontak, telepon atau WhatsApp (opsional)">{(id) => <Input id={id} value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} />}</Field>
        <Field label="Tautan toko (opsional)" hint="Alamat situs toko, mis. halaman toko di marketplace">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} type="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://" />}
        </Field>
        <Field label="Catatan (opsional)">{(id) => <Textarea id={id} rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}
