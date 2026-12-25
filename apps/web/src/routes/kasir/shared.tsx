/** Komponen bersama modul kasir: hak akses, navigasi halaman, label metode, panel WhatsApp, dialog batal. */
import { PAYMENT_METHOD_LABELS, PAYMENT_SOURCE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Copy, MessageCircle, RotateCcw } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button, Dialog, Field, focusWhenLost, ForbiddenState, StatusGlyph, StatusTag, Textarea } from "../../components/ui";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import { api } from "../../lib/api";
import { copyWithToast, openWhatsApp } from "../../lib/clipboard";
import { cn } from "../../lib/cn";
import { meQuery, PAYMENT_KEYS, useApiMutation } from "../../lib/queries";
import type { StatusMeta } from "../../lib/status";
import type { PaymentConfirmation, PaymentDetail, PaymentMethod, PaymentSource, PaymentVoided, StaffRole } from "../../lib/types";

/** Hak akses di sisi UI (server tetap memeriksa ulang). Sama dengan apps/api/src/routes/payments.ts. */
export function useCashierPermissions() {
  const me = useQuery(meQuery);
  const roles: StaffRole[] = me.data?.roles ?? [];
  const has = (...r: StaffRole[]) => roles.some((x) => x === "owner" || x === "super_admin" || r.includes(x));
  return {
    loaded: me.isSuccess,
    // Galat memuat profil: halaman menampilkan ErrorBlock dengan "Coba lagi", bukan memuat selamanya
    error: me.isError ? me.error : null,
    retry: () => void me.refetch(),
    canUse: has("kasir", "admin"),
    canVoid: has("admin"),
    canOverride: has("admin"),
  };
}

export const methodLabel = (m: PaymentMethod) => PAYMENT_METHOD_LABELS[m];
export const sourceLabel = (s: PaymentSource) => PAYMENT_SOURCE_LABELS[s];

/**
 * Navigasi antar halaman kasir. Ini tautan ke rute lain (bukan tab dalam satu halaman), jadi <nav> + aria-current.
 * Halaman aktif: ink 600 dengan garis bawah 2px biru cerah (gestur aksen "di sini"); lainnya ink-muted di atas putih
 * (4,83:1). Tinggi 40px, 44px di layar sentuh.
 */
