/**
 * Halaman kasir: peringatan bila layanan punya tagihan online (QRIS/VA) yang masih menunggu bayar
 * (hindari pembayaran ganda) + tombol membuat QR/VA baru. Tidak menampilkan apa pun bila gateway mati.
 */
import { formatRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { QrCode as QrIcon } from "lucide-react";
import { useState } from "react";
import { Button, StatusGlyph } from "../../components/ui";
import { formatDateTime } from "../../lib/utils";
import { CheckoutDialog } from "./checkout-dialog";
import { channelText } from "./charge-view";
import { pendingChargesQuery, publicSettingsQuery } from "./queries";

export function OnlineChargeNotice({ subscriptionId, payable, unitPrice, packageLabel }: { subscriptionId: string; payable: boolean; unitPrice?: number; packageLabel?: string }) {
  const settings = useQuery(publicSettingsQuery);
  const pending = useQuery({ ...pendingChargesQuery(subscriptionId), refetchInterval: 20_000 });
  const [open, setOpen] = useState(false);
  const items = pending.data?.items ?? [];
  // Galat dulu: diam-diam tanpa peringatan membuat kasir mengira tidak ada tagihan online yang menunggu
  const checkFailed = pending.isError || (settings.isError && items.length === 0);
  if (!checkFailed && !settings.data?.enabled && items.length === 0) return null;
  return (
    <div className="space-y-2">
      {checkFailed && (
        <OnlineChargeCheckFailed
          onRetry={() => {
            void pending.refetch();
            void settings.refetch();
          }}
        />
      )}
      {items.length > 0 && (
        // Muncul saat layanan dipilih (bukan akibat aksi pengguna): status sopan, bukan alert yang memotong pembaca layar
        <div role="status" className="flex gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
          <StatusGlyph shape="triangle" className="mt-0.5 text-warning-strong" />
          <div className="min-w-0">
            <p className="font-medium">Ada tagihan online yang menunggu pembayaran</p>
            <ul className="mt-0.5 text-ink-soft">
              {items.map((c) => (
                <li key={c.id}>
                  {channelText(c)}, {formatRupiah(c.amount)}, berlaku sampai {formatDateTime(c.expiresAt)}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-ink-soft">Pastikan pelanggan belum membayar lewat QR/VA sebelum mencatat pembayaran di kasir, supaya tidak terbayar dua kali.</p>
          </div>
        </div>
      )}
      {payable && settings.data?.enabled && (
        <>
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            <QrIcon className="size-3.5" aria-hidden /> Buat QR / VA
          </Button>
          {open && <CheckoutDialog subscriptionId={subscriptionId} unitPrice={unitPrice} packageLabel={packageLabel} onClose={() => setOpen(false)} />}
        </>
      )}
    </div>
  );
}

/** Pemeriksaan tagihan online gagal: kasir diminta memastikan manual sebelum mencatat pembayaran. */
export function OnlineChargeCheckFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
      <StatusGlyph shape="triangle" className="mt-0.5 text-warning-strong" />
      <div className="min-w-0">
        <p className="font-medium">Tagihan online pelanggan tidak bisa diperiksa</p>
        <p className="mt-0.5 text-ink-soft">Sebelum mencatat pembayaran, pastikan pelanggan belum membayar lewat QR/VA, supaya tidak terbayar dua kali.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={onRetry}>
          Coba lagi
        </Button>
      </div>
    </div>
  );
}
