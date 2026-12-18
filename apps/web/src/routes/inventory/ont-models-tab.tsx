/** Tab Model ONT (tab "Bank" di sheet lama): nama, prefix kode aset, counter nomor terakhir, template provisioning. */
import { formatAssetCode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, DataTable, Dialog, EmptyState, Field, Input, Textarea, type Column } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { INVENTORY_KEYS, ontModelsQuery, type OntModel } from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { useDialogState } from "../finance/return-focus";
import { DANGER_GHOST, useInventoryPermissions } from "./shared";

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
  // Fokus kembali ke tombol pembuka bila dialog ditutup lewat Batal atau Tutup
  const [dialog, setDialog, closeDialog] = useDialogState<{ model: OntModel | null }>();
  const add = () => setDialog({ model: null });

  const columns: Column<OntModel>[] = [
    {
      key: "name",
      header: "Model",
      mobile: "title",
      cell: (m) => (
        <div className="min-w-0">
          <p className="font-medium text-ink">{m.name}</p>
          <p className="text-xs text-ink-muted">{[m.brand, m.category].filter(Boolean).join(" · ") || "–"}</p>
        </div>
      ),
    },
    { key: "prefix", header: "Prefix", mobile: "meta", cell: (m) => <span className="font-mono">{m.prefix}</span> },
    { key: "next", header: "Kode berikutnya", mobile: "meta", cell: (m) => <span className="font-mono">{nextCode(m.prefix, m.lastNumber)}</span> },
    { key: "stock", header: "Stok", numeric: true, mobile: "title", cell: (m) => <span>{m.stockCount} stok</span> },
    { key: "installed", header: "Terpasang", numeric: true, mobile: "meta", cell: (m) => <span>{m.installedCount} terpasang</span> },
    { key: "total", header: "Total", numeric: true, mobile: "meta", cell: (m) => <span>{m.deviceCount} total</span> },
    { key: "template", header: "Template", mobile: "meta", cell: (m) => <span className="text-ink-muted">template {m.provisioningTemplate ? "khusus" : "bawaan"}</span> },
    ...(perms.canManage
      ? [
          {
            key: "actions",
            header: <span className="sr-only">Aksi</span>,
            mobile: "meta" as const,
            cell: (m: OntModel) => (
              <div className="flex justify-end">
                <Button size="icon" variant="ghost" aria-label={`Ubah ${m.name}`} title="Ubah" onClick={() => setDialog({ model: m })}>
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
        <div className="mb-4 flex justify-end">
          <Button onClick={add}>
            <Plus className="size-4" aria-hidden /> Tambah model
          </Button>
        </div>
      )}
      <DataTable
        label="Daftar model ONT"
        columns={columns}
        rows={list.data}
        rowKey={(m) => m.id}
        loading={list.isPending}
        error={list.error ?? undefined}
        onRetry={() => void list.refetch()}
        empty={
          <EmptyState
            title="Belum ada model ONT"
            action={
              perms.canManage ? (
                <Button size="sm" onClick={add}>
                  Tambah model
                </Button>
              ) : undefined
            }
          >
            Model menentukan prefix kode aset, mis. prefix F609V3 menghasilkan F609V3-001.
          </EmptyState>
        }
      />
      {dialog && <OntModelDialog model={dialog.model} onClose={closeDialog} />}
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
              className={DANGER_GHOST}
              loading={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: `Hapus model ${model!.name}?`, confirmLabel: "Hapus model", destructive: true })) remove.mutate(undefined);
              }}
            >
              <Trash2 className="size-4" aria-hidden /> Hapus model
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
        {/* Huruf besar sengaja dipertahankan: prefix menjadi bagian kode aset yang dicetak di label perangkat */}
        <Field label="Prefix kode aset" hint={prefixLocked ? "Tidak bisa diubah: sudah ada ONT dengan prefix ini" : `Kode berikutnya: ${nextCode(form.prefix, Number.isInteger(lastNumber) ? lastNumber : 0)}`}>
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} className="font-mono uppercase" disabled={prefixLocked} value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} placeholder="F609V3" />
          )}
        </Field>
        <Field label="Merek (opsional)">{(id) => <Input id={id} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} placeholder="ZTE" />}</Field>
        <Field label="Kategori (opsional)">{(id) => <Input id={id} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="ZTE Single-Band" />}</Field>
        <Field label="Nomor terakhir terpakai" hint="Lanjutan nomor dari sheet lama; hanya boleh naik">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} inputMode="numeric" value={form.lastNumber} onChange={(e) => setForm({ ...form, lastNumber: e.target.value })} />}
        </Field>
        <Field label="Template provisioning OLT (opsional)" className="sm:col-span-2" hint="Kosongkan untuk memakai template bawaan.">
          {(id, describedBy) => (
            <Textarea
              aria-describedby={describedBy}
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