export function CashierTabs({ active }: { active: "bayar" | "riwayat" | "setoran" }) {
  const tabs = [
    { key: "bayar", to: "/kasir", label: "Bayar" },
    { key: "riwayat", to: "/kasir/riwayat", label: "Riwayat pembayaran" },
    { key: "setoran", to: "/kasir/setoran", label: "Setoran kasir" },
  ] as const;
  return (
    <nav className="scroll-fade-x mb-6 flex gap-1 overflow-x-auto border-b border-outline" aria-label="Menu kasir">
      {tabs.map((t) => {
        const current = active === t.key;
        return (
          <Link
            key={t.key}
            to={t.to}
            aria-current={current ? "page" : undefined}
            className={cn(
              "relative inline-flex h-10 shrink-0 items-center px-3 text-sm transition-colors pointer-coarse:h-11",
              current
                ? "font-semibold text-ink after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:rounded-full after:bg-primary"
                : "font-medium text-ink-muted hover:text-ink",
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Keadaan tanpa akses modul kasir (pengganti NoCashierAccess lama; teks judul dari kit, dicari E2E spec 01). */
export function CashierForbidden() {
  return <ForbiddenState message="Modul kasir hanya untuk kasir, admin, super admin, dan owner." />;
}

/** Status pembayaran di riwayat: sah atau dibatalkan (dibatalkan juga dicoret di baris, bukan abu-abu saja). */
export const PAYMENT_VALIDITY: Record<"valid" | "void", StatusMeta> = {
  valid: { label: "Sah", family: "success" },
  void: { label: "Dibatalkan", family: "danger" },
};

export function VoidBadge({ voidedAt, reason }: { voidedAt: string | null; reason?: string | null }) {
  if (!voidedAt) return null;
  return <StatusTag meta={PAYMENT_VALIDITY.void} title={reason ?? undefined} />;
}

// ---------------------------------------------------------------------------
// Konfirmasi WhatsApp (KONFIRMASI_BAYAR)
// ---------------------------------------------------------------------------
type ConfirmationState = Exclude<PaymentConfirmation, { ok: false }> | { ok: false; error: string } | null;

/** Status pesan konfirmasi di panel kasir (glyph + teks; tidak pernah warna saja). */
const CONFIRMATION_STATUS: Record<"manual_done" | "manual_pending" | "held" | "auto", StatusMeta> = {
  manual_done: { label: "Terkirim manual", family: "success" },
  manual_pending: { label: "Menunggu dikirim kasir", family: "warning" },
  held: { label: "Ditahan", family: "warning" },
  auto: { label: "Diantrekan otomatis", family: "neutral", glyph: "clock" },
};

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
  const copyRef = useRef<HTMLButtonElement>(null);
  const create = useApiMutation({
    fn: () => api<PaymentConfirmation>(`/payments/${paymentId}/confirmation`, { method: "POST" }),
    invalidate: [["payments", "detail", paymentId]],
    onSuccess: (r) => setState(r),
  });
  const markSent = useApiMutation({
    fn: (id: string) => api(`/messages/${id}/mark-sent`, { method: "POST" }),
    invalidate: [["payments", "detail", paymentId], ["messages"]],
    success: "Pesan ditandai terkirim",
    onSuccess: () => {
      setMarked(true);
      // "Tandai terkirim" hilang setelah ini: fokus pindah ke "Salin teks" di panel yang sama
      focusWhenLost(() => copyRef.current);
    },
  });

  if (voided) return <p className="text-sm text-ink-muted">Pembayaran dibatalkan; konfirmasi tidak dikirim.</p>;

  if (!state) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-ink-muted">Belum ada pesan konfirmasi untuk pembayaran ini.</p>
        <Button size="sm" variant="outline" loading={create.isPending} onClick={() => create.mutate(undefined)}>
          <MessageCircle className="size-4" aria-hidden /> Buat pesan konfirmasi
        </Button>
      </div>
    );
  }

  if (!state.ok) {
    return (
      <div className="space-y-3">
        <p className="flex gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
          <StatusGlyph shape="triangle" className="mt-1 text-warning-strong" />
          <span>Pesan konfirmasi belum dibuat: {state.error}</span>
        </p>
        <Button size="sm" variant="outline" loading={create.isPending} onClick={() => create.mutate(undefined)}>
          <RotateCcw className="size-4" aria-hidden /> Coba lagi
        </Button>
      </div>
    );
  }

  const manual = state.mode === "manual";
  const status = manual ? (marked ? "manual_done" : "manual_pending") : state.status === "held" ? "held" : "auto";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusTag meta={CONFIRMATION_STATUS[status]} />
        {!manual && state.holdReason && <span className="text-xs text-ink-muted">{state.holdReason}</span>}
      </div>
      <WhatsAppBubble text={state.text} className="max-h-64 overflow-y-auto" />
      <div className="flex flex-wrap gap-2">
        {manual && state.waMeLink && (
          // MessageCircle: ikon WhatsApp yang dikenali kasir (rencana 7.4)
          <Button size="sm" onClick={() => openWhatsApp(state.waMeLink!)}>
            <MessageCircle className="size-4" aria-hidden /> Buka WhatsApp
          </Button>
        )}
        <Button ref={copyRef} size="sm" variant="outline" onClick={() => void copyWithToast(state.text)}>
          <Copy className="size-4" aria-hidden /> Salin teks
        </Button>
        {manual && !marked && (
          <Button size="sm" variant="outline" loading={markSent.isPending} onClick={() => markSent.mutate(state.messageId)}>
            Tandai terkirim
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
export function VoidPaymentDialog({
  payment,
  onClose,
  returnFocus,
}: {
  payment: PaymentDetail;
  onClose: () => void;
  /** Tombol pembuka hilang setelah pembayaran dibatalkan: target fokus pengganti di baris yang sama. */
  returnFocus?: () => HTMLElement | null;
}) {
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
      returnFocus={returnFocus}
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
          <p className="flex gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
            <StatusGlyph shape="triangle" className="mt-1 text-warning-strong" />
            Pembayaran ini membuka isolir. Bila dibatalkan, layanan kembali berstatus Isolir.
          </p>
        )}
        <Field label="Alasan pembatalan" hint="Wajib, minimal 3 karakter. Tercatat di audit log.">
          {(id, describedBy) => (
            <Textarea id={id} aria-describedby={describedBy} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} data-autofocus />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

/** Baris ringkas label-nilai (ringkasan konfirmasi dan rekap). Label ink-muted di atas putih (4,83:1). */
export function SummaryRow({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
      <dt className="text-ink-muted">{label}</dt>
      <dd className={cn("text-right text-ink tabular-nums [overflow-wrap:anywhere]", strong && "text-base font-semibold")}>{children}</dd>
    </div>
  );
}
