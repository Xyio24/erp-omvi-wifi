/** Tab Mutasi: semua mutasi stok (masuk/keluar/kembali/penyesuaian) dengan filter. Khusus admin. */
import { STOCK_MOVEMENT_LABELS, STOCK_MOVEMENT_TYPES, type StockMovementType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Button, DataTable, EmptyState, Field, FilterBar, FilteredEmptyState, Input, QuerySelect, Select, type Column } from "../../components/ui";
import { itemsQuery, movementsQuery, type MovementFilters, type StockMovement } from "../../lib/inventory";
import { formatDateTime } from "../../lib/utils";
import { useDialogState } from "../finance/return-focus";
import { MovementDialog } from "./movement-dialog";
import { CELL_LINK, formatQty, MovementTypeText, SignedQty, StaffSelect, TablePagination } from "./shared";

const PAGE_SIZE = 50;

const COLUMNS: Column<StockMovement>[] = [
  {
    key: "at",
    header: "Tanggal",
    mobile: "meta",
    className: "whitespace-nowrap",
    cell: (m) => (
      <>
        {formatDateTime(m.movedAt)}
        {m.createdByName && <span className="block text-xs text-ink-muted">oleh {m.createdByName}</span>}
      </>
    ),
  },
  { key: "item", header: "Barang", mobile: "title", cell: (m) => <span className="font-medium text-ink">{m.itemName}</span> },
  { key: "type", header: "Jenis", mobile: "meta", cell: (m) => <MovementTypeText type={m.type} /> },
  { key: "qty", header: "Jumlah", numeric: true, mobile: "title", className: "whitespace-nowrap", cell: (m) => <SignedQty type={m.type} qty={m.qty} unit={m.itemUnit} /> },
  { key: "after", header: "Saldo", numeric: true, mobile: "meta", cell: (m) => <span className="text-ink-muted">saldo {formatQty(m.balanceAfter)}</span> },
  {
    key: "party",
    header: "Teknisi, pelanggan, atau asal",
    mobile: "meta",
    cell: (m) =>
      !m.staffName && !m.customerId && !m.supplierName && !m.refCode ? (
        "–"
      ) : (
        <span className="flex flex-col">
          {m.staffName && <span>{m.staffName}</span>}
          {m.customerId && (
            <Link to="/customers/$customerId" params={{ customerId: m.customerId }} className={CELL_LINK}>
              <span className="font-mono text-xs">{m.customerCode}</span>&nbsp;{m.customerName}
            </Link>
          )}
          {m.supplierName && <span>{m.supplierName}</span>}
          {m.refCode && <span className="font-mono text-xs text-ink-muted">{m.refCode}</span>}
        </span>
      ),
  },
  { key: "notes", header: "Catatan", mobile: "meta", cell: (m) => <span className="text-xs">{m.notes ?? "–"}</span> },
];

export function MovementsTab() {
  const [filters, setFilters] = useState<MovementFilters>({});
  const [page, setPage] = useState(1);
  const list = useQuery(movementsQuery({ ...filters, page, pageSize: PAGE_SIZE }));
  const items = useQuery(itemsQuery({ active: "all" }));
  // Fokus kembali ke "Catat mutasi" bila dialog ditutup lewat Batal atau Tutup
  const [adding, openAdding, closeAdding] = useDialogState<true>();
  const set = (patch: Partial<MovementFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const activeCount = Object.values(filters).filter(Boolean).length;
  const clear = () => set({ itemId: undefined, type: undefined, staffId: undefined, from: undefined, to: undefined });

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={() => openAdding(true)}>
          <Plus className="size-4" aria-hidden /> Catat mutasi
        </Button>
      </div>
      <FilterBar
        filters={
          <>
            <Field label="Barang" className="w-full sm:w-56">
              {(id) => (
                <QuerySelect
                  id={id}
                  query={items}
                  placeholder="Semua barang"
                  emptyLabel="Belum ada barang"
                  optionValue={(i) => i.id}
                  optionLabel={(i) => `${i.name}${i.brand ? ` (${i.brand})` : ""}`}
                  value={filters.itemId ?? ""}
                  onChange={(e) => set({ itemId: e.target.value || undefined })}
                />
              )}
            </Field>
            <Field label="Jenis mutasi" className="w-full sm:w-40">
              {(id) => (
                <Select id={id} value={filters.type ?? ""} onChange={(e) => set({ type: (e.target.value || undefined) as StockMovementType | undefined })}>
                  <option value="">Semua jenis</option>
                  {STOCK_MOVEMENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {STOCK_MOVEMENT_LABELS[t]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Pegawai" className="w-full sm:w-48">
              {(id) => <StaffSelect id={id} value={filters.staffId ?? ""} onChange={(staffId) => set({ staffId: staffId || undefined })} placeholder="Semua pegawai" />}
            </Field>
            <Field label="Dari tanggal" className="w-full sm:w-40">
              {(id) => <Input id={id} type="date" value={filters.from ?? ""} max={filters.to} onChange={(e) => set({ from: e.target.value || undefined })} />}
            </Field>
            <Field label="Sampai tanggal" className="w-full sm:w-40">
              {(id) => <Input id={id} type="date" value={filters.to ?? ""} min={filters.from} onChange={(e) => set({ to: e.target.value || undefined })} />}
            </Field>
          </>
        }
        activeCount={activeCount}
        resultCount={list.data ? `${list.data.total} mutasi` : undefined}
        onClear={clear}
      />

      <DataTable
        label="Daftar mutasi stok"
        columns={COLUMNS}
        rows={list.data?.items}
        rowKey={(m) => m.id}
        loading={list.isPending}
        error={list.error ?? undefined}
        onRetry={() => void list.refetch()}
        empty={activeCount > 0 ? <FilteredEmptyState onClearFilter={clear} /> : <EmptyState title="Belum ada mutasi stok">Mutasi tercatat saat barang masuk, dibawa teknisi, dipakai di work order, atau dikoreksi.</EmptyState>}
        pagination={list.data && <TablePagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />}
      />

      {adding && <MovementDialog onClose={closeAdding} />}
    </>
  );
}
