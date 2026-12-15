/**
 * Adapter Xendit ditulis dari dokumentasi publik: https://docs.xendit.co
 *
 * - Virtual account (closed, sekali pakai): POST /callback_virtual_accounts
 *     { external_id, bank_code, name, expected_amount, is_closed: true, is_single_use: true, expiration_date }
 *     -> account_number. Callback pembayaran: POST ke URL kita dengan header x-callback-token,
 *     badan { payment_id, external_id, amount, bank_code, ... }.
 * - QRIS dinamis (API QR Codes v2, header api-version 2022-07-31): POST /qr_codes
 *     { reference_id, type: "DYNAMIC", currency: "IDR", amount, expires_at } -> qr_string.
 *     Callback "qr.payment": { event, data: { id, reference_id, amount, status: "SUCCEEDED" } }.
 *     Bentuk lama (tanpa api-version): { id, external_id, amount, status: "COMPLETED" } juga diterima.
 *
 * Otorisasi: Basic base64(SecretKey + ":"). Xendit memakai satu host untuk sandbox dan produksi; lingkungan
 * ditentukan oleh kunci (xnd_development_... / xnd_production_...). Webhook diverifikasi dengan callback token
 * (header x-callback-token) yang disalin dari dashboard Xendit. Belum diuji ke Xendit sungguhan (tes memakai
 * fetch palsu); verifikasi dulu dengan kunci development sebelum live.
 */
import type { GatewayChannel } from "@omvi/core";
import { callJson, defaultFetch } from "./http";
import { GatewayError, type CreateChargeInput, type CreatedCharge, type FetchLike, type GatewayAdapter, type GatewayCredentials, type NormalizedNotification, type StatusResult, type VerifyResult } from "./types";
import { basicAuth, parseJsonObject, parseRupiah, safeEqual, str } from "./util";

export const XENDIT_BASE_URL = "https://api.xendit.co";
export const XENDIT_QR_API_VERSION = "2022-07-31";
export const XENDIT_TOKEN_HEADER = "x-callback-token";

/** Kode bank kita -> bank_code Xendit. */
const BANK_CODES: Record<string, string> = { BCA: "BCA", BNI: "BNI", BRI: "BRI", MANDIRI: "MANDIRI", PERMATA: "PERMATA", CIMB: "CIMB" };

function requireSecretKey(creds: GatewayCredentials): string {
  if (!creds.apiKey) throw new GatewayError("Secret Key Xendit belum diisi", 0);
  return creds.apiKey;
}

function parseIso(v: unknown): Date | null {
  const s = str(v);
  if (!s || Number.isNaN(Date.parse(s))) return null;
  return new Date(s);
}

