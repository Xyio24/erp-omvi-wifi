/**
 * Provider "simulator": deterministik, tanpa jaringan. Dipakai tes dan demo; menghasilkan QR/VA
 * palsu dan memverifikasi webhook bertanda tangan HMAC-SHA256 (header x-simulator-signature:
 * "sha256=<hex>" atas badan mentah). `signSimulatorWebhook` membuat tanda tangan itu untuk tes,
 * demo, dan tombol "Simulasikan pembayaran" di ERP.
 */
import { createHash } from "node:crypto";
import type { CreateChargeInput, CreatedCharge, GatewayAdapter, GatewayCredentials, NormalizedNotification, NormalizedStatus, VerifyResult } from "./types";
import { hmacSha256Hex, parseJsonObject, parseRupiah, safeEqual, str } from "./util";

export const SIMULATOR_SIGNATURE_HEADER = "x-simulator-signature";

export function signSimulatorWebhook(rawBody: string | Uint8Array, secret: string): string {
  return `sha256=${hmacSha256Hex(secret, rawBody)}`;
}

export interface SimulatorEventInput {
  eventId: string;
  externalId: string;
  status: "paid" | "expired" | "failed" | "pending";
  amount?: number | null;
  paidAt?: Date | null;
}

/** Badan webhook simulator + tanda tangannya. */
export function buildSimulatorWebhook(event: SimulatorEventInput, secret: string): { body: string; signature: string } {
  const body = JSON.stringify({
    event_id: event.eventId,
    external_id: event.externalId,
    status: event.status,
    amount: event.amount ?? null,
    paid_at: event.paidAt ? event.paidAt.toISOString() : null,
  });
  return { body, signature: signSimulatorWebhook(body, secret) };
}

/** Nomor VA deterministik 16 digit dari referensi. */
function fakeVaNumber(externalId: string, bankCode: string): string {
  const digits = BigInt(`0x${createHash("sha256").update(`${bankCode}:${externalId}`).digest("hex").slice(0, 14)}`).toString().padStart(12, "0").slice(-12);
  return `8808${digits}`;
}

export const simulatorAdapter: GatewayAdapter = {
  provider: "simulator",

  async createCharge(_creds: GatewayCredentials, input: CreateChargeInput): Promise<CreatedCharge> {
    const providerRef = `sim-${input.externalId}`;
    if (input.channel === "qris") {
      return { providerRef, qrString: `SIMULATOR-QRIS|${input.externalId}|${input.amount}`, expiresAt: input.expiresAt };
    }
    const bankCode = input.bankCode ?? "BCA";
    return { providerRef, vaNumber: fakeVaNumber(input.externalId, bankCode), bankCode, expiresAt: input.expiresAt };
  },

  verifyWebhook(rawBody, header, candidates): VerifyResult {
    const signature = header(SIMULATOR_SIGNATURE_HEADER);
    const usable = candidates.filter((c) => c.webhookSecret);
    if (!usable.length) return { ok: false, reason: "no_credentials", message: "Rahasia webhook simulator belum tersedia" };
    if (!signature) return { ok: false, reason: "bad_signature", message: "Tanda tangan webhook tidak ada" };
    const matched = usable.find((c) => safeEqual(signSimulatorWebhook(rawBody, c.webhookSecret!), signature.trim()));
    if (!matched) return { ok: false, reason: "bad_signature", message: "Tanda tangan webhook tidak valid" };

    const body = parseJsonObject(rawBody);
    const eventId = str(body?.event_id);
    const externalId = str(body?.external_id);
    const status = str(body?.status);
    if (!body || !eventId || !externalId || !status || !["paid", "expired", "failed", "pending"].includes(status)) {
      return { ok: false, reason: "bad_payload", message: "Isi webhook simulator tidak lengkap" };
    }
    const paidAtRaw = str(body.paid_at);
    const paidAt = paidAtRaw && !Number.isNaN(Date.parse(paidAtRaw)) ? new Date(paidAtRaw) : null;
    const notification: NormalizedNotification = {
      eventId,
      externalId,
      status: status as NormalizedStatus,
      amount: parseRupiah(body.amount),
      paidAt,
      providerRef: `sim-${externalId}`,
      rawStatus: status,
    };
    return { ok: true, notification, environment: matched.environment };
  },
};
