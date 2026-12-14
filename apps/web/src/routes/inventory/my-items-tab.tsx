/** Tab "Barang saya" (teknisi): barang yang sedang dibawa (keluar − kembali) + riwayat terakhir. */
import { useQuery } from "@tanstack/react-query";
import { PackageOpen } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, LoadingBlock } from "../../components/ui";
import { myItemsQuery } from "../../lib/inventory";
import { formatDateTime } from "../../lib/utils";
import { formatQty, MovementTypeBadge } from "./shared";

export function MyItemsTab({ staffId }: { staffId?: string }) {
  const data = useQuery(myItemsQuery(staffId));
  if (data.isPending) return <LoadingBlock />;
  if (data.isError) return <ErrorBlock error={data.error} onRetry={() => void data.refetch()} />;
  if (!data.data.staffId) {
    return <EmptyState title="Akun ini belum terhubung ke data pegawai">Minta admin menghubungkan akun login Anda ke data pegawai.</EmptyState>;
  }
  const holding = data.data.items.filter((i) => i.outstanding !== 0);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Barang yang dibawa</CardTitle>
        </CardHeader>
        <CardContent>
          {holding.length === 0 ? (
            <EmptyState icon={<PackageOpen className="size-8" />} title="Tidak ada barang yang sedang dibawa" />
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {holding.map((i) => (
                <li key={i.itemId} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">{i.name}</p>
                    <p className="text-xs text-slate-500">
                      Keluar {formatQty(i.issued)} · kembali {formatQty(i.returned)} {i.unit}
                    </p>
                  </div>
                  <span className="whitespace-nowrap font-semibold tabular-nums text-slate-900">
                    {formatQty(i.outstanding)} <span className="text-xs font-normal text-slate-500">{i.unit}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-400">Termasuk material yang sudah terpasang di pelanggan lewat work order.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Riwayat terakhir</CardTitle>
        </CardHeader>
        <CardContent>
          {data.data.movements.length === 0 ? (
            <p className="text-sm text-slate-500">Belum ada riwayat.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {data.data.movements.map((m) => (
                <li key={m.id} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-medium text-slate-900">
                      <MovementTypeBadge type={m.type} /> {m.itemName}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatDateTime(m.movedAt)}
                      {m.refCode && ` · ${m.refCode}`}
                      {m.customerCode && ` · ${m.customerCode} ${m.customerName ?? ""}`}
                    </p>
                  </div>
                  <span className="whitespace-nowrap tabular-nums text-slate-700">
                    {formatQty(m.qty)} {m.itemUnit}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
