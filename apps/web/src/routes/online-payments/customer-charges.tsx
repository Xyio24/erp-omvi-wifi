/** Tagihan online (QRIS / VA) milik satu pelanggan di profil pelanggan, tab Tagihan. Hanya kasir/admin (sama dengan API). */
import { formatRupiah } from "@omvi/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { QrCode } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui";
import { api } from "../../lib/api";
import { meQuery } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { qs } from "../finance/shared";
import { ChargeStatusBadge, channelText } from "./charge-view";
import type { OnlineChargeList } from "./types";

const SOURCE_LABELS = { staff: "Staf", portal: "Portal", system: "Sistem" } as const;

const customerChargesQuery = (customerId: string) => ({
  queryKey: ["gateway", "charges", "customer", customerId],
  queryFn: () => api<OnlineChargeList>(`/payment-gateway/charges${qs({ customerId, page: 1, pageSize: 10 })}`),
  placeholderData: keepPreviousData,
});

/** Tersembunyi bila role tidak berhak atau pelanggan belum pernah punya tagihan online. */
export function CustomerOnlineCharges({ customerId }: { customerId: string }) {
  const me = useQuery(meQuery);
  const allowed = (me.data?.roles ?? []).some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "kasir");
  const q = useQuery({ ...customerChargesQuery(customerId), enabled: allowed });
  if (!allowed || !q.data || q.data.items.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <QrCode className="size-4 text-slate-500" /> Pembayaran online
          <span className="text-xs font-normal text-slate-500">({q.data.total} tagihan)</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-slate-100">
          {q.data.items.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
              <ChargeStatusBadge charge={c} />
              <span className="min-w-0 flex-1">
                <span className="font-medium text-slate-800">{formatRupiah(c.amount)}</span>
                <span className="text-slate-500"> · {channelText(c)} · {c.periods} bulan</span>
                <span className="block text-xs text-slate-500">
                  <span className="font-mono">{c.pppoeUsername}</span> · dibuat {formatDateTime(c.createdAt)} · {SOURCE_LABELS[c.requestSource]}
                  {c.paidAt ? ` · dibayar ${formatDateTime(c.paidAt)}` : ""}
                  {c.paymentCode ? ` · ${c.paymentCode}` : ""}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
