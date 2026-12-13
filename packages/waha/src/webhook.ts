/**
 * Webhook WAHA: verifikasi HMAC SHA-512 dan pembacaan event "message.ack".
 * WAHA menandatangani badan mentah (raw body) dengan kunci WHATSAPP_HOOK_HMAC_KEY dan mengirim
 * hasilnya (hex) di header X-Webhook-Hmac, algoritma di X-Webhook-Hmac-Algorithm: sha512.
 * Referensi: https://waha.devlike.pro/docs/how-to/events/
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const WAHA_HMAC_HEADER = "x-webhook-hmac";
export const WAHA_HMAC_ALGORITHM_HEADER = "x-webhook-hmac-algorithm";

/** Tanda tangan HMAC SHA-512 (hex) untuk badan webhook. Dipakai WAHA palsu di tes. */
export function signWahaWebhook(rawBody: string | Uint8Array, key: string): string {
  return createHmac("sha512", key).update(rawBody).digest("hex");
}

/** True hanya bila kunci & tanda tangan ada dan cocok (perbandingan waktu-konstan). */
export function verifyWahaWebhook(
  rawBody: string | Uint8Array,
  signature: string | null | undefined,
  key: string | null | undefined,
  algorithm?: string | null,
): boolean {
  if (!key || !signature) return false;
  if (algorithm && algorithm.trim().toLowerCase() !== "sha512") return false;
  const sig = signature.trim();
  if (!/^[0-9a-fA-F]{128}$/.test(sig)) return false;
  const expected = createHmac("sha512", key).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(sig, "hex"), expected);
}

/**
 * Kunci pesan WhatsApp dari ID WAHA, supaya ID dari respons sendText dan dari webhook bisa
 * dicocokkan walau formatnya berbeda per engine:
 * "true_6281200000001@c.us_3EB0ABC" -> "3EB0ABC", "false_1203...@g.us_ABC_628...@c.us" -> "ABC", "ABC" -> "ABC".
 */
export function wahaMessageKey(id: string): string {
  const trimmed = id.trim();
  const m = /^(?:true|false)_[^_]+_([^_]+)/.exec(trimmed);
  return m ? m[1]! : trimmed;
}

/** Nilai ack WAHA (event message.ack). */
export const WAHA_ACK = { ERROR: -1, PENDING: 0, SERVER: 1, DEVICE: 2, READ: 3, PLAYED: 4 } as const;
const ACK_BY_NAME: Record<string, number> = WAHA_ACK;

export interface WahaWebhookEvent {
  event: string;
  session: string | null;
  payload: unknown;
}

/** Amplop event webhook ({ event, session, payload }); null bila bentuknya tidak dikenal. */
export function parseWahaWebhook(data: unknown): WahaWebhookEvent | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  if (typeof o.event !== "string" || !o.event) return null;
  return { event: o.event, session: typeof o.session === "string" ? o.session : null, payload: o.payload };
}

export interface WahaAck {
  /** ID pesan asli dari WAHA. */
  messageId: string;
  /** Hasil wahaMessageKey(messageId), dicocokkan dengan message_outbox.provider_message_id. */
  messageKey: string;
  /** -1 gagal, 0 pending, 1 server, 2 diterima perangkat, 3 dibaca, 4 diputar. */
  ack: number;
}

/** Isi event message.ack; null bila tidak valid. */
export function parseWahaAck(payload: unknown): WahaAck | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const rawId = p.id && typeof p.id === "object" ? (p.id as { _serialized?: unknown })._serialized : p.id;
  if (typeof rawId !== "string" || !rawId.trim() || rawId.length > 300) return null;
  let ack: number | undefined;
  if (typeof p.ack === "number" && Number.isInteger(p.ack)) ack = p.ack;
  else if (typeof p.ackName === "string") ack = ACK_BY_NAME[p.ackName.toUpperCase()];
  if (ack === undefined || ack < WAHA_ACK.ERROR || ack > WAHA_ACK.PLAYED) return null;
  return { messageId: rawId, messageKey: wahaMessageKey(rawId), ack };
}
