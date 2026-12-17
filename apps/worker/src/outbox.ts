/**
 * Pemroses antrean WhatsApp (tabel message_outbox). Satu "tick" mengirim paling banyak satu pesan,
 * sehingga jeda acak antar pesan dan kuota harian mudah dijamin. Tick dipanggil berkala oleh
 * BullMQ (queue.ts); database tetap satu-satunya sumber kebenaran status pesan.
 *
 * Jaminan tidak kirim dobel:
 * - pesan diambil dengan FOR UPDATE SKIP LOCKED dan ditandai "sending" (ter-commit) SEBELUM WAHA
 *   dipanggil, jadi worker lain / tick lain tidak bisa mengambil pesan yang sama;
 * - pesan yang tertinggal di "sending" (worker mati di tengah kirim) TIDAK dikirim ulang otomatis,
 *   melainkan ditandai gagal "status tidak pasti" supaya diperiksa manusia;
 * - timeout / koneksi putus / HTTP 5xx selain 503 saat kirim juga dianggap tidak pasti dan tidak
 *   dicoba ulang otomatis (engine WAHA bisa error setelah pesan diserahkan ke WhatsApp).
 * Error yang pasti belum terkirim (WAHA mati, HTTP 503/429) dicoba ulang dengan backoff, maks 5 kali.
 * - pesan yang jadwal kirimnya lebih dari 24 jam lalu (basi, mis. reminder yang tertahan saat kirim
 *   otomatis mati) TIDAK pernah dikirim otomatis: ia tetap "held" dengan alasan khusus dan harus
 *   dikirim manual atau dibatalkan admin (keputusan owner #78/#85).
 */
import {
  decideAfterFailure,
  evaluateSendGate,
  localDayRange,
  OUTBOX_MAX_ATTEMPTS,
  randomSendDelayMs,
  STALE_OUTBOX_HOLD_REASON,
  staleOutboxCutoff,
  type SendFailureKind,
  type SessionCheck,
  type WhatsappSendSettings,
} from "@omvi/core";
import { and, count, eq, gte, inArray, lt, lte, ne, or, sql, type Db } from "@omvi/db";
import { messageOutbox, settings as settingsTable } from "@omvi/db/schema";
import { WahaError, wahaMessageKey, type WahaClient, type WahaSendResult } from "@omvi/waha";
import { z } from "zod";

/** Sama dengan skema "whatsapp" di apps/api/src/routes/settings.ts. */
const WhatsappSettingSchema = z.object({
  autoEnabled: z.boolean(),
  minDelaySec: z.number().int().min(0).max(600),
  maxDelaySec: z.number().int().min(0).max(600),
  dailyLimit: z.number().int().min(1).max(5000),
});

export const STALE_SENDING_MESSAGE =
  "Status tidak pasti: worker berhenti saat mengirim, pesan mungkin sudah terkirim. Periksa WhatsApp sebelum kirim ulang.";
export const INVALID_SETTINGS_MESSAGE = "Pengaturan WhatsApp belum ada atau tidak valid (menu Pengaturan)";

export interface OutboxProcessorOptions {
  db: Db;
  /** null = WAHA belum dikonfigurasi: pesan otomatis ditahan. */
  waha: WahaClient | null;
  /** Keterangan bila WAHA belum dikonfigurasi. */
  wahaProblem?: string;
  now?: () => Date;
  random?: () => number;
  /** Pesan "sending" lebih lama dari ini dianggap ditinggal worker yang mati (harus > timeout WAHA). */
  staleSendingMs?: number;
  /** Lama hasil cek sesi WAHA disimpan sebelum dicek ulang. */
  sessionCacheMs?: number;
}

export interface TickResult {
  action: "idle" | "hold" | "wait" | "sent" | "retry" | "failed";
  /** Pesan "sending" basi yang ditandai gagal (tidak pasti). */
  recovered: number;
  /** Pesan yang baru ditahan / alasan tahannya berubah. */
  held: number;
  /** Pesan basi (> 24 jam) yang ditahan permanen sampai ditangani manusia. */
  stale: number;
  /** Pesan ditahan yang dilepas kembali ke antrean. */
  released: number;
  messageId?: string;
  detail?: string;
}

type Claimed = { id: string; toChatId: string; body: string; attempts: number };

