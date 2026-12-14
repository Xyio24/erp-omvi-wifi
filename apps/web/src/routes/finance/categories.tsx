/** Tab Kategori: kategori kas. Kategori sistem dilindungi (dipakai modul lain). */
import { CATEGORY_DIRECTION_LABELS, CATEGORY_DIRECTIONS, type CategoryDirection } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Lock, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Checkbox, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { categoriesQuery, DataTable, FINANCE_KEYS, Td, Th, useFinanceRole } from "./shared";
import type { CashCategory } from "./types";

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
            Simpan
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
  const list = useQuery(categoriesQuery);
  const [dialog, setDialog] = useState<{ category: CashCategory | null } | null>(null);
  const del = useApiMutation({
    fn: (c: CashCategory) => api(`/finance/categories/${c.id}`, { method: "DELETE" }),
    invalidate: FINANCE_KEYS,
    success: "Kategori dihapus",
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">Kategori bergembok dipakai otomatis oleh modul lain dan tidak bisa diubah.</p>
        {isManager && (
          <Button onClick={() => setDialog({ category: null })}>
            <Plus className="size-4" /> Tambah kategori
          </Button>
        )}
      </div>
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<Tags className="size-8" />} title="Belum ada kategori" />
      ) : (
        <DataTable
          head={
            <tr>
              <Th>Nama</Th>
              <Th>Untuk</Th>
              <Th right>Transaksi</Th>
              {isManager && <Th />}
            </tr>
          }
        >
          {list.data.map((c) => (
            <tr key={c.id} className={c.active ? undefined : "text-slate-400"}>
              <Td>
                <span className="inline-flex flex-wrap items-center gap-1.5 font-medium">
                  {c.system && <Lock className="size-3.5 text-slate-400" aria-label="Kategori sistem" />}
                  {c.name}
                  {!c.active && <Badge tone="red">nonaktif</Badge>}
                  {c.excludeFromPnl && <Badge tone="slate">tidak masuk laba rugi</Badge>}
                  {c.system && !c.manualEntry && <Badge tone="blue">otomatis</Badge>}
                </span>
              </Td>
              <Td>{CATEGORY_DIRECTION_LABELS[c.direction]}</Td>
              <Td right>{c.txCount}</Td>
              {isManager && (
                <Td right>
                  {!c.system && (
                    <div className="flex justify-end gap-1">
                      <Button size="icon" variant="ghost" aria-label={`Ubah ${c.name}`} onClick={() => setDialog({ category: c })}>
                        <Pencil className="size-4" />
                      </Button>
                      {c.txCount === 0 && (
                        <Button size="icon" variant="ghost" aria-label={`Hapus ${c.name}`} loading={del.isPending} onClick={() => del.mutate(c)}>
                          <Trash2 className="size-4 text-red-600" />
                        </Button>
                      )}
                    </div>
                  )}
                </Td>
              )}
            </tr>
          ))}
        </DataTable>
      )}
      {dialog && <CategoryDialog category={dialog.category} onClose={() => setDialog(null)} />}
    </div>
  );
}