export function createXenditAdapter(fetchImpl: FetchLike = defaultFetch): GatewayAdapter {
  const call = async (creds: GatewayCredentials, method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const key = requireSecretKey(creds);
    return callJson(fetchImpl, `${XENDIT_BASE_URL}${path}`, { method, headers: { authorization: basicAuth(key), ...headers }, body }, [key]);
  };

  return {
    provider: "xendit",

    async createCharge(creds, input: CreateChargeInput): Promise<CreatedCharge> {
      if (input.channel === "qris") {
        const { json } = await call(
          creds,
          "POST",
          "/qr_codes",
          { reference_id: input.externalId, type: "DYNAMIC", currency: "IDR", amount: input.amount, expires_at: input.expiresAt.toISOString() },
          { "api-version": XENDIT_QR_API_VERSION },
        );
        const qrString = str(json.qr_string);
        if (!qrString) throw new GatewayError("Xendit tidak mengembalikan kode QRIS", 0);
        return { providerRef: str(json.id), qrString, expiresAt: parseIso(json.expires_at) ?? input.expiresAt };
      }
      const bankCode = BANK_CODES[input.bankCode ?? ""];
      if (!bankCode) throw new GatewayError(`Bank ${input.bankCode ?? "-"} tidak didukung`, 0);
      const { json } = await call(creds, "POST", "/callback_virtual_accounts", {
        external_id: input.externalId,
        bank_code: bankCode,
        name: input.label.slice(0, 50).toUpperCase(),
        expected_amount: input.amount,
        is_closed: true,
        is_single_use: true,
        expiration_date: input.expiresAt.toISOString(),
      });
      const vaNumber = str(json.account_number);
      if (!vaNumber) throw new GatewayError("Xendit tidak mengembalikan nomor virtual account", 0);
      return { providerRef: str(json.id), vaNumber, bankCode, expiresAt: parseIso(json.expiration_date) ?? input.expiresAt };
    },

    async getStatus(creds, charge: { externalId: string; providerRef: string | null; channel: GatewayChannel }): Promise<StatusResult> {
      if (!charge.providerRef) return { status: "pending", amount: null, paidAt: null, providerRef: null, rawStatus: "no_provider_ref" };
      if (charge.channel === "qris") {
        const { json } = await call(creds, "GET", `/qr_codes/${encodeURIComponent(charge.providerRef)}/payments?limit=10`, undefined, { "api-version": XENDIT_QR_API_VERSION });
        const list = Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
        const paid = list.find((p) => p.status === "SUCCEEDED" || p.status === "COMPLETED");
        if (paid) return { status: "paid", amount: parseRupiah(paid.amount), paidAt: parseIso(paid.created), providerRef: charge.providerRef, rawStatus: String(paid.status) };
        return { status: "pending", amount: null, paidAt: null, providerRef: charge.providerRef, rawStatus: "none" };
      }
      // Xendit tidak menyediakan status "sudah dibayar" pada VA; hanya status VA itu sendiri. Pembayaran VA
      // tetap hanya datang lewat webhook (callback), polling hanya bisa melihat VA nonaktif.
      const { json } = await call(creds, "GET", `/callback_virtual_accounts/${encodeURIComponent(charge.providerRef)}`);
      const raw = str(json.status) ?? "unknown";
      return { status: raw === "INACTIVE" ? "ignored" : "pending", amount: null, paidAt: null, providerRef: charge.providerRef, rawStatus: raw };
    },

    verifyWebhook(rawBody, header, candidates): VerifyResult {
      const tokens = candidates.filter((c) => c.webhookSecret);
      if (!tokens.length) return { ok: false, reason: "no_credentials", message: "Callback token Xendit belum diisi" };
      const given = header(XENDIT_TOKEN_HEADER);
      const matched = given ? tokens.find((c) => safeEqual(c.webhookSecret!, given.trim())) : undefined;
      if (!matched) return { ok: false, reason: "bad_signature", message: "Callback token tidak valid" };

      const body = parseJsonObject(rawBody);
      if (!body) return { ok: false, reason: "bad_payload", message: "Isi webhook Xendit bukan JSON" };
      const ignored = (rawStatus: string): VerifyResult => ({
        ok: true,
        environment: matched.environment,
        notification: { eventId: `ignored:${rawStatus}:${str(body.id) ?? str(body.payment_id) ?? "-"}`, externalId: str(body.external_id) ?? str(body.reference_id) ?? "-", status: "ignored", amount: null, paidAt: null, providerRef: null, rawStatus },
      });

      // QRIS v2: { event: "qr.payment", data: { id, reference_id, amount, status } }
      const data = body.data && typeof body.data === "object" ? (body.data as Record<string, unknown>) : null;
      if (str(body.event) === "qr.payment" && data) {
        const referenceId = str(data.reference_id);
        const paymentId = str(data.id);
        if (!referenceId || !paymentId) return { ok: false, reason: "bad_payload", message: "Isi webhook QR Xendit tidak lengkap" };
        const rawStatus = str(data.status) ?? "unknown";
        const notification: NormalizedNotification = {
          eventId: `qr:${paymentId}:${rawStatus}`,
          externalId: referenceId,
          status: rawStatus === "SUCCEEDED" ? "paid" : rawStatus === "FAILED" ? "failed" : "ignored",
          amount: parseRupiah(data.amount),
          paidAt: parseIso(data.created),
          providerRef: str(data.qr_id),
          rawStatus,
        };
        return { ok: true, notification, environment: matched.environment };
      }
      // QRIS bentuk lama: { id, external_id, amount, status: "COMPLETED" }
      if (str(body.status) === "COMPLETED" && str(body.external_id) && str(body.id) && str(body.qr_string)) {
        return {
          ok: true,
          environment: matched.environment,
          notification: { eventId: `qr:${body.id}:COMPLETED`, externalId: String(body.external_id), status: "paid", amount: parseRupiah(body.amount), paidAt: parseIso(body.updated) ?? parseIso(body.created), providerRef: str(body.id), rawStatus: "COMPLETED" },
        };
      }
      // Pembayaran VA: { payment_id, external_id, amount, bank_code, transaction_timestamp }
      const paymentId = str(body.payment_id);
      if (paymentId && str(body.external_id)) {
        return {
          ok: true,
          environment: matched.environment,
          notification: { eventId: `va:${paymentId}`, externalId: String(body.external_id), status: "paid", amount: parseRupiah(body.amount), paidAt: parseIso(body.transaction_timestamp), providerRef: str(body.callback_virtual_account_id), rawStatus: "PAID" },
        };
      }
      // VA dibuat/diperbarui/kedaluwarsa dan jenis lain: diterima lalu diabaikan (kedaluwarsa diurus job kita)
      return ignored(str(body.status) ?? "unknown");
    },
  };
}
