/**
 * Adapter Midtrans (Core API) ditulis dari dokumentasi publik: https://docs.midtrans.com
 *
 * - QRIS:  POST /v2/charge  { payment_type: "qris", qris: { acquirer: "gopay" } }  -> qr_string
 * - VA:    POST /v2/charge  { payment_type: "bank_transfer", bank_transfer: { bank } } -> va_numbers[0].va_number
 *          (Permata: permata_va_number; Mandiri: payment_type "echannel" -> bill_key + biller_code)
 * - Status: GET /v2/{order_id}/status
 * - Notifikasi HTTP: signature_key = SHA512(order_id + status_code + gross_amount + ServerKey)
 *
 * Header Authorization: Basic base64(ServerKey + ":"). Sandbox: api.sandbox.midtrans.com, produksi: api.midtrans.com.
 * Belum diuji ke Midtrans sungguhan (tes memakai fetch palsu); verifikasi dulu di sandbox sebelum live.
 */
import type { GatewayChannel, GatewayEnvironment } from "@omvi/core";
import { callJson, defaultFetch } from "./http";
import { GatewayError, type CreateChargeInput, type CreatedCharge, type FetchLike, type GatewayAdapter, type GatewayCredentials, type NormalizedNotification, type NormalizedStatus, type StatusResult, type VerifyResult } from "./types";
import { basicAuth, parseJsonObject, parseRupiah, safeEqual, sha512Hex, str } from "./util";

export const MIDTRANS_BASE_URL: Record<GatewayEnvironment, string> = {
  sandbox: "https://api.sandbox.midtrans.com",
  production: "https://api.midtrans.com",
};

/** Kode bank kita -> nilai `bank` Midtrans (bank_transfer). Mandiri memakai echannel. */
const BANK_TRANSFER: Record<string, string> = { BCA: "bca", BNI: "bni", BRI: "bri", PERMATA: "permata", CIMB: "cimb" };

/** transaction_status Midtrans -> status ternormalisasi. */
export function midtransStatus(transactionStatus: string, fraudStatus: string | null): NormalizedStatus {
  switch (transactionStatus) {
    case "settlement":
      return "paid";
    case "capture":
      return fraudStatus === null || fraudStatus === "accept" ? "paid" : "pending";
    case "pending":
    case "authorize":
      return "pending";
    case "expire":
      return "expired";
    case "cancel":
    case "deny":
    case "failure":
      return "failed";
    default:
      // refund, partial_refund, chargeback, ...: bukan notifikasi pembayaran masuk
      return "ignored";
  }
}

/** "2026-12-15 10:30:00" (WIB, UTC+7) -> Date. */
function parseMidtransTime(v: unknown): Date | null {
  const s = str(v);
  const m = s ? /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(s) : null;
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}+07:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function requireServerKey(creds: GatewayCredentials): string {
  if (!creds.apiKey) throw new GatewayError("Server Key Midtrans belum diisi", 0);
  return creds.apiKey;
}

