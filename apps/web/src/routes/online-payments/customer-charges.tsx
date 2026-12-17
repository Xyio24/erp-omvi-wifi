/** Tagihan online (QRIS / VA) milik satu pelanggan di profil pelanggan, tab Tagihan. Hanya kasir/admin (sama dengan API). */
import { formatRupiah } from "@omvi/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle, ErrorBlock, LoadingState } from "../../components/ui";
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

function ChargesCard({ meta, children }: { meta?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-baseline gap-x-2">
          Pembayaran online
          {meta && <span className="text-sm font-normal text-ink-muted">{meta}</span>}
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/**
 * Tersembunyi bila role tidak berhak atau pelanggan belum pernah punya tagihan online (kebanyakan pelanggan
 * membayar di kasir; kartu kosong hanya menambah bising). Memuat dan galat tetap terlihat.
 */
export function CustomerOnlineCharges({ customerId }: { customerId: string }) {
  const me = useQuery(meQuery);
  const allowed = (me.data?.roles ?? []).some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "kasir");
  const q = useQuery({ ...customerChargesQuery(customerId), enabled: allowed });
  if (!allowed) return null;
  if (q.isPending)
    return (
      <ChargesCard>
        <LoadingState label="Memuat pembayaran online…" className="py-4" />
      </ChargesCard>
    );
  if (q.isError)
    return (
      <ChargesCard>
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      </ChargesCard>
    );
  if (q.data.items.length === 0) return null;
  return (
    <ChargesCard meta={`${q.data.total} tagihan`}>
      <ul className="divide-y divide-outline">
        {q.data.items.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2 text-sm">
            <ChargeStatusBadge charge={c} />
            <span className="min-w-0 flex-1">
              <span className="font-medium text-ink tabular-nums">{formatRupiah(c.amount)}</span>
              <span className="text-ink-muted">
                , {channelText(c)}, {c.periods} bulan
              </span>
              <span className="block text-xs text-ink-muted">
                <span className="font-mono">{c.pppoeUsername}</span>, dibuat {formatDateTime(c.createdAt)} ({SOURCE_LABELS[c.requestSource]})
                {c.paidAt ? `, dibayar ${formatDateTime(c.paidAt)}` : ""}
                {c.paymentCode ? `, ${c.paymentCode}` : ""}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </ChargesCard>
  );
}
