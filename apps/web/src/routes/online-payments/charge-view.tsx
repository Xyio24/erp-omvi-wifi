/** Tampilan satu tagihan online: QR / nomor VA, nominal, batas bayar, tombol salin & teks siap kirim. */
import { CHARGE_STATUS_LABELS, formatRupiah, GATEWAY_CHANNEL_LABELS, gatewayBankName, REVIEW_REASON_LABELS, type ChargeStatus } from "@omvi/core";
import { Copy } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Button, KeyFigure, StatusGlyph, StatusTag } from "../../components/ui";
import { copyText } from "../../lib/clipboard";
import type { StatusMeta } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import { QrCode } from "./qr-code";
import type { OnlineCharge } from "./types";

/**
 * Status tagihan online. Keluarga sama dengan PAYMENT_STATUS (lib/status), label tetap dari @omvi/core supaya
 * sama dengan filter Status dan panduan. Tinjauan = peringatan (bukan ungu: ungu bukan status).
 */
export const CHARGE_STATUS: Record<ChargeStatus, StatusMeta> = {
  pending: { label: CHARGE_STATUS_LABELS.pending, family: "warning", glyph: "clock" },
  paid: { label: CHARGE_STATUS_LABELS.paid, family: "success" },
  expired: { label: CHARGE_STATUS_LABELS.expired, family: "neutral" },
  failed: { label: CHARGE_STATUS_LABELS.failed, family: "danger" },
  review: { label: CHARGE_STATUS_LABELS.review, family: "warning" },
};

export function ChargeStatusBadge({ charge }: { charge: Pick<OnlineCharge, "status" | "reviewReason" | "resolvedAt"> }) {
  return (
    <span className="relative inline-flex flex-wrap items-center gap-1">
      <StatusTag meta={CHARGE_STATUS[charge.status]} />
      {charge.status === "review" && charge.reviewReason && !charge.resolvedAt && <span className="sr-only">{REVIEW_REASON_LABELS[charge.reviewReason]}</span>}
    </span>
  );
}

/** Catatan "pembayaran online belum aktif": tint peringatan, teks ink (bukan teks kuning di atas kuning). */
export function GatewayOffNotice({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
      <StatusGlyph shape="triangle" className="mt-1 text-warning-strong" />
      <span>{children}</span>
    </p>
  );
}

export function channelText(c: Pick<OnlineCharge, "channel" | "bankCode">): string {
  return c.channel === "qris" ? GATEWAY_CHANNEL_LABELS.qris : `VA ${gatewayBankName(c.bankCode)}`;
}

/** Teks pesan untuk pelanggan (disalin staf lalu dikirim manual lewat WhatsApp). */
export function chargeMessageText(c: OnlineCharge): string {
  const lines = [`Tagihan internet ${c.customerName} (${c.customerCode})`, `Total bayar: ${formatRupiah(c.amount)}`];
  if (c.channel === "va") {
    lines.push(`Bayar lewat virtual account ${gatewayBankName(c.bankCode)}: ${c.billerCode ? `kode perusahaan ${c.billerCode}, ` : ""}nomor ${c.vaNumber ?? "-"}`);
  } else {
    lines.push("Bayar dengan scan QRIS yang kami kirimkan.");
    if (c.payUrl) lines.push(`Link QR: ${c.payUrl}`);
  }
  lines.push(`Berlaku sampai ${formatDateTime(c.expiresAt)}.`, "Pembayaran terkonfirmasi otomatis setelah berhasil.");
  return lines.join("\n");
}

async function copy(text: string, what: string) {
  if (await copyText(text)) toast.success(`${what} disalin`);
  else toast.error("Gagal menyalin; salin manual");
}

export function ChargePayload({ charge }: { charge: OnlineCharge }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <KeyFigure
          label={`Total bayar, ${channelText(charge)}`}
          value={formatRupiah(charge.amount)}
          sub={charge.adminFee > 0 ? `Tagihan ${formatRupiah(charge.baseAmount)} + biaya admin ${formatRupiah(charge.adminFee)}` : undefined}
        />
        <ChargeStatusBadge charge={charge} />
      </div>
      {charge.channel === "qris" && charge.qrString && (
        <div className="flex flex-col items-center gap-3 rounded-control border border-outline bg-surface p-4">
          <QrCode text={charge.qrString} />
          <Button size="sm" variant="outline" onClick={() => void copy(charge.qrString ?? "", "Teks QRIS")}>
            <Copy className="size-3.5" aria-hidden /> Salin teks QRIS
          </Button>
        </div>
      )}
      {charge.channel === "va" && charge.vaNumber && (
        <div className="rounded-control border border-outline bg-surface p-4">
          {charge.billerCode && (
            <p className="mb-1 text-sm text-ink-soft">
              Kode perusahaan: <span className="font-mono font-semibold text-ink">{charge.billerCode}</span>
            </p>
          )}
          <p className="text-sm text-ink-muted">
            Nomor {charge.billerCode ? "pembayaran" : "virtual account"} {gatewayBankName(charge.bankCode)}
          </p>
          <p className="mt-0.5 font-mono text-xl font-semibold tracking-wide break-all text-ink">{charge.vaNumber}</p>
          <Button className="mt-2" size="sm" variant="outline" onClick={() => void copy(charge.vaNumber ?? "", "Nomor VA")}>
            <Copy className="size-3.5" aria-hidden /> Salin nomor
          </Button>
        </div>
      )}
      <p className="text-sm text-ink-muted">
        Berlaku sampai {formatDateTime(charge.expiresAt)}. Referensi <span className="font-mono">{charge.externalId}</span>
      </p>
      {charge.status === "pending" && (
        <Button variant="outline" size="sm" onClick={() => void copy(chargeMessageText(charge), "Teks pesan")}>
          <Copy className="size-3.5" aria-hidden /> Salin teks untuk dikirim ke pelanggan
        </Button>
      )}
    </div>
  );
}