export function createMidtransAdapter(fetchImpl: FetchLike = defaultFetch): GatewayAdapter {
  const call = async (creds: GatewayCredentials, method: "GET" | "POST", path: string, body?: unknown) => {
    const key = requireServerKey(creds);
    return callJson(fetchImpl, `${MIDTRANS_BASE_URL[creds.environment]}${path}`, { method, headers: { authorization: basicAuth(key) }, body }, [key]);
  };

  return {
    provider: "midtrans",

    async createCharge(creds, input: CreateChargeInput): Promise<CreatedCharge> {
      const minutes = Math.max(1, Math.ceil((input.expiresAt.getTime() - (input.now ?? new Date()).getTime()) / 60_000));
      const common = {
        transaction_details: { order_id: input.externalId, gross_amount: input.amount },
        custom_expiry: { expiry_duration: minutes, unit: "minute" },
        item_details: [{ id: "internet", price: input.amount, quantity: 1, name: input.label.slice(0, 50) }],
      };
      let body: Record<string, unknown>;
      if (input.channel === "qris") {
        body = { ...common, payment_type: "qris", qris: { acquirer: "gopay" } };
      } else if (input.bankCode === "MANDIRI") {
        body = { ...common, payment_type: "echannel", echannel: { bill_info1: "Pembayaran", bill_info2: input.label.slice(0, 30) } };
      } else {
        const bank = BANK_TRANSFER[input.bankCode ?? ""];
        if (!bank) throw new GatewayError(`Bank ${input.bankCode ?? "-"} tidak didukung Midtrans`, 0);
        body = { ...common, payment_type: "bank_transfer", bank_transfer: { bank } };
      }
      const { json } = await call(creds, "POST", "/v2/charge", body);
      // Midtrans membalas HTTP 200 walau gagal; status_code di badan yang menentukan (201 = berhasil dibuat)
      const code = str(json.status_code);
      if (code !== "201" && code !== "200") {
        throw new GatewayError(`Midtrans menolak pembuatan tagihan (status ${code ?? "?"})`, 0);
      }
      const providerRef = str(json.transaction_id);
      const expiry = parseMidtransTime(json.expiry_time);
      if (input.channel === "qris") {
        const qrString = str(json.qr_string);
        if (!qrString) throw new GatewayError("Midtrans tidak mengembalikan kode QRIS", 0);
        const actions = Array.isArray(json.actions) ? (json.actions as Record<string, unknown>[]) : [];
        const payUrl = str(actions.find((a) => a.name === "generate-qr-code")?.url);
        return { providerRef, qrString, payUrl, expiresAt: expiry };
      }
      if (input.bankCode === "MANDIRI") {
        const billKey = str(json.bill_key);
        if (!billKey) throw new GatewayError("Midtrans tidak mengembalikan kode pembayaran Mandiri", 0);
        return { providerRef, vaNumber: billKey, billerCode: str(json.biller_code), bankCode: "MANDIRI", expiresAt: expiry };
      }
      const vaNumbers = Array.isArray(json.va_numbers) ? (json.va_numbers as Record<string, unknown>[]) : [];
      const vaNumber = str(vaNumbers[0]?.va_number) ?? str(json.permata_va_number);
      if (!vaNumber) throw new GatewayError("Midtrans tidak mengembalikan nomor virtual account", 0);
      return { providerRef, vaNumber, bankCode: input.bankCode ?? null, expiresAt: expiry };
    },

    async getStatus(creds, charge: { externalId: string; providerRef: string | null; channel: GatewayChannel }): Promise<StatusResult> {
      const { json } = await call(creds, "GET", `/v2/${encodeURIComponent(charge.externalId)}/status`);
      const code = str(json.status_code);
      if (code === "404") return { status: "pending", amount: null, paidAt: null, providerRef: null, rawStatus: "not_found" };
      const rawStatus = str(json.transaction_status) ?? "unknown";
      return {
        status: midtransStatus(rawStatus, str(json.fraud_status)),
        amount: parseRupiah(json.gross_amount),
        paidAt: parseMidtransTime(json.settlement_time) ?? parseMidtransTime(json.transaction_time),
        providerRef: str(json.transaction_id),
        rawStatus,
      };
    },

    verifyWebhook(rawBody, _header, candidates): VerifyResult {
      const keys = candidates.filter((c) => c.apiKey);
      if (!keys.length) return { ok: false, reason: "no_credentials", message: "Server Key Midtrans belum diisi" };
      const body = parseJsonObject(rawBody);
      const orderId = str(body?.order_id);
      const statusCode = str(body?.status_code);
      const grossAmount = str(body?.gross_amount);
      const signature = str(body?.signature_key);
      if (!body || !orderId || !statusCode || !grossAmount || !signature) {
        return { ok: false, reason: "bad_signature", message: "Tanda tangan webhook tidak valid" };
      }
      // Hash dihitung dari string persis seperti dikirim ("100000.00"), bukan angka hasil parse
      const matched = keys.find((c) => safeEqual(sha512Hex(`${orderId}${statusCode}${grossAmount}${c.apiKey}`), signature.toLowerCase()));
      if (!matched) return { ok: false, reason: "bad_signature", message: "Tanda tangan webhook tidak valid" };

      const transactionStatus = str(body.transaction_status);
      const transactionId = str(body.transaction_id);
      if (!transactionStatus || !transactionId) return { ok: false, reason: "bad_payload", message: "Isi webhook Midtrans tidak lengkap" };
      const notification: NormalizedNotification = {
        eventId: `${transactionId}:${transactionStatus}:${statusCode}`,
        externalId: orderId,
        status: midtransStatus(transactionStatus, str(body.fraud_status)),
        amount: parseRupiah(grossAmount),
        paidAt: parseMidtransTime(body.settlement_time) ?? parseMidtransTime(body.transaction_time),
        providerRef: transactionId,
        rawStatus: transactionStatus,
      };
      return { ok: true, notification, environment: matched.environment };
    },
  };
}
