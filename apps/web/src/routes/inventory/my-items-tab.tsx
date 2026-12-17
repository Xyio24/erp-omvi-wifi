/** Tab "Barang saya" (teknisi): barang yang sedang dibawa (keluar − kembali) + riwayat terakhir. */
import { useQuery } from "@tanstack/react-query";
import { DataTable, EmptyState, ErrorBlock, LoadingState, type Column } from "../../components/ui";
import { myItemsQuery, type MyItems } from "../../lib/inventory";
import { formatDateTime } from "../../lib/utils";
import { formatQty, MovementTypeText } from "./shared";

type Holding = MyItems["items"][number];

const HOLDING_COLUMNS: Column<Holding>[] = [
  { key: "name", header: "Barang", mobile: "title", cell: (i) => <span className="font-medium text-ink">{i.name}</span> },
  {
    key: "flow",
    header: "Keluar / kembali",
    mobile: "meta",
    cell: (i) => (
      <span className="text-ink-muted">
        keluar {formatQty(i.issued)}, kembali {formatQty(i.returned)}
      </span>
    ),
  },
  {
    key: "outstanding",
    header: "Dibawa",
    numeric: true,
    mobile: "title",
    cell: (i) => (
      <span className="font-semibold text-ink">
        {formatQty(i.outstanding)} <span className="text-xs font-normal text-ink-muted">{i.unit}</span>
      </span>
    ),
  },
];

export function MyItemsTab({ staffId }: { staffId?: string }) {
  const data = useQuery(myItemsQuery(staffId));
  if (data.isPending) return <LoadingState label="Memuat barang yang dibawa…" rows={4} />;
  if (data.isError) return <ErrorBlock error={data.error} onRetry={() => void data.refetch()} />;
  if (!data.data.staffId) {
    return <EmptyState title="Akun ini belum terhubung ke data pegawai">Minta admin menghubungkan akun login Anda ke data pegawai.</EmptyState>;
  }
  const holding = data.data.items.filter((i) => i.outstanding !== 0);

  return (
    <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
      <section aria-labelledby="barang-dibawa" className="space-y-3">
        <h2 id="barang-dibawa" className="text-base font-semibold text-ink">
          Barang yang dibawa
        </h2>
        <DataTable
          label="Barang yang dibawa"
          columns={HOLDING_COLUMNS}
          rows={holding}
          rowKey={(i) => i.itemId}
          empty={<EmptyState title="Tidak ada barang yang sedang dibawa" />}
        />
        <p className="text-xs text-ink-muted">Termasuk material yang sudah terpasang di pelanggan lewat work order.</p>
      </section>
      <section aria-labelledby="riwayat-barang" className="space-y-3">
        <h2 id="riwayat-barang" className="text-base font-semibold text-ink">
          Riwayat terakhir
        </h2>
        {data.data.movements.length === 0 ? (
          <p className="text-sm text-ink-muted">Belum ada riwayat.</p>
        ) : (
          <ul className="divide-y divide-outline rounded-control border border-outline bg-surface text-sm">
            {data.data.movements.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-ink">
                    <MovementTypeText type={m.type} /> · {m.itemName}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {formatDateTime(m.movedAt)}
                    {m.refCode && ` · ${m.refCode}`}
                    {m.customerCode && ` · ${m.customerCode} ${m.customerName ?? ""}`}
                  </p>
                </div>
                <span className="whitespace-nowrap text-ink tabular-nums">
                  {formatQty(m.qty)} {m.itemUnit}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
