/** Tab Mutasi: semua mutasi stok (masuk/keluar/kembali/penyesuaian) dengan filter. Khusus admin. */
import { STOCK_MOVEMENT_LABELS, STOCK_MOVEMENT_TYPES, type StockMovementType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowDownUp, FilterX, Plus } from "lucide-react";
import { useState } from "react";
import { Button, Card, EmptyState, ErrorBlock, Input, LoadingBlock, Select } from "../../components/ui";
import { itemsQuery, movementsQuery, type MovementFilters } from "../../lib/inventory";
import { formatDateTime } from "../../lib/utils";
import { MovementDialog } from "./movement-dialog";
import { formatQty, MovementTypeBadge, Pagination, SignedQty, StaffSelect } from "./shared";

const PAGE_SIZE = 50;

export function MovementsTab() {
  const [filters, setFilters] = useState<MovementFilters>({});
  const [page, setPage] = useState(1);
  const list = useQuery(movementsQuery({ ...filters, page, pageSize: PAGE_SIZE }));
  const items = useQuery(itemsQuery({ active: "all" }));
  const [adding, setAdding] = useState(false);
  const set = (patch: Partial<MovementFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const hasFilter = Object.values(filters).some(Boolean);

  return (
    <>
      <Card className="mb-4 flex flex-wrap items-end gap-2 p-3">
        <Select className="w-full sm:w-56" aria-label="Barang" value={filters.itemId ?? ""} onChange={(e) => set({ itemId: e.target.value || undefined })}>
          <option value="">Semua barang</option>
          {(items.data ?? []).map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
              {i.brand ? ` (${i.brand})` : ""}
            </option>
          ))}
        </Select>
        <Select
          className="w-full sm:w-40"
          aria-label="Jenis mutasi"
          value={filters.type ?? ""}
          onChange={(e) => set({ type: (e.target.value || undefined) as StockMovementType | undefined })}
        >
          <option value="">Semua jenis</option>
          {STOCK_MOVEMENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {STOCK_MOVEMENT_LABELS[t]}
            </option>
          ))}
        </Select>
        <div className="w-full sm:w-48">
          <StaffSelect value={filters.staffId ?? ""} onChange={(staffId) => set({ staffId: staffId || undefined })} placeholder="Semua pegawai" />
        </div>
        <Input type="date" className="w-[calc(50%-0.25rem)] sm:w-36" aria-label="Dari tanggal" value={filters.from ?? ""} max={filters.to} onChange={(e) => set({ from: e.target.value || undefined })} />
        <Input type="date" className="w-[calc(50%-0.25rem)] sm:w-36" aria-label="Sampai tanggal" value={filters.to ?? ""} min={filters.from} onChange={(e) => set({ to: e.target.value || undefined })} />
        {hasFilter && (
          <Button variant="ghost" size="sm" onClick={() => set({ itemId: undefined, type: undefined, staffId: undefined, from: undefined, to: undefined })}>
            <FilterX className="size-4" /> Reset
          </Button>
        )}
        <div className="flex-1" />
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Catat mutasi
        </Button>
      </Card>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<ArrowDownUp className="size-8" />} title={hasFilter ? "Tidak ada mutasi yang cocok" : "Belum ada mutasi stok"} />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Tanggal</th>
                <th className="px-4 py-2.5">Barang</th>
                <th className="px-4 py-2.5">Jenis</th>
                <th className="px-4 py-2.5 text-right">Jumlah</th>
                <th className="px-4 py-2.5 text-right">Saldo</th>
                <th className="px-4 py-2.5">Teknisi / pelanggan / asal</th>
                <th className="px-4 py-2.5">Catatan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">
                    {formatDateTime(m.movedAt)}
                    {m.createdByName && <p className="text-xs text-slate-400">oleh {m.createdByName}</p>}
                  </td>
                  <td className="px-4 py-2.5 font-medium text-slate-900">{m.itemName}</td>
                  <td className="px-4 py-2.5">
                    <MovementTypeBadge type={m.type} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    <SignedQty type={m.type} qty={m.qty} unit={m.itemUnit} />
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{formatQty(m.balanceAfter)}</td>
                  <td className="px-4 py-2.5 text-slate-700">
                    {m.staffName && <p>{m.staffName}</p>}
                    {m.customerId && (
                      <Link to="/customers/$customerId" params={{ customerId: m.customerId }} className="text-brand-700 hover:underline">
                        <span className="font-mono text-xs">{m.customerCode}</span> {m.customerName}
                      </Link>
                    )}
                    {m.supplierName && <p>{m.supplierName}</p>}
                    {m.refCode && <p className="font-mono text-xs text-slate-500">{m.refCode}</p>}
                    {!m.staffName && !m.customerId && !m.supplierName && !m.refCode && <span className="text-slate-400">–</span>}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">{m.notes ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />
        </Card>
      )}

      {adding && <MovementDialog onClose={() => setAdding(false)} />}
    </>
  );
}
