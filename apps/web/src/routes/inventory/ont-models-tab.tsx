/** Tab Model ONT (tab "Bank" di sheet lama): nama, prefix kode aset, counter nomor terakhir, template provisioning. */
import { formatAssetCode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Cpu, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Card, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { INVENTORY_KEYS, ontModelsQuery, type OntModel } from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { useInventoryPermissions } from "./shared";

/** Kode aset berikutnya untuk ditampilkan (aman bila prefix belum valid). */
function nextCode(prefix: string, lastNumber: number): string {
  try {
    return formatAssetCode(prefix, lastNumber + 1);
  } catch {
    return "–";
  }
}

export function OntModelsTab() {
  const perms = useInventoryPermissions();
  const list = useQuery(ontModelsQuery);
  const [dialog, setDialog] = useState<{ model: OntModel | null } | null>(null);

  return (
    <>
      {perms.canManage && (
        <div className="mb-4 flex justify-end">
          <Button onClick={() => setDialog({ model: null })}>
            <Plus className="size-4" /> Tambah model
          </Button>
        </div>
      )}
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<Cpu className="size-8" />} title="Belum ada model ONT">
          Model menentukan prefix kode aset, mis. F609V3 → F609V3-001.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Model</th>
                <th className="px-4 py-2.5">Prefix</th>
                <th className="px-4 py-2.5">Kode berikutnya</th>
                <th className="px-4 py-2.5 text-right">Stok</th>
                <th className="px-4 py-2.5 text-right">Terpasang</th>
                <th className="px-4 py-2.5 text-right">Total</th>
                <th className="px-4 py-2.5">Template</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-900">{m.name}</p>
                    <p className="text-xs text-slate-500">{[m.brand, m.category].filter(Boolean).join(" · ") || "–"}</p>
                  </td>
                  <td className="px-4 py-2.5 font-mono">{m.prefix}</td>
                  <td className="px-4 py-2.5 font-mono text-brand-700">{nextCode(m.prefix, m.lastNumber)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{m.stockCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{m.installedCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{m.deviceCount}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{m.provisioningTemplate ? "Khusus" : "Bawaan"}</td>
                  <td className="px-4 py-2.5 text-right">
                    {perms.canManage && (
                      <Button size="icon" variant="ghost" aria-label="Ubah" title="Ubah" onClick={() => setDialog({ model: m })}>
                        <Pencil className="size-4" />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {dialog && <OntModelDialog model={dialog.model} onClose={() => setDialog(null)} />}
    </>
  );
}

function OntModelDialog({ model, onClose }: { model: OntModel | null; onClose: () => void }) {
  const editing = Boolean(model);
  const [form, setForm] = useState({
    name: model?.name ?? "",
    prefix: model?.prefix ?? "",
    brand: model?.brand ?? "",
    category: model?.category ?? "",
    lastNumber: String(model?.lastNumber ?? 0),
    provisioningTemplate: model?.provisioningTemplate ?? "",
  });
  const lastNumber = Number(form.lastNumber);
  const prefixLocked = editing && model!.deviceCount > 0;

  const save = useApiMutation({
    fn: () => {
      const body = {
        name: form.name,
        ...(prefixLocked ? {} : { prefix: form.prefix }),
        brand: form.brand,
        category: form.category,
        provisioningTemplate: form.provisioningTemplate,
        ...(Number.isInteger(lastNumber) && lastNumber !== (model?.lastNumber ?? 0) ? { lastNumber } : {}),
      };
      return editing ? api(`/inventory/ont-models/${model!.id}`, { method: "PATCH", body }) : api("/inventory/ont-models", { method: "POST", body });
    },
    invalidate: INVENTORY_KEYS,
    success: editing ? "Model ONT disimpan" : "Model ONT ditambahkan",
    onSuccess: onClose,
  });
  const { confirm } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/inventory/ont-models/${model!.id}`, { method: "DELETE" }),
    invalidate: INVENTORY_KEYS,
    success: "Model ONT dihapus",
    onSuccess: onClose,
  });

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={editing ? `Ubah ${model!.name}` : "Tambah model ONT"}
      footer={
        <>
          {editing && model!.deviceCount === 0 && (
            <Button
              variant="ghost"
              className="mr-auto text-red-600"
              loading={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: `Hapus model ${model!.name}?`, confirmLabel: "Hapus model", destructive: true })) remove.mutate(undefined);
              }}
            >
              <Trash2 className="size-4" /> Hapus
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button
            loading={save.isPending}
            disabled={!form.name.trim() || !form.prefix.trim() || !Number.isInteger(lastNumber) || lastNumber < (model?.lastNumber ?? 0)}
            onClick={() => save.mutate(undefined)}
          >
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama model">{(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="ZTE F609 - V3" />}</Field>
        <Field label="Prefix kode aset" hint={prefixLocked ? "Tidak bisa diubah: sudah ada ONT dengan prefix ini" : `Kode berikutnya: ${nextCode(form.prefix, Number.isInteger(lastNumber) ? lastNumber : 0)}`}>
          {(id) => (
            <Input id={id} className="font-mono uppercase" disabled={prefixLocked} value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} placeholder="F609V3" />
          )}
        </Field>
        <Field label="Merek">{(id) => <Input id={id} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} placeholder="ZTE" />}</Field>
        <Field label="Kategori">{(id) => <Input id={id} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="ZTE Single-Band" />}</Field>
        <Field label="Nomor terakhir terpakai" hint="Lanjutan counter dari sheet lama; hanya boleh naik">
          {(id) => <Input id={id} inputMode="numeric" value={form.lastNumber} onChange={(e) => setForm({ ...form, lastNumber: e.target.value })} />}
        </Field>
        <Field label="Template provisioning OLT (opsional)" className="sm:col-span-2" hint="Kosongkan untuk memakai template bawaan.">
          {(id) => (
            <Textarea
              id={id}
              rows={6}
              className="font-mono text-xs"
              value={form.provisioningTemplate}
              onChange={(e) => setForm({ ...form, provisioningTemplate: e.target.value })}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
