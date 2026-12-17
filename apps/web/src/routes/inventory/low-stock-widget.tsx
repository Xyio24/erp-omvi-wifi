/** Widget dashboard "Stok menipis": barang habis/di bawah stok minimum (hanya untuk role yang boleh melihat barang). */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle, ErrorState, LoadingState } from "../../components/ui";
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
      <CardHeader className="items-center">
        <CardTitle>Stok menipis</CardTitle>
        {/* 44px di layar sentuh tanpa mengubah kepadatan desktop (temuan QA 7a: 97x21) */}
        <Link
          to="/inventory"
          className="text-sm font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          Buka inventaris
        </Link>
      </CardHeader>
      <CardContent>
        {low.isPending ? (
          <LoadingState label="Memuat stok…" className="py-4" />
        ) : low.isError ? (
          <ErrorState title="Data stok gagal dimuat" error={low.error} onRetry={() => void low.refetch()} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-ink-muted">Semua stok masih aman.</p>
        ) : (
          <>
            <ul className="divide-y divide-outline text-sm">
              {rows.slice(0, MAX_ROWS).map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0 truncate font-medium text-ink">{i.name}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="tabular-nums text-ink-muted">
                      {formatQty(i.balance)}/{formatQty(i.minStock)} {i.unit}
                    </span>
                    <StockLevelBadge level={i.level} />
                  </span>
                </li>
              ))}
            </ul>
            {rows.length > MAX_ROWS && <p className="mt-2 text-xs text-ink-muted">dan {rows.length - MAX_ROWS} barang lain</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
