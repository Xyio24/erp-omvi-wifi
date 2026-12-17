/**
 * Webhook publik (tanpa sesi login). Setiap webhook WAJIB memverifikasi rahasia.
 *
 * WAHA: POST /api/webhooks/waha. WAHA menandatangani badan mentah dengan HMAC SHA-512
 * (env WHATSAPP_HOOK_HMAC_KEY di container WAHA = WAHA_WEBHOOK_HMAC_KEY di API). Permintaan tanpa
 * tanda tangan, dengan tanda tangan salah, atau saat kunci belum diatur di server, ditolak.
 * Event yang dipakai: message.ack -> status baca/terima pesan di log (dicocokkan lewat
 * providerMessageId). Ack ERROR menandai pesan terkirim sebagai gagal; ack diterima/dibaca yang
 * datang sesudahnya mengembalikannya ke "terkirim". message / message.any -> pesan masuk pelanggan ke Kotak
 * Masuk WhatsApp (services/inbox.ts; pesan sendiri, grup, status, channel, dan pesan ganda diabaikan).
 * Event lain diterima (200) lalu diabaikan supaya WAHA tidak mengulang kirim.
 */
import { nextAck } from "@omvi/core";
import { and, eq } from "@omvi/db";
import { auditLogs, messageOutbox } from "@omvi/db/schema";
import { parseWahaAck, parseWahaIncomingMessage, parseWahaWebhook, verifyWahaWebhook, WAHA_ACK, WAHA_MESSAGE_EVENTS, WAHA_HMAC_ALGORITHM_HEADER, WAHA_HMAC_HEADER } from "@omvi/waha";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { db } from "../db";
import { clientIp } from "../lib/audit";
import { rateLimit } from "../lib/rate-limit";
import { handleGatewayWebhook } from "../services/payment-gateway";
import { webhookHmacKey } from "../lib/whatsapp";
import { ingestIncomingMessage } from "../services/inbox";
import type { AppEnv } from "../types";

/** Event WAHA yang dipakai kecil (ack, status sesi); batasi supaya tidak bisa dibanjiri badan besar. */
export const WAHA_WEBHOOK_MAX_BYTES = 256 * 1024;
export const ACK_ERROR_MESSAGE = "WhatsApp melaporkan pesan gagal terkirim (ack ERROR)";

/** Notifikasi payment gateway kecil (satu transaksi); batasi supaya tidak bisa dibanjiri badan besar. */
export const GATEWAY_WEBHOOK_MAX_BYTES = 64 * 1024;

/**
 * Batas laju per IP pengirim (per menit): jauh di atas lalu lintas sah (WAHA melapor ack/pesan per pesan, provider
 * pembayaran per transaksi), hanya untuk membatasi banjir permintaan palsu terhadap endpoint tanpa sesi ini.
 */
export const WEBHOOK_RATE_LIMITS = { waha: { limit: 1200, windowSec: 60 }, payments: { limit: 300, windowSec: 60 } } as const;

