/** Komponen bersama modul kasir: hak akses, tab halaman, label metode, panel WhatsApp, dialog batal. */
import { PAYMENT_METHOD_LABELS, PAYMENT_SOURCE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, Copy, MessageCircle, RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge, Button, Dialog, Field, Textarea } from "../../components/ui";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import { api } from "../../lib/api";
import { copyWithToast, openWhatsApp } from "../../lib/clipboard";
import { meQuery, PAYMENT_KEYS, useApiMutation } from "../../lib/queries";
import type { PaymentConfirmation, PaymentDetail, PaymentMethod, PaymentSource, PaymentVoided, StaffRole } from "../../lib/types";
import { cn } from "../../lib/utils";

/** Hak akses di sisi UI (server tetap memeriksa ulang). Sama dengan apps/api/src/routes/payments.ts. */
export function useCashierPermissions() {
  const me = useQuery(meQuery);
  const roles: StaffRole[] = me.data?.roles ?? [];
  const has = (...r: StaffRole[]) => roles.some((x) => x === "owner" || x === "super_admin" || r.includes(x));
  return { loaded: me.isSuccess, canUse: has("kasir", "admin"), canVoid: has("admin"), canOverride: has("admin") };
}

export const methodLabel = (m: PaymentMethod) => PAYMENT_METHOD_LABELS[m];
export const sourceLabel = (s: PaymentSource) => PAYMENT_SOURCE_LABELS[s];

