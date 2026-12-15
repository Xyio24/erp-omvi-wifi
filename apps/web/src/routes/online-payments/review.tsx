/** Antrean tinjauan: tagihan yang ditahan (nominal berbeda, periode ganda, laporan lunas dari cek status) + notifikasi tak dikenal. */
import { formatRupiah, REVIEW_REASON_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Badge, Button, EmptyState, ErrorBlock, LoadingBlock } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { DataTable, ReasonDialog, Td, Th } from "../finance/shared";
import { channelText } from "./charge-view";
import { GATEWAY_KEYS, reviewQuery } from "./queries";
import type { OnlineCharge, UnknownEvent } from "./types";

/** Hanya alasan ini yang boleh diposting staf (sama dengan POSTABLE_REVIEW_REASONS di API). */
const POSTABLE = new Set(["poll_paid", "period_paid", "post_failed"]);

export function ReviewPanel({ canAct }: { canAct: boolean }) {
  const q = useQuery(reviewQuery);
  const [closing, setClosing] = useState<OnlineCharge | null>(null);
  const [resolving, setResolving] = useState<UnknownEvent | null>(null);
  const post = useApiMutation({
    fn: (id: string) => api(`/payment-gateway/charges/${id}/post`, { method: "POST" }),
    invalidate: GATEWAY_KEYS,
    success: "Pembayaran diposting",
  });
  const dismiss = useApiMutation({
    fn: (v: { id: string; note: string }) => api(`/payment-gateway/charges/${v.id}/dismiss`, { method: "POST", body: { note: v.note } }),
    invalidate: GATEWAY_KEYS,
    success: "Tagihan ditutup",
    onSuccess: () => setClosing(null),
  });
  const resolveEvent = useApiMutation({
    fn: (v: { id: string; note: string }) => api(`/payment-gateway/events/${v.id}/resolve`, { method: "POST", body: { note: v.note } }),
    invalidate: GATEWAY_KEYS,
    success: "Notifikasi ditandai selesai",
    onSuccess: () => setResolving(null),
  });

  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const { charges, unknownEvents } = q.data;
  if (charges.length === 0 && unknownEvents.length === 0) {
    return <EmptyState icon={<CheckCircle2 className="size-8" />} title="Tidak ada yang perlu ditinjau" />;
  }
  return (
    <div className="space-y-6">
      <p className="text-sm text-slate-600">
        Uang yang tidak cocok dengan tagihan TIDAK diposting otomatis. Periksa mutasi rekening provider, lalu posting (bila wajar) atau tutup dengan catatan pengembalian dana.
      </p>
      {charges.length > 0 && (
        <DataTable
          head={
            <tr>
              <Th>Pelanggan</Th>
              <Th>Cara bayar</Th>
              <Th right>Tagihan</Th>
              <Th>Alasan</Th>
              <Th />
            </tr>
          }
        >
          {charges.map((c) => (
            <tr key={c.id}>
              <Td>
                <Link to="/customers/$customerId" params={{ customerId: c.customerId }} className="text-brand-700 hover:underline">
                  <span className="font-mono">{c.customerCode}</span> · {c.customerName}
                </Link>
                <span className="block font-mono text-xs text-slate-500">{c.externalId}</span>
              </Td>
              <Td>{channelText(c)}</Td>
              <Td right>{formatRupiah(c.amount)}</Td>
              <Td>
                <Badge tone="purple">{c.reviewReason ? REVIEW_REASON_LABELS[c.reviewReason] : "Perlu ditinjau"}</Badge>
                {c.failureReason && <span className="mt-1 block text-xs text-slate-500">{c.failureReason}</span>}
                {c.paidAt && <span className="block text-xs text-slate-500">Lapor bayar {formatDateTime(c.paidAt)}</span>}
              </Td>
              <Td right>
                {canAct && (
                  <div className="flex justify-end gap-2">
                    {c.reviewReason && POSTABLE.has(c.reviewReason) && (
                      <Button size="sm" loading={post.isPending && post.variables === c.id} onClick={() => post.mutate(c.id)}>
                        Posting
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => setClosing(c)}>
                      Tutup
                    </Button>
                  </div>
                )}
              </Td>
            </tr>
          ))}
        </DataTable>
      )}
      {unknownEvents.length > 0 && (
        <div className="space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <ShieldAlert className="size-4 text-amber-600" /> Notifikasi untuk referensi yang tidak dikenal
          </h3>
          <DataTable
            head={
              <tr>
                <Th>Diterima</Th>
                <Th>Provider</Th>
                <Th>Referensi</Th>
                <Th>Ringkasan</Th>
                <Th />
              </tr>
            }
          >
            {unknownEvents.map((e) => (
              <tr key={e.id}>
                <Td className="whitespace-nowrap">{formatDateTime(e.receivedAt)}</Td>
                <Td>{e.provider}</Td>
                <Td className="font-mono text-xs">{e.externalId ?? "–"}</Td>
                <Td className="text-xs text-slate-600">
                  {String(e.summary.rawStatus ?? "")} {typeof e.summary.amount === "number" ? formatRupiah(e.summary.amount) : ""}
                </Td>
                <Td right>
                  {canAct && (
                    <Button size="sm" variant="outline" onClick={() => setResolving(e)}>
                      Tandai selesai
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
      {closing && (
        <ReasonDialog
          title="Tutup tagihan tanpa posting"
          description="Uang tidak dicatat sebagai pembayaran. Catat bagaimana dana ditangani (mis. dikembalikan ke pelanggan)."
          confirmLabel="Tutup tagihan"
          loading={dismiss.isPending}
          onClose={() => setClosing(null)}
          onConfirm={(note) => dismiss.mutate({ id: closing.id, note })}
        >
          <p className="text-sm text-slate-600">
            {closing.customerName} · {formatRupiah(closing.amount)}
          </p>
        </ReasonDialog>
      )}
      {resolving && (
        <ReasonDialog
          title="Tandai notifikasi selesai"
          description="Tuliskan tindak lanjutnya (mis. referensi milik sistem lain atau dana sudah dikembalikan)."
          confirmLabel="Tandai selesai"
          loading={resolveEvent.isPending}
          onClose={() => setResolving(null)}
          onConfirm={(note) => resolveEvent.mutate({ id: resolving.id, note })}
        >
          <p className="font-mono text-xs text-slate-600">{resolving.externalId}</p>
        </ReasonDialog>
      )}
    </div>
  );
}