export const webhookRoutes = new Hono<AppEnv>()
  /**
   * Payment gateway: POST /api/webhooks/payments/:provider (simulator | midtrans | xendit). Publik, tanpa sesi;
   * tanda tangan diverifikasi di services/payment-gateway.ts (SHA-512 Midtrans, x-callback-token Xendit, HMAC simulator).
   * Selalu 200 untuk notifikasi sah (juga duplikat) supaya provider berhenti mengulang; 401 untuk tanda tangan salah.
   */
  .post(
    "/payments/:provider",
    rateLimit({ name: "webhook-payments", ...WEBHOOK_RATE_LIMITS.payments }),
    bodyLimit({ maxSize: GATEWAY_WEBHOOK_MAX_BYTES, onError: (c) => c.json({ error: "Badan permintaan terlalu besar" }, 413) }),
    async (c) => {
      const raw = new Uint8Array(await c.req.arrayBuffer());
      const res = await handleGatewayWebhook(c.req.param("provider"), raw, (name) => c.req.header(name), {
        ip: clientIp(c),
        userAgent: c.req.header("user-agent") ?? null,
      });
      return c.json(res.body, res.status);
    },
  )
  .post(
  "/waha",
  rateLimit({ name: "webhook-waha", ...WEBHOOK_RATE_LIMITS.waha }),
  bodyLimit({ maxSize: WAHA_WEBHOOK_MAX_BYTES, onError: (c) => c.json({ error: "Badan permintaan terlalu besar" }, 413) }),
  async (c) => {
    const key = webhookHmacKey();
    if (!key) return c.json({ error: "Webhook WAHA belum dikonfigurasi (WAHA_WEBHOOK_HMAC_KEY)" }, 503);

    const raw = new Uint8Array(await c.req.arrayBuffer());
    if (!verifyWahaWebhook(raw, c.req.header(WAHA_HMAC_HEADER), key, c.req.header(WAHA_HMAC_ALGORITHM_HEADER))) {
      return c.json({ error: "Tanda tangan webhook tidak valid" }, 401);
    }

    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return c.json({ error: "JSON tidak valid" }, 400);
    }
    const event = parseWahaWebhook(data);
    if (!event) return c.json({ error: "Format event WAHA tidak dikenal" }, 400);

    const session = process.env.WAHA_SESSION?.trim() || "default";
    if (event.session && event.session !== session) return c.json({ ok: true, ignored: "session" });
    if ((WAHA_MESSAGE_EVENTS as readonly string[]).includes(event.event)) {
      const incoming = parseWahaIncomingMessage(event.payload);
      if (!incoming) return c.json({ error: "Payload pesan tidak valid" }, 400);
      const result = await ingestIncomingMessage(incoming);
      return c.json({ ok: true, inbox: result.status, ...(result.status === "ignored" ? { reason: result.reason } : {}) });
    }
    if (event.event !== "message.ack") return c.json({ ok: true, ignored: event.event });

    const ack = parseWahaAck(event.payload);
    if (!ack) return c.json({ error: "Payload message.ack tidak valid" }, 400);

    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(messageOutbox)
        .where(and(eq(messageOutbox.channel, "waha"), eq(messageOutbox.providerMessageId, ack.messageKey)))
        .for("update");
      let n = 0;
      for (const row of rows) {
        const value = nextAck(row.ack, ack.ack);
        if (value === row.ack) continue;
        const failedNow = value === WAHA_ACK.ERROR && row.status === "sent";
        // Ack ERROR lalu ack diterima/dibaca (event tidak berurutan / WhatsApp mengirim ulang sendiri):
        // pesan ternyata sampai, jadi status "gagal" karena ack dicabut supaya tidak dikirim ulang (dobel).
        const recoveredNow = value >= WAHA_ACK.DEVICE && row.status === "failed" && row.lastError === ACK_ERROR_MESSAGE;
        const statusChange = failedNow
          ? { status: "failed" as const, lastError: ACK_ERROR_MESSAGE }
          : recoveredNow
            ? { status: "sent" as const, lastError: null }
            : {};
        await tx
          .update(messageOutbox)
          .set({ ack: value, ackAt: new Date(), ...statusChange })
          .where(eq(messageOutbox.id, row.id));
        n += 1;
        // Perubahan status karena laporan WhatsApp dicatat di audit (ack biasa tidak, supaya log tidak banjir).
        if (failedNow || recoveredNow) {
          await tx.insert(auditLogs).values({
            actorUserId: null,
            actorLabel: "WAHA (webhook)",
            action: failedNow ? "message.ack_failed" : "message.ack_recovered",
            entityType: "message",
            entityId: row.id,
            before: { status: row.status, ack: row.ack },
            after: { status: failedNow ? "failed" : "sent", ack: value },
            ip: clientIp(c),
            userAgent: c.req.header("user-agent") ?? null,
          });
        }
      }
      return n;
    });
    return c.json({ ok: true, matched: updated });
  },
);
