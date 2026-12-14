/** Widget dashboard "Stok menipis": barang habis/di bawah stok minimum (hanya untuk role yang boleh melihat barang). */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui";
import { itemsQuery } from "../../lib/inventory";
import { formatQty, StockLevelBadge, useInventoryPermissions } from "./shared";

const MAX_ROWS = 6;

export function LowStockWidget() {
  const perms = useInventoryPermissions();
  const low = useQuery({ ...itemsQuery({ low: "1", active: "1" }), enabled: perms.canReadItems });
  if (!perms.canReadItems) return null;
  const rows = low.data ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Stok menipis</CardTitle>
        <Link to="/inventory" className="text-sm font-medium text-brand-700 hover:underline">
          Buka inventaris
        </Link>
      </CardHeader>
      <CardContent>
        {low.isPending ? (
          <p className="text-sm text-slate-400">Memuat…</p>
        ) : low.isError ? (
          <p className="text-sm text-red-600">Gagal memuat data stok.</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-slate-500">Semua stok masih aman.</p>
        ) : (
          <>
            <ul className="divide-y divide-slate-100 text-sm">
              {rows.slice(0, MAX_ROWS).map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0 truncate font-medium text-slate-800">{i.name}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="tabular-nums text-slate-600">
                      {formatQty(i.balance)}/{formatQty(i.minStock)} {i.unit}
                    </span>
                    <StockLevelBadge level={i.level} />
                  </span>
                </li>
              ))}
            </ul>
            {rows.length > MAX_ROWS && <p className="mt-2 text-xs text-slate-500">dan {rows.length - MAX_ROWS} barang lain</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
