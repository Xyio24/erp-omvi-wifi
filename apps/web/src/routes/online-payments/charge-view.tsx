/** Tampilan satu tagihan online: QR / nomor VA, nominal, batas bayar, tombol salin & teks siap kirim. */
import { CHARGE_STATUS_LABELS, formatRupiah, GATEWAY_CHANNEL_LABELS, gatewayBankName, REVIEW_REASON_LABELS, type ChargeStatus } from "@omvi/core";
import { Copy } from "lucide-react";
import { Badge, Button } from "../../components/ui";
import { copyText } from "../../lib/clipboard";
import { formatDateTime } from "../../lib/utils";
import { toast } from "sonner";
import { QrCode } from "./qr-code";
import type { OnlineCharge } from "./types";

export const STATUS_TONE: Record<ChargeStatus, "amber" | "green" | "slate" | "red" | "purple"> = {
  pending: "amber",
  paid: "green",
  expired: "slate",
  failed: "red",
  review: "purple",
};

export function ChargeStatusBadge({ charge }: { charge: Pick<OnlineCharge, "status" | "reviewReason" | "resolvedAt"> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={STATUS_TONE[charge.status]}>{CHARGE_STATUS_LABELS[charge.status]}</Badge>
      {charge.status === "review" && charge.reviewReason && !charge.resolvedAt && <span className="sr-only">{REVIEW_REASON_LABELS[charge.reviewReason]}</span>}
    </span>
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
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500">Total bayar · {channelText(charge)}</p>
          <p className="text-2xl font-semibold tabular-nums text-slate-900">{formatRupiah(charge.amount)}</p>
          {charge.adminFee > 0 && (
            <p className="text-xs text-slate-500">
              Tagihan {formatRupiah(charge.baseAmount)} + biaya admin {formatRupiah(charge.adminFee)}
            </p>
          )}
        </div>
        <ChargeStatusBadge charge={charge} />
      </div>
      {charge.channel === "qris" && charge.qrString && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <QrCode text={charge.qrString} />
          <Button size="sm" variant="outline" onClick={() => void copy(charge.qrString ?? "", "Teks QRIS")}>
            <Copy className="size-3.5" /> Salin teks QRIS
          </Button>
        </div>
      )}
      {charge.channel === "va" && charge.vaNumber && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          {charge.billerCode && (
            <p className="mb-1 text-sm text-slate-600">
              Kode perusahaan: <span className="font-mono font-semibold">{charge.billerCode}</span>
            </p>
          )}
          <p className="text-xs text-slate-500">Nomor {charge.billerCode ? "pembayaran" : "virtual account"} {gatewayBankName(charge.bankCode)}</p>
          <p className="mt-0.5 break-all font-mono text-xl font-semibold tracking-wide">{charge.vaNumber}</p>
          <Button className="mt-2" size="sm" variant="outline" onClick={() => void copy(charge.vaNumber ?? "", "Nomor VA")}>
            <Copy className="size-3.5" /> Salin nomor
          </Button>
        </div>
      )}
      <p className="text-xs text-slate-500">
        Berlaku sampai {formatDateTime(charge.expiresAt)}. Referensi <span className="font-mono">{charge.externalId}</span>
      </p>
      {charge.status === "pending" && (
        <Button variant="outline" size="sm" onClick={() => void copy(chargeMessageText(charge), "Teks pesan")}>
          <Copy className="size-3.5" /> Salin teks untuk dikirim ke pelanggan
        </Button>
      )}
    </div>
  );
}
