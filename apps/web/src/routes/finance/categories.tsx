/** Tab Kategori: kategori kas. Kategori sistem dilindungi (dipakai modul lain). */
import { CATEGORY_DIRECTION_LABELS, CATEGORY_DIRECTIONS, type CategoryDirection } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Lock, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Checkbox, DataTable, Dialog, EmptyState, Field, Input, Select, StatusTag, type Column } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { StatusMeta } from "../../lib/status";
import { LEDGER_FLAG } from "../../lib/status";
import { useDialogState } from "./return-focus";
import { categoriesQuery, FINANCE_KEYS, useFinanceRole } from "./shared";
import type { CashCategory } from "./types";

const NOT_IN_PNL: StatusMeta = { label: "Tidak masuk laba rugi", family: "neutral" };
const AUTOMATIC: StatusMeta = { label: "Otomatis", family: "info" };

function CategoryDialog({ category, onClose }: { category: CashCategory | null; onClose: () => void }) {
  const editing = Boolean(category);
  const [form, setForm] = useState({
    name: category?.name ?? "",
    direction: (category?.direction ?? "out") as CategoryDirection,
    excludeFromPnl: category?.excludeFromPnl ?? false,
    active: category?.active ?? true,
  });
  const save = useApiMutation({
    fn: () => api(editing ? `/finance/categories/${category!.id}` : "/finance/categories", { method: editing ? "PATCH" : "POST", body: form }),
    invalidate: FINANCE_KEYS,
    success: editing ? "Kategori disimpan" : "Kategori ditambahkan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={editing ? `Ubah ${category!.name}` : "Tambah kategori"}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.name.trim()} onClick={() => save.mutate(undefined)}>
            {editing ? "Simpan perubahan" : "Tambah kategori"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Nama kategori">{(id) => <Input id={id} maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="Dipakai untuk">
          {(id) => (
            <Select id={id} value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value as CategoryDirection })}>
              {CATEGORY_DIRECTIONS.map((d) => (
                <option key={d} value={d}>
                  {CATEGORY_DIRECTION_LABELS[d]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Checkbox
          label="Jangan hitung di laba rugi (mis. modal, prive)"
          checked={form.excludeFromPnl}
          onChange={(e) => setForm({ ...form, excludeFromPnl: e.target.checked })}
        />
        {editing && <Checkbox label="Aktif" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />}
      </div>
    </Dialog>
  );
}

export function CategoriesTab() {
  const { isManager } = useFinanceRole();
  const { confirm } = useConfirm();
  const list = useQuery(categoriesQuery);
  const [dialog, setDialog, closeDialog] = useDialogState<{ category: CashCategory | null }>();
  const del = useApiMutation({
    fn: (c: CashCategory) => api(`/finance/categories/${c.id}`, { method: "DELETE" }),
    invalidate: FINANCE_KEYS,
    success: "Kategori dihapus",
  });

  async function askDelete(c: CashCategory) {
    const ok = await confirm({
      title: "Hapus kategori?",
      message: `Kategori "${c.name}" belum dipakai transaksi mana pun.`,
      confirmLabel: "Hapus kategori",
      destructive: true,
    });
    if (ok) del.mutate(c);
  }

  const columns: Column<CashCategory>[] = [
    {
      key: "name",
      header: "Nama",
      mobile: "title",
      cell: (c) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          {c.system && (
            <>
              <Lock className="size-3.5 text-ink-muted" aria-hidden />
              <span className="sr-only">Kategori sistem: </span>
            </>
          )}
          {/* Nonaktif: dicoret DAN diberi label, bukan hanya warna redup */}
          <span className={c.active ? "font-medium text-ink" : "font-medium text-ink line-through"}>{c.name}</span>
          {!c.active && <StatusTag meta={LEDGER_FLAG.inactive} />}
          {c.excludeFromPnl && <StatusTag meta={NOT_IN_PNL} />}
          {c.system && !c.manualEntry && <StatusTag meta={AUTOMATIC} />}
        </span>
      ),
    },
    { key: "direction", header: "Untuk", mobile: "meta", cell: (c) => CATEGORY_DIRECTION_LABELS[c.direction] },
    {
      key: "tx",
      header: "Transaksi",
      numeric: true,
      mobile: "meta",
      cell: (c) => (
        <>
          {new Intl.NumberFormat("id-ID").format(c.txCount)}
          <span className="md:hidden"> transaksi</span>
        </>
      ),
    },
    ...(isManager
      ? [
          {
            key: "actions",
            header: <span className="sr-only">Aksi</span>,
            mobile: "meta" as const,
            cell: (c: CashCategory) =>
              c.system ? null : (
                <div className="flex justify-end gap-1">
                  <Button size="icon" variant="ghost" aria-label={`Ubah ${c.name}`} onClick={() => setDialog({ category: c })}>
                    <Pencil className="size-4" aria-hidden />
                  </Button>
                  {c.txCount === 0 && (
                    <Button size="icon" variant="ghost" aria-label={`Hapus ${c.name}`} loading={del.isPending && del.variables?.id === c.id} onClick={() => void askDelete(c)}>
                      <Trash2 className="size-4 text-danger" aria-hidden />
                    </Button>
                  )}
                </div>
              ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Kategori bergembok dipakai otomatis oleh modul lain dan tidak bisa diubah.</p>
        {isManager && (
          <Button onClick={() => setDialog({ category: null })}>
            <Plus className="size-4" aria-hidden /> Tambah kategori
          </Button>
        )}
      </div>
      <DataTable
        label="Daftar kategori kas"
        columns={columns}
        rows={list.data}
        rowKey={(c) => c.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        density="compact"
        empty={
          <EmptyState icon={<Tags className="size-8" aria-hidden />} title="Belum ada kategori">
            Kategori membantu memisahkan pengeluaran di laporan laba rugi.
          </EmptyState>
        }
      />
      {dialog && <CategoryDialog category={dialog.category} onClose={() => closeDialog()} />}
    </div>
  );
}
