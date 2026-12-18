/** Dialog "Buat QR / VA": staf membuat tagihan online untuk satu layanan lalu menyalin QR/VA untuk dikirim manual. */
import { formatRupiah, GATEWAY_CHANNEL_LABELS, GATEWAY_MAX_PERIODS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Dialog, ErrorBlock, Field, LoadingState, Select } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { useReturnFocus } from "../kasir/return-focus";
import { ChargePayload, GatewayOffNotice } from "./charge-view";
import { GATEWAY_KEYS, publicSettingsQuery } from "./queries";
import type { CheckoutResponse, OnlineCharge } from "./types";

export function CheckoutDialog({
  subscriptionId,
  packageLabel,
  unitPrice,
  onClose,
}: {
  subscriptionId: string;
  /** Nama paket untuk ringkasan (opsional). */
  packageLabel?: string;
  /** Harga paket per periode untuk perkiraan nominal (opsional; nominal pasti dihitung server). */
  unitPrice?: number;
  onClose: () => void;
}) {
  useReturnFocus();
  const settings = useQuery(publicSettingsQuery);
  const [periods, setPeriods] = useState(1);
  const [channel, setChannel] = useState<"qris" | "va">("qris");
  const [bankCode, setBankCode] = useState("");
  const [created, setCreated] = useState<OnlineCharge | null>(null);

  const create = useApiMutation({
    fn: () => api<CheckoutResponse>("/payment-gateway/checkout", { method: "POST", body: { subscriptionId, periods, channel, bankCode: channel === "va" ? bankCode : null } }),
    invalidate: GATEWAY_KEYS,
    success: (r) => (r.checkout.reused ? "QR/VA yang masih berlaku dipakai ulang" : "QR/VA dibuat"),
    onSuccess: (r) => setCreated(r.charge),
  });

  const channels = settings.data?.channels ?? [];
  const effectiveChannel = channels.includes(channel) ? channel : (channels[0] ?? channel);
  const banks = settings.data?.banks ?? [];
  const canSubmit = settings.data?.enabled && (effectiveChannel === "qris" || bankCode !== "");

  return (
    <Dialog
      open
      onClose={onClose}
      title="Buat QR / virtual account"
      description={packageLabel ? `Pembayaran online untuk paket ${packageLabel}. Konfirmasi masuk otomatis setelah pelanggan membayar.` : "Konfirmasi masuk otomatis setelah pelanggan membayar."}
      footer={
        created ? (
          <Button onClick={onClose}>Selesai</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Batal
            </Button>
            <Button
              loading={create.isPending}
              disabled={!canSubmit}
              onClick={() => {
                setChannel(effectiveChannel);
                create.mutate(undefined);
              }}
            >
              Buat
            </Button>
          </>
        )
      }
    >
      {created ? (
        <ChargePayload charge={created} />
      ) : settings.isPending ? (
        <LoadingState label="Memuat pengaturan pembayaran online…" />
      ) : settings.isError ? (
        <ErrorBlock error={settings.error} onRetry={() => void settings.refetch()} />
      ) : !settings.data.enabled ? (
        <GatewayOffNotice>Pembayaran online belum aktif. Owner dapat mengaktifkannya di Pengaturan › Payment gateway.</GatewayOffNotice>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Jumlah periode" hint={unitPrice ? `Perkiraan ${formatRupiah(unitPrice * periods)} (belum termasuk biaya admin)` : undefined}>
            {(id, describedBy) => (
              <Select id={id} aria-describedby={describedBy} value={periods} onChange={(e) => setPeriods(Number(e.target.value))}>
                {Array.from({ length: GATEWAY_MAX_PERIODS }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n} periode
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Cara bayar">
            {(id) => (
              <Select id={id} value={effectiveChannel} onChange={(e) => setChannel(e.target.value as "qris" | "va")}>
                {channels.map((c) => (
                  <option key={c} value={c}>
                    {GATEWAY_CHANNEL_LABELS[c]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {effectiveChannel === "va" && (
            <Field label="Bank" className="sm:col-span-2">
              {(id) => (
                <Select id={id} value={bankCode} onChange={(e) => setBankCode(e.target.value)}>
                  <option value="">Pilih bank…</option>
                  {banks.map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
        </div>
      )}
    </Dialog>
  );
}
