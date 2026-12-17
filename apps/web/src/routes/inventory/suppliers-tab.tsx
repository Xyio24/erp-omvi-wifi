/** Tab Supplier: daftar pemasok untuk RAB & mutasi masuk. */
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Pencil, Plus, Store, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Card, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { INVENTORY_KEYS, suppliersQuery, type Supplier } from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";

export function SuppliersTab() {
  const list = useQuery(suppliersQuery);
  const [dialog, setDialog] = useState<{ supplier: Supplier | null } | null>(null);

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={() => setDialog({ supplier: null })}>
          <Plus className="size-4" /> Tambah supplier
        </Button>
      </div>
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<Store className="size-8" />} title="Belum ada supplier">
          Catat toko/pemasok tempat membeli perangkat dan material.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Supplier</th>
                <th className="px-4 py-2.5">Kontak</th>
                <th className="px-4 py-2.5">Tautan</th>
                <th className="px-4 py-2.5 text-right">RAB</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-900">{s.name}</p>
                    {s.notes && <p className="text-xs text-slate-500">{s.notes}</p>}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{s.contact ?? "–"}</td>
                  <td className="px-4 py-2.5">
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-700 hover:underline">
                        Buka <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      "–"
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{s.purchaseCount ?? 0}</td>
                  <td className="px-4 py-2.5 text-right">
                    <Button size="icon" variant="ghost" aria-label="Ubah" title="Ubah" onClick={() => setDialog({ supplier: s })}>
                      <Pencil className="size-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {dialog && <SupplierDialog supplier={dialog.supplier} onClose={() => setDialog(null)} />}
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
              className="mr-auto text-red-600"
              loading={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: `Hapus supplier ${supplier!.name}?`, confirmLabel: "Hapus supplier", destructive: true })) remove.mutate(undefined);
              }}
            >
              <Trash2 className="size-4" /> Hapus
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
        <Field label="Kontak (telepon / WhatsApp)">{(id) => <Input id={id} value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} />}</Field>
        <Field label="Tautan toko (opsional)">
          {(id) => <Input id={id} type="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://" />}
        </Field>
        <Field label="Catatan">{(id) => <Textarea id={id} rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}
