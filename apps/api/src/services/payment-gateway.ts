/**
 * KONTRAK payment gateway yang dipakai portal pelanggan. Berkas ini hanya KERANGKA (stub) sampai integrator
 * menggantinya dengan layanan gateway yang sebenarnya (paket kerja lain): gateway belum aktif, jadi
 * getGatewaySettingsPublic() melaporkan enabled=false dan createGatewayCheckout() selalu menolak.
 *
 * Portal HANYA memanggil dua fungsi ini; bentuk argumen dan hasilnya tidak boleh diubah tanpa
 * menyesuaikan routes/portal.ts.
 */
import { HTTPException } from "hono/http-exception";
import type { AuditActor } from "../lib/audit";

export type GatewayChannel = "qris" | "va";

export interface GatewayCheckoutInput {
  subscriptionId: string;
  periods: number;
  channel: GatewayChannel;
  /** Kode bank untuk virtual account (mis. "BCA"); kosong untuk QRIS. */
  bankCode?: string;
  actor: AuditActor;
}

export interface GatewayCheckout {
  checkoutId: string;
  provider: string;
  channel: GatewayChannel;
  /** Nominal (Rupiah) yang harus dibayar. */
  amount: number;
  expiresAt: string;
  qrString?: string;
  vaNumber?: string;
  bankCode?: string;
  payUrl?: string;
}

export interface GatewaySettingsPublic {
  enabled: boolean;
  channels: string[];
  banks: string[];
}

export async function getGatewaySettingsPublic(): Promise<GatewaySettingsPublic> {
  return { enabled: false, channels: [], banks: [] };
}

export async function createGatewayCheckout(_input: GatewayCheckoutInput): Promise<GatewayCheckout> {
  throw new HTTPException(409, { message: "Pembayaran online belum aktif" });
}
