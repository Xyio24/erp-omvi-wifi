/**
 * Status WhatsApp untuk kartu di Pengaturan & halaman Pesan WhatsApp: konfigurasi WAHA, status
 * sesi, kuota harian, dan isi antrean. Aman saat WAHA mati: error ditampilkan, bukan dilempar.
 * Daftar grup WAHA dipakai untuk memilih chat ID grup teknisi / NOC.
 */
import { localDayRange, remainingDailyQuota, WAHA_SESSION_READY, type OutboxStatus } from "@omvi/core";
import { and, count, eq, gte, lt, ne } from "@omvi/db";
import { messageOutbox } from "@omvi/db/schema";
import { isWahaError, type WahaSessionInfo } from "@omvi/waha";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { wahaAccess, webhookHmacKey } from "../lib/whatsapp";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";
import { MESSAGE_SENDER_ROLES } from "./messages";
import { getSetting } from "./settings";

function wahaErrorMessage(e: unknown, session: string): string {
  if (isWahaError(e) && e.status === 404) return `Sesi WAHA "${session}" belum dibuat`;
  return e instanceof Error ? e.message : "Gagal menghubungi WAHA";
}

export const whatsappRoutes = new Hono<AuthedEnv>()
  .get("/status", requireRole(...MESSAGE_SENDER_ROLES), async (c) => {
    const now = new Date();
    const access = wahaAccess();
    const { start, end } = localDayRange(now);

    const sessionCheck = (async (): Promise<{ session: WahaSessionInfo | null; sessionError: string | null }> => {
      if (!access.configured) return { session: null, sessionError: null };
      try {
        return { session: await access.client.getSession(), sessionError: null };
      } catch (e) {
        return { session: null, sessionError: wahaErrorMessage(e, access.client.session) };
      }
    })();

    const [wa, [sent], perStatus, { session, sessionError }] = await Promise.all([
      getSetting("whatsapp"),
      // Sama dengan hitungan kuota di worker: pesan WAHA terkirim hari ini (WIB), bukan kiriman manual.
      db
        .select({ n: count() })
        .from(messageOutbox)
        .where(
          and(
            eq(messageOutbox.channel, "waha"),
            ne(messageOutbox.status, "manual_done"),
            gte(messageOutbox.sentAt, start),
            lt(messageOutbox.sentAt, end),
          ),
        ),
      db.select({ status: messageOutbox.status, n: count() }).from(messageOutbox).groupBy(messageOutbox.status),
      sessionCheck,
    ]);
    const sentToday = sent?.n ?? 0;
    const counts = Object.fromEntries(perStatus.map((p) => [p.status, p.n])) as Partial<Record<OutboxStatus, number>>;

    return c.json({
      configured: access.configured,
      problem: access.configured ? null : access.reason,
      session,
      sessionError,
      ready: session?.status === WAHA_SESSION_READY,
      autoEnabled: wa.autoEnabled,
      dailyLimit: wa.dailyLimit,
      minDelaySec: wa.minDelaySec,
      maxDelaySec: wa.maxDelaySec,
      sentToday,
      remainingToday: remainingDailyQuota(wa.dailyLimit, sentToday),
      counts: {
        queued: counts.queued ?? 0,
        held: counts.held ?? 0,
        sending: counts.sending ?? 0,
        failed: counts.failed ?? 0,
        manual_pending: counts.manual_pending ?? 0,
      },
      webhookConfigured: webhookHmacKey() !== null,
      checkedAt: now.toISOString(),
    });
  })
  /** Grup WhatsApp yang diikuti nomor WAHA (untuk memilih chat ID grup tujuan). */
  .get("/groups", requireRole("admin", "noc"), async (c) => {
    const access = wahaAccess();
    if (!access.configured) throw new HTTPException(503, { message: `WAHA belum dikonfigurasi: ${access.reason}` });
    try {
      return c.json(await access.client.listGroups());
    } catch (e) {
      throw new HTTPException(502, { message: wahaErrorMessage(e, access.client.session) });
    }
  });