/** Tab navigasi antar halaman kasir. */
export function CashierTabs({ active }: { active: "bayar" | "riwayat" | "setoran" }) {
  const tabs = [
    { key: "bayar", to: "/kasir", label: "Bayar" },
    { key: "riwayat", to: "/kasir/riwayat", label: "Riwayat pembayaran" },
    { key: "setoran", to: "/kasir/setoran", label: "Setoran kasir" },
  ] as const;
  return (
    <nav className="mb-5 flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-slate-200)]" aria-label="Menu kasir">
      {tabs.map((t) => (
        <Link
          key={t.key}
          to={t.to}
          className={cn(
            "inline-flex shrink-0 items-center border-b-2 px-3 py-2 text-sm font-medium transition-colors",
            active === t.key ? "border-brand-700 text-brand-800" : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export function NoCashierAccess() {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
      <p className="font-medium text-slate-800">Tidak punya akses</p>
      <p className="mt-1 text-sm text-slate-500">Modul kasir hanya untuk kasir, admin, super admin & owner.</p>
    </div>
  );
}

export function VoidBadge({ voidedAt, reason }: { voidedAt: string | null; reason?: string | null }) {
  if (!voidedAt) return null;
  return (
    <Badge tone="red" title={reason ?? undefined}>
      Dibatalkan
    </Badge>
  );
}

// ---------------------------------------------------------------------------
// Konfirmasi WhatsApp (KONFIRMASI_BAYAR)
// ---------------------------------------------------------------------------
type ConfirmationState = Exclude<PaymentConfirmation, { ok: false }> | { ok: false; error: string } | null;

/**
 * Status pesan konfirmasi pembayaran. Mode manual: tombol buka WhatsApp, salin teks, dan tandai
 * terkirim (kasir mengirim sendiri dari WhatsApp). Mode otomatis: pesan diantrekan ke WAHA.
 */
export function WhatsappConfirmation({
  paymentId,
  initial,
  voided,
}: {
  paymentId: string;
  initial: ConfirmationState;
  voided?: boolean;
}) {
  const [state, setState] = useState<ConfirmationState>(initial);
  const [marked, setMarked] = useState(initial?.ok ? initial.status === "manual_done" : false);
  const create = useApiMutation({
    fn: () => api<PaymentConfirmation>(`/payments/${paymentId}/confirmation`, { method: "POST" }),
    invalidate: [["payments", "detail", paymentId]],
    onSuccess: (r) => setState(r),
  });
  const markSent = useApiMutation({
    fn: (id: string) => api(`/messages/${id}/mark-sent`, { method: "POST" }),
    invalidate: [["payments", "detail", paymentId], ["messages"]],
    success: "Pesan ditandai terkirim",
    onSuccess: () => setMarked(true),
  });

  if (voided) return <p className="text-sm text-slate-500">Pembayaran dibatalkan; konfirmasi tidak dikirim.</p>;

  if (!state) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-slate-500">Belum ada pesan konfirmasi untuk pembayaran ini.</p>
        <Button size="sm" variant="outline" loading={create.isPending} onClick={() => create.mutate(undefined)}>
          <MessageCircle className="size-4" /> Buat pesan konfirmasi
        </Button>
      </div>
    );
  }

  if (!state.ok) {
    return (
      <div className="space-y-2">
        <p className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>Pesan konfirmasi belum dibuat: {state.error}</span>
        </p>
        <Button size="sm" variant="outline" loading={create.isPending} onClick={() => create.mutate(undefined)}>
          <RotateCcw className="size-4" /> Coba lagi
        </Button>
      </div>
    );
  }

  const manual = state.mode === "manual";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {manual ? (
          marked ? (
            <Badge tone="green">
              <CheckCircle2 className="size-3" /> Terkirim manual
            </Badge>
          ) : (
            <Badge tone="amber">Menunggu dikirim kasir</Badge>
          )
        ) : (
          <Badge tone={state.status === "held" ? "amber" : "blue"}>{state.status === "held" ? "Ditahan" : "Diantrekan otomatis"}</Badge>
        )}
        {!manual && state.holdReason && <span className="text-xs text-slate-500">{state.holdReason}</span>}
      </div>
      <WhatsAppBubble text={state.text} className="max-h-64 overflow-y-auto" />
      <div className="flex flex-wrap gap-2">
        {manual && state.waMeLink && (
          <Button size="sm" onClick={() => openWhatsApp(state.waMeLink!)}>
            <MessageCircle className="size-4" /> Buka WhatsApp
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => void copyWithToast(state.text)}>
          <Copy className="size-4" /> Salin teks
        </Button>
        {manual && !marked && (
          <Button size="sm" variant="outline" loading={markSent.isPending} onClick={() => markSent.mutate(state.messageId)}>
            <CheckCircle2 className="size-4" /> Tandai terkirim
          </Button>
        )}
      </div>
    </div>
  );
}

/** Ubah data konfirmasi dari detail pembayaran ke bentuk panel di atas. */
export function confirmationFromDetail(p: PaymentDetail): ConfirmationState {
  if (!p.confirmation) return null;
  return {
    ok: true,
    mode: p.confirmation.channel === "manual" ? "manual" : "auto",
    messageId: p.confirmation.id,
    status: p.confirmation.status,
    holdReason: p.confirmation.holdReason,
    created: false,
    text: p.confirmation.text,
    waMeLink: p.confirmation.waMeLink,
  };
}

// ---------------------------------------------------------------------------
// Batalkan pembayaran (admin)
// ---------------------------------------------------------------------------
export function VoidPaymentDialog({ payment, onClose }: { payment: PaymentDetail; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const save = useApiMutation({
    fn: () => api<PaymentVoided>(`/payments/${payment.id}/void`, { method: "POST", body: { reason } }),
    invalidate: PAYMENT_KEYS,
    success: (r) =>
      r.reIsolated ? `${payment.code} dibatalkan; layanan kembali isolir` : `${payment.code} dibatalkan; jatuh tempo dikembalikan`,
    onSuccess: onClose,
  });
  const valid = reason.trim().length >= 3;
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Batalkan ${payment.code}?`}
      description="Pembayaran tidak dihapus: ditandai batal, jatuh tempo dikembalikan, dan uang dicatat keluar lagi dari buku kas."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Tutup
          </Button>
          <Button variant="danger" loading={save.isPending} disabled={!valid} onClick={() => save.mutate(undefined)}>
            Batalkan pembayaran
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {payment.restoredFromIsolation && (
          <p className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            Pembayaran ini membuka isolir. Bila dibatalkan, layanan kembali berstatus Isolir.
          </p>
        )}
        <Field label="Alasan pembatalan" hint="Wajib, minimal 3 karakter. Tercatat di audit log.">
          {(id) => <Textarea id={id} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />}
        </Field>
      </div>
    </Dialog>
  );
}

/** Baris ringkas label–nilai (kartu ringkasan kasir). */
export function SummaryRow({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className={cn("text-right tabular-nums text-slate-900", strong && "text-base font-semibold")}>{children}</dd>
    </div>
  );
}
