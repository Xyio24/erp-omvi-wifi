/** Antrean tinjauan: tagihan yang ditahan (nominal berbeda, periode ganda, laporan lunas dari cek status) + notifikasi tak dikenal. */
import { formatRupiah, REVIEW_REASON_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { Button, DataTable, EmptyState, ErrorBlock, focusWhenLost, LoadingState, StatusTag, type Column } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { StatusMeta } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import { ReasonDialog } from "../finance/shared";
import { channelText } from "./charge-view";
import { GATEWAY_KEYS, reviewQuery } from "./queries";
import type { OnlineCharge, UnknownEvent } from "./types";

/** Hanya alasan ini yang boleh diposting staf (sama dengan POSTABLE_REVIEW_REASONS di API). */
const POSTABLE = new Set(["poll_paid", "period_paid", "post_failed"]);

const CELL_LINK = "inline-flex flex-wrap items-baseline gap-x-1.5 text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11 pointer-coarse:items-center";

const reasonMeta = (c: OnlineCharge): StatusMeta => ({ label: c.reviewReason ? REVIEW_REASON_LABELS[c.reviewReason] : "Perlu ditinjau", family: "warning" });

/** `panelId`: id panel tab Tinjauan (tabIndex 0), target fokus terakhir bila antrean menjadi kosong. */
export function ReviewPanel({ canAct, panelId }: { canAct: boolean; panelId: string }) {
  const q = useQuery(reviewQuery);
  const [closing, setClosing] = useState<OnlineCharge | null>(null);
  const [resolving, setResolving] = useState<UnknownEvent | null>(null);
  // Setelah posting, tutup, atau tandai selesai, baris itu hilang dari antrean: fokus ke aksi baris berikutnya,
  // atau ke panel tab bila antrean sudah kosong
  const nextTarget = () => {
    const panel = document.getElementById(panelId);
    return panel?.querySelector<HTMLElement>("[data-review-action]") ?? panel;
  };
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

  if (q.isPending) return <LoadingState label="Memuat antrean tinjauan…" rows={3} />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const { charges, unknownEvents } = q.data;
  if (charges.length === 0 && unknownEvents.length === 0) {
    return (
      <EmptyState icon={<CheckCircle2 className="size-8" />} title="Tidak ada yang perlu ditinjau">
        Pembayaran online yang tidak cocok dengan tagihan akan muncul di sini.
      </EmptyState>
    );
  }

  const chargeColumns: Column<OnlineCharge>[] = [
    {
      key: "pelanggan",
      header: "Pelanggan",
      mobile: "title",
      cell: (c) => (
        <>
          <Link to="/customers/$customerId" params={{ customerId: c.customerId }} className={CELL_LINK}>
            <span className="font-mono">{c.customerCode}</span> {c.customerName}
          </Link>
          <span className="block font-mono text-xs text-ink-muted">{c.externalId}</span>
        </>
      ),
    },
    { key: "cara", header: "Cara bayar", cell: (c) => channelText(c) },
    { key: "tagihan", header: "Tagihan", numeric: true, cell: (c) => formatRupiah(c.amount) },
    {
      key: "alasan",
      header: "Alasan",
      mobile: "title",
      cell: (c) => (
        <>
          <StatusTag meta={reasonMeta(c)} />
          {c.failureReason && <span className="mt-1 block text-xs text-ink-muted">{c.failureReason}</span>}
          {c.paidAt && <span className="block text-xs text-ink-muted">Lapor bayar {formatDateTime(c.paidAt)}</span>}
        </>
      ),
    },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (c) =>
        canAct ? (
          <div className="flex justify-end gap-2">
            {c.reviewReason && POSTABLE.has(c.reviewReason) && (
              <Button
                size="sm"
                loading={post.isPending && post.variables === c.id}
                onClick={() => post.mutate(c.id, { onSuccess: () => focusWhenLost(nextTarget) })}
                aria-label={`Posting ${c.externalId}`}
                data-review-action
              >
                Posting
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setClosing(c)} aria-label={`Tutup ${c.externalId}`} data-review-action>
              Tutup
            </Button>
          </div>
        ) : null,
    },
  ];

  const eventColumns: Column<UnknownEvent>[] = [
    { key: "diterima", header: "Diterima", cell: (e) => formatDateTime(e.receivedAt) },
    { key: "provider", header: "Provider", cell: (e) => e.provider },
    { key: "referensi", header: "Referensi", mobile: "title", cell: (e) => <span className="font-mono text-xs">{e.externalId ?? "–"}</span> },
    {
      key: "ringkasan",
      header: "Ringkasan",
      cell: (e) => (
        <span className="text-xs">
          {String(e.summary.rawStatus ?? "")} {typeof e.summary.amount === "number" ? formatRupiah(e.summary.amount) : ""}
        </span>
      ),
    },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (e) =>
        canAct ? (
          <Button size="sm" variant="outline" onClick={() => setResolving(e)} aria-label={`Tandai selesai ${e.externalId ?? e.eventId}`} data-review-action>
            Tandai selesai
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-6">
      <p className="max-w-read text-sm text-ink-muted">
        Uang yang tidak cocok dengan tagihan tidak diposting otomatis. Periksa mutasi rekening provider, lalu posting (bila wajar) atau tutup dengan catatan pengembalian dana.
      </p>
      {charges.length > 0 && <DataTable label="Tagihan yang perlu ditinjau" columns={chargeColumns} rows={charges} rowKey={(c) => c.id} />}
      {unknownEvents.length > 0 && (
        <section aria-labelledby="tinjauan-tak-dikenal" className="space-y-2">
          <h2 id="tinjauan-tak-dikenal" className="text-base font-semibold text-ink">
            Notifikasi untuk referensi yang tidak dikenal
          </h2>
          <DataTable label="Notifikasi untuk referensi yang tidak dikenal" columns={eventColumns} rows={unknownEvents} rowKey={(e) => e.id} />
        </section>
      )}
      {closing && (
        <ReasonDialog
          title="Tutup tagihan tanpa posting"
          description="Uang tidak dicatat sebagai pembayaran. Catat bagaimana dana ditangani (mis. dikembalikan ke pelanggan)."
          confirmLabel="Tutup tagihan"
          loading={dismiss.isPending}
          onClose={() => setClosing(null)}
          returnFocus={nextTarget}
          onConfirm={(note) => dismiss.mutate({ id: closing.id, note })}
        >
          <p className="text-sm text-ink-soft">
            {closing.customerName}, {formatRupiah(closing.amount)}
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
          returnFocus={nextTarget}
          onConfirm={(note) => resolveEvent.mutate({ id: resolving.id, note })}
        >
          <p className="font-mono text-xs text-ink-soft">{resolving.externalId}</p>
        </ReasonDialog>
      )}
    </div>
  );
}