export function createOutboxProcessor(opts: OutboxProcessorOptions) {
  const { db, waha } = opts;
  const clock = opts.now ?? (() => new Date());
  const random = opts.random ?? Math.random;
  const staleMs = opts.staleSendingMs ?? 2 * 60_000;
  const sessionCacheMs = opts.sessionCacheMs ?? 30_000;

  /** Paling cepat boleh mengirim lagi. undefined = belum dimuat dari database. */
  let nextSendAt: Date | null | undefined;
  let sessionCache: { at: number; value: SessionCheck } | null = null;

  const isWaha = eq(messageOutbox.channel, "waha");

  async function loadSettings(): Promise<WhatsappSendSettings | null> {
    const [row] = await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, "whatsapp"));
    const parsed = WhatsappSettingSchema.safeParse(row?.value);
    return parsed.success ? parsed.data : null;
  }

  /** Pesan yang tertinggal di "sending" -> gagal (tidak pasti). Tidak pernah dikirim ulang otomatis. */
  async function recoverStale(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - staleMs);
    const rows = await db
      .update(messageOutbox)
      .set({ status: "failed", lastError: STALE_SENDING_MESSAGE })
      .where(and(eq(messageOutbox.status, "sending"), sql`coalesce(${messageOutbox.attemptedAt}, ${messageOutbox.createdAt}) < ${cutoff}`))
      .returning({ id: messageOutbox.id });
    return rows.length;
  }

  /** Pesan basi (jadwal kirim > 24 jam lalu) tidak pernah ikut diproses otomatis. */
  const notStale = (now: Date) => gte(messageOutbox.scheduledAt, staleOutboxCutoff(now));

  /** Pesan antre/ditahan yang sudah basi ditahan dengan alasan khusus; tidak dilepas & tidak diambil lagi. */
  async function holdStale(now: Date): Promise<number> {
    const rows = await db
      .update(messageOutbox)
      .set({ status: "held", holdReason: STALE_OUTBOX_HOLD_REASON })
      .where(
        and(
          isWaha,
          lt(messageOutbox.scheduledAt, staleOutboxCutoff(now)),
          or(
            eq(messageOutbox.status, "queued"),
            and(eq(messageOutbox.status, "held"), sql`${messageOutbox.holdReason} is distinct from ${STALE_OUTBOX_HOLD_REASON}`),
          ),
        ),
      )
      .returning({ id: messageOutbox.id });
    return rows.length;
  }

  async function countDue(now: Date): Promise<number> {
    const [r] = await db
      .select({ n: count() })
      .from(messageOutbox)
      .where(and(isWaha, inArray(messageOutbox.status, ["queued", "held"]), lte(messageOutbox.scheduledAt, now), notStale(now)));
    return r?.n ?? 0;
  }

  /** Pesan WAHA terkirim pada hari kalender Asia/Jakarta yang sama dengan `now`. */
  async function countSentToday(now: Date): Promise<number> {
    const { start, end } = localDayRange(now);
    const [r] = await db
      .select({ n: count() })
      .from(messageOutbox)
      .where(and(isWaha, ne(messageOutbox.status, "manual_done"), gte(messageOutbox.sentAt, start), lt(messageOutbox.sentAt, end)));
    return r?.n ?? 0;
  }

  /** Setelah restart, jeda dihitung dari percobaan kirim terakhir di database. */
  async function initialNextSendAt(settings: WhatsappSendSettings): Promise<Date | null> {
    const [r] = await db
      .select({ last: sql<string | Date | null>`max(${messageOutbox.attemptedAt})` })
      .from(messageOutbox)
      .where(isWaha);
    return r?.last ? new Date(new Date(r.last).getTime() + settings.minDelaySec * 1000) : null;
  }

  async function holdDue(now: Date, reason: string): Promise<number> {
    const rows = await db
      .update(messageOutbox)
      .set({ status: "held", holdReason: reason })
      .where(
        and(
          isWaha,
          lte(messageOutbox.scheduledAt, now),
          notStale(now),
          or(
            eq(messageOutbox.status, "queued"),
            and(eq(messageOutbox.status, "held"), sql`${messageOutbox.holdReason} is distinct from ${reason}`),
          ),
        ),
      )
      .returning({ id: messageOutbox.id });
    return rows.length;
  }

  async function releaseHeld(now: Date): Promise<number> {
    const rows = await db
      .update(messageOutbox)
      .set({ status: "queued", holdReason: null })
      .where(and(isWaha, eq(messageOutbox.status, "held"), notStale(now)))
      .returning({ id: messageOutbox.id });
    return rows.length;
  }

  /** Ambil satu pesan jatuh tempo secara atomik; worker/tick lain melewati baris yang sedang dikunci. */
  async function claim(now: Date): Promise<Claimed | null> {
    const cutoff = staleOutboxCutoff(now);
    const { rows } = await db.execute<Claimed>(sql`
      update message_outbox
         set status = 'sending', attempts = attempts + 1, attempted_at = ${now}, hold_reason = null
       where id = (
         select id from message_outbox
          where channel = 'waha' and status = 'queued' and scheduled_at <= ${now} and scheduled_at >= ${cutoff}
          order by scheduled_at, created_at
          limit 1
          for update skip locked)
      returning id, to_chat_id as "toChatId", body, attempts`);
    return rows[0] ?? null;
  }

  async function checkSession(now: Date): Promise<SessionCheck> {
    if (sessionCache && now.getTime() - sessionCache.at < sessionCacheMs) return sessionCache.value;
    let value: SessionCheck;
    try {
      const s = await waha!.getSession();
      value = { reachable: true, status: s.status };
    } catch (e) {
      const notFound = e instanceof WahaError && e.status === 404;
      value = { reachable: false, error: notFound ? `sesi WAHA "${waha!.session}" tidak ditemukan` : (e as Error).message };
    }
    sessionCache = { at: now.getTime(), value };
    return value;
  }

  function scheduleNext(settings: WhatsappSendSettings) {
    nextSendAt = new Date(clock().getTime() + randomSendDelayMs(settings.minDelaySec, settings.maxDelaySec, random));
  }

  async function handleFailure(msg: Claimed, e: unknown, settings: WhatsappSendSettings): Promise<Partial<TickResult>> {
    const err = e instanceof WahaError ? e : new WahaError("interrupted", e instanceof Error ? e.message : String(e));
    const kind: SendFailureKind = err.uncertain ? "uncertain" : err.retryable ? "retryable" : "permanent";
    const decision = decideAfterFailure({ attempts: msg.attempts, kind, now: clock() });
    sessionCache = null; // cek ulang sesi sebelum pengiriman berikutnya
    scheduleNext(settings);
    const stillSending = and(eq(messageOutbox.id, msg.id), eq(messageOutbox.status, "sending"));

    if (decision.status === "queued") {
      await db
        .update(messageOutbox)
        .set({ status: "queued", scheduledAt: decision.retryAt, lastError: `Percobaan ${msg.attempts}/${OUTBOX_MAX_ATTEMPTS} gagal: ${err.message}` })
        .where(stillSending);
      return { action: "retry", messageId: msg.id, detail: err.message };
    }
    const prefix =
      decision.reason === "uncertain"
        ? "Status tidak pasti, pesan mungkin sudah terkirim (periksa WhatsApp sebelum kirim ulang)"
        : decision.reason === "max_attempts"
          ? `Gagal setelah ${msg.attempts} percobaan`
          : "Gagal permanen";
    await db.update(messageOutbox).set({ status: "failed", lastError: `${prefix}: ${err.message}` }).where(stillSending);
    return { action: "failed", messageId: msg.id, detail: err.message };
  }

  async function tick(): Promise<TickResult> {
    const now = clock();
    const result: TickResult = { action: "idle", recovered: await recoverStale(now), held: 0, stale: await holdStale(now), released: 0 };
    if ((await countDue(now)) === 0) return result;

    const settings = await loadSettings();
    if (!settings) {
      return { ...result, action: "hold", held: await holdDue(now, INVALID_SETTINGS_MESSAGE), detail: INVALID_SETTINGS_MESSAGE };
    }
    if (nextSendAt === undefined) nextSendAt = await initialNextSendAt(settings);

    const base = {
      now,
      settings,
      wahaConfigured: waha !== null,
      wahaProblem: opts.wahaProblem,
      sentToday: await countSentToday(now),
      nextSendAt,
    };
    // Pengaturan, konfigurasi & kuota dicek dulu; sesi WAHA hanya dicek bila memang akan mengirim.
    let gate = evaluateSendGate(base);
    if (gate.action !== "hold" && waha) gate = evaluateSendGate({ ...base, session: await checkSession(now) });

    if (gate.action === "hold") return { ...result, action: "hold", held: await holdDue(now, gate.message), detail: gate.message };
    result.released = await releaseHeld(now);
    if (gate.action === "wait") return { ...result, action: "wait", detail: `jeda sampai ${gate.until.toISOString()}` };

    if (!waha) return result; // tidak mungkin: gerbang sudah menahan bila WAHA belum dikonfigurasi
    const msg = await claim(now);
    if (!msg) return result; // diambil worker lain

    let sent: WahaSendResult;
    try {
      sent = await waha.sendText(msg.toChatId, msg.body);
    } catch (e) {
      return { ...result, ...(await handleFailure(msg, e, settings)) };
    }
    await db
      .update(messageOutbox)
      .set({ status: "sent", sentAt: clock(), providerMessageId: sent.id ? wahaMessageKey(sent.id) : null, lastError: null })
      .where(and(eq(messageOutbox.id, msg.id), eq(messageOutbox.status, "sending")));
    scheduleNext(settings);
    return { ...result, action: "sent", messageId: msg.id };
  }

  return { tick };
}

export type OutboxProcessor = ReturnType<typeof createOutboxProcessor>;

/** Ringkasan satu baris untuk log; null bila tidak ada yang perlu dicatat. */
export function describeTick(r: TickResult): string | null {
  const parts: string[] = [];
  if (r.recovered) parts.push(`${r.recovered} pesan "sending" basi ditandai gagal (tidak pasti)`);
  if (r.stale) parts.push(`${r.stale} pesan basi (> 24 jam) ditahan, tidak dikirim otomatis`);
  if (r.held) parts.push(`${r.held} pesan ditahan: ${r.detail ?? ""}`);
  if (r.released) parts.push(`${r.released} pesan dilepas ke antrean`);
  if (r.action === "sent") parts.push(`pesan ${r.messageId} terkirim`);
  if (r.action === "retry") parts.push(`pesan ${r.messageId} gagal, dicoba lagi nanti: ${r.detail ?? ""}`);
  if (r.action === "failed") parts.push(`pesan ${r.messageId} gagal: ${r.detail ?? ""}`);
  return parts.length ? `[wa] ${parts.join("; ")}` : null;
}
