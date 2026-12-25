/** Dialog catat mutasi stok: masuk, keluar (ke teknisi/pelanggan), kembali, penyesuaian. */
import { STOCK_MOVEMENT_LABELS, STOCK_MOVEMENT_TYPES, type StockMovementType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Dialog, Field, Input, QuerySelect, SegmentedControl, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { INVENTORY_KEYS, itemsQuery, suppliersQuery, type InventoryItem } from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { CustomerPicker, formatQty, parseNumberInput, StaffSelect, todayLocal, useInventoryPermissions } from "./shared";

const TYPE_HINT: Record<StockMovementType, string> = {
  in: "Barang datang dari supplier / pembelian langsung.",
  out: "Barang dibawa teknisi atau dipakai di pelanggan. Stok tidak boleh minus.",
  return: "Sisa barang dikembalikan teknisi / ditarik dari pelanggan.",
  adjust: "Koreksi stock opname (boleh minus). Alasan wajib diisi.",
};

export function MovementDialog({
  onClose,
  item: fixedItem,
  initialType = "in",
}: {
  onClose: () => void;
  item?: InventoryItem;
  initialType?: StockMovementType;
}) {
  const perms = useInventoryPermissions();
  const items = useQuery({ ...itemsQuery({}), enabled: !fixedItem });
  const suppliers = useQuery({ ...suppliersQuery, enabled: perms.canManage });
  const [form, setForm] = useState({
    itemId: fixedItem?.id ?? "",
    type: initialType,
    qty: "",
    staffId: "",
    customer: null as { id: string; label: string } | null,
    supplierId: "",
    movedOn: todayLocal(),
    notes: "",
  });
  const item = fixedItem ?? items.data?.find((i) => i.id === form.itemId);
  const qty = parseNumberInput(form.qty);

  const save = useApiMutation({
    fn: () =>
      api("/inventory/movements", {
        method: "POST",
        body: {
          itemId: form.itemId,
          type: form.type,
          qty,
          staffId: form.type === "out" || form.type === "return" ? form.staffId || null : null,
          customerId: form.type === "out" || form.type === "return" ? (form.customer?.id ?? null) : null,
          supplierId: form.type === "in" ? form.supplierId || null : null,
          movedOn: form.movedOn,
          notes: form.notes,
        },
      }),
    invalidate: INVENTORY_KEYS,
    success: "Mutasi stok dicatat",
    onSuccess: onClose,
  });

  const needsRecipient = form.type === "out" || form.type === "return";
  const valid =
    form.itemId &&
    Number.isFinite(qty) &&
    (form.type === "adjust" ? qty !== 0 && form.notes.trim() : qty > 0) &&
    (!needsRecipient || form.staffId || form.customer);
  const after = item && Number.isFinite(qty) ? item.balance + (form.type === "out" ? -qty : qty) : null;

  return (
    <Dialog
      open
      onClose={onClose}
      title="Catat mutasi stok"
      description={TYPE_HINT[form.type]}
      footer={
        <>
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
        <div className="space-y-1.5 sm:col-span-2">
          <p aria-hidden className="text-sm font-medium text-ink">
            Jenis
          </p>
          <SegmentedControl
            label="Jenis mutasi"
            options={STOCK_MOVEMENT_TYPES.map((t) => ({ value: t, label: STOCK_MOVEMENT_LABELS[t] }))}
            value={form.type}
            onChange={(type) => setForm({ ...form, type })}
          />
        </div>
        <Field label="Barang" className="sm:col-span-2" hint={item ? `Saldo sekarang ${formatQty(item.balance)} ${item.unit}` : undefined}>
          {(id, describedBy) =>
            fixedItem ? (
              <Input id={id} aria-describedby={describedBy} value={`${fixedItem.name}${fixedItem.brand ? ` (${fixedItem.brand})` : ""}`} disabled />
            ) : (
              <QuerySelect
                id={id}
                aria-describedby={describedBy}
                query={items}
                placeholder="Pilih barang"
                emptyLabel="Belum ada barang aktif"
                optionValue={(i) => i.id}
                optionLabel={(i) => `${i.name}${i.brand ? ` (${i.brand})` : ""} · ${formatQty(i.balance)} ${i.unit}`}
                value={form.itemId}
                onChange={(e) => setForm({ ...form, itemId: e.target.value })}
              />
            )
          }
        </Field>
        <Field
          label={form.type === "adjust" ? "Jumlah (+/−)" : "Jumlah"}
          hint={after !== null ? `Saldo setelah mutasi: ${formatQty(after)} ${item!.unit}` : undefined}
          error={after !== null && after < 0 && form.type === "out" ? "Stok tidak cukup" : undefined}
        >
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} inputMode="decimal" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />}
        </Field>
        <Field label="Tanggal">
          {(id) => <Input id={id} type="date" max={todayLocal()} value={form.movedOn} onChange={(e) => setForm({ ...form, movedOn: e.target.value })} />}
        </Field>
        {needsRecipient && (
          <>
            <Field label={form.type === "out" ? "Dibawa teknisi" : "Dikembalikan oleh"}>
              {(id) => <StaffSelect id={id} value={form.staffId} onChange={(staffId) => setForm({ ...form, staffId })} placeholder="Tidak ada" />}
            </Field>
            <Field label="Pelanggan" hint="Opsional bila sudah memilih teknisi">
              {(id) => <CustomerPicker id={id} value={form.customer} onChange={(customer) => setForm({ ...form, customer })} />}
            </Field>
          </>
        )}
        {form.type === "in" && (
          <Field label="Supplier (opsional)" className="sm:col-span-2">
            {(id) => (
              <QuerySelect
                id={id}
                query={suppliers}
                placeholder="Tidak dicatat"
                emptyLabel="Belum ada supplier"
                optionValue={(s) => s.id}
                optionLabel={(s) => s.name}
                value={form.supplierId}
                onChange={(e) => setForm({ ...form, supplierId: e.target.value })}
              />
            )}
          </Field>
        )}
        <Field label={form.type === "adjust" ? "Alasan (wajib)" : "Catatan"} className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}
        </Field>
      </div>
    </Dialog>
  );
}
