/**
 * Pesan masuk dari webhook WAHA (event "message"): hanya bentuk datanya, tanpa I/O.
 * Hanya chat pribadi yang dipakai; grup, status/story, dan channel diabaikan oleh pemanggil
 * lewat `kind`. Isi media TIDAK diunduh, hanya metadata (jenis, nama berkas, ukuran).
 */
import { wahaMessageKey } from "./webhook";

/** Event WAHA yang membawa pesan masuk. "message.any" juga memuat pesan keluar, jadi fromMe disaring. */
export const WAHA_MESSAGE_EVENTS = ["message", "message.any"] as const;

export type WahaChatKind = "private" | "group" | "status" | "channel" | "unsupported";

export interface WahaIncomingMedia {
  mimetype: string | null;
  filename: string | null;
  /** Ukuran berkas (byte) bila WAHA menyertakannya. */
  size: number | null;
}

export interface WahaIncomingMessage {
  /** ID lengkap dari WAHA (kunci dedupe). */
  id: string;
  /** Hasil wahaMessageKey(id). */
  key: string;
  fromMe: boolean;
  kind: WahaChatKind;
  /** Nomor pengirim tanpa "@c.us"/"+", belum dinormalisasi; null bila bukan chat pribadi berbasis nomor. */
  senderPhone: string | null;
  /** Nama tampilan WhatsApp pengirim (pushName), bila ada. */
  pushName: string | null;
  body: string;
  hasMedia: boolean;
  media: WahaIncomingMedia | null;
  /** Waktu pesan menurut WhatsApp. */
  sentAt: Date | null;
}

const MAX_ID = 300;
const MAX_BODY = 20_000;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Jenis chat dari JID pengirim: 628...@c.us (pribadi), ...@g.us (grup), status@broadcast, ...@newsletter (channel). */
export function wahaChatKind(jid: string | null): WahaChatKind {
  if (!jid) return "unsupported";
  const lower = jid.toLowerCase();
  if (lower === "status@broadcast" || lower.endsWith("@broadcast")) return "status";
  if (lower.endsWith("@g.us")) return "group";
  if (lower.endsWith("@newsletter")) return "channel";
  if (lower.endsWith("@c.us") || lower.endsWith("@s.whatsapp.net") || lower.endsWith("@lid")) return "private";
  return "unsupported";
}

/** "628123@c.us" -> "628123"; JID "@lid" (nomor disamarkan WhatsApp) -> null. */
function phoneFromJid(jid: string | null): string | null {
  if (!jid) return null;
  const m = /^(\d{6,20})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/i.exec(jid.trim());
  return m ? m[1]! : null;
}

/**
 * Isi event "message" / "message.any"; null bila bentuknya tidak valid.
 * Untuk JID "@lid" nomor asli dicari di field alternatif (_data.key.remoteJidAlt), kalau tidak ada senderPhone = null.
 */
export function parseWahaIncomingMessage(payload: unknown): WahaIncomingMessage | null {
  const p = obj(payload);
  if (!p) return null;
  const rawId = p.id && typeof p.id === "object" ? (p.id as { _serialized?: unknown })._serialized : p.id;
  if (typeof rawId !== "string" || !rawId.trim() || rawId.length > MAX_ID) return null;
  const id = rawId.trim();

  const from = str(p.from);
  const data = obj(p._data);
  const dataKey = obj(data?.key);
  const kind = wahaChatKind(from);
  const alt = str(dataKey?.remoteJidAlt) ?? str(p.remoteJidAlt);
  const senderPhone = phoneFromJid(from) ?? (kind === "private" ? phoneFromJid(alt) : null);

  const bodyRaw = typeof p.body === "string" ? p.body : "";
  const mediaObj = obj(p.media);
  const hasMedia = p.hasMedia === true || mediaObj !== null;
  const size = typeof mediaObj?.size === "number" && Number.isFinite(mediaObj.size) ? mediaObj.size : typeof mediaObj?.filesize === "number" ? mediaObj.filesize : null;
  const media: WahaIncomingMedia | null = hasMedia
    ? {
        mimetype: str(mediaObj?.mimetype)?.slice(0, 100) ?? null,
        filename: str(mediaObj?.filename)?.slice(0, 200) ?? null,
        size: size !== null && size >= 0 ? Math.floor(size) : null,
      }
    : null;

  const ts = typeof p.timestamp === "number" && Number.isFinite(p.timestamp) && p.timestamp > 0 ? p.timestamp : null;
  const sentAt = ts ? new Date(ts < 1e11 ? ts * 1000 : ts) : null;

  return {
    id,
    key: wahaMessageKey(id),
    fromMe: p.fromMe === true,
    kind,
    senderPhone,
    pushName: (str(data?.notifyName) ?? str(p.notifyName) ?? str(p.pushName))?.trim().slice(0, 100) ?? null,
    body: bodyRaw.slice(0, MAX_BODY),
    hasMedia,
    media,
    sentAt: sentAt && !Number.isNaN(sentAt.getTime()) ? sentAt : null,
  };
}
