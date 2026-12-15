/**
 * Kotak masuk WhatsApp: simpan pesan masuk dari webhook WAHA, cocokkan nomor ke pelanggan, dan
 * jalankan balasan otomatis berbasis kata kunci (bawaan MATI, pengaturan "inbox").
 *
 * Semua dalam SATU transaksi per pesan, dengan baris percakapan dikunci (FOR UPDATE): pesan dari
 * pengirim yang sama diproses berurutan, jadi "GANGGUAN" dua kali berturut-turut membuat satu tiket
 * lalu satu komentar, dan pengiriman ulang webhook (id pesan sama) tidak memproses apa pun dua kali.
 * Langkah otomatis berjalan di savepoint: bila gagal, pesannya tetap tersimpan (autoAction = "error")
 * supaya WAHA tidak mengulang kirim tanpa akhir.
 *
 * Privasi: data pelanggan (tagihan) hanya dibalas ke nomor yang cocok dengan TEPAT SATU pelanggan.
 * Nomor tak dikenal atau ambigu tidak pernah menerima data. Semua balasan lewat enqueueTemplateMessage
 * (outbox): saat kirim otomatis WhatsApp mati, balasan berstatus manual/ditahan dan TIDAK dikirim.
 */
import {
  classifyPhoneMatch,
  decideAutoReply,
  DEFAULT_INBOX_SETTINGS,
  describeBillLine,
  detectInboxIntent,
  INBOX_HUMAN_ACTIVE_MS,
  INBOX_RATE_WINDOW_MS,
  describeOfficeHours,
  maskCustomerName,
  normalizeMsisdn,
  publicBill,
  TICKET_CATEGORY_LABELS,
  todayLocal,
  type AutoReplyAction,
  type InboxSettings,
  type PhoneMatch,
} from "@omvi/core";
import { and, count, eq, gt, inArray, sql, type DbOrTx } from "@omvi/db";
import { customers, inboxConversations, inboxMessages, messageOutbox, packages, subscriptions } from "@omvi/db/schema";
import type { WahaIncomingMessage } from "@omvi/waha";
import { db } from "../db";
import { type AuditActor, writeAudit } from "../lib/audit";
import { wahaConfigured } from "../lib/whatsapp";
import { getSetting, getSettingOrDefault } from "../routes/settings";
import { enqueueTemplateMessage } from "./messages";
import { createTicket, findActiveCustomerTicket, fmtDateTime, recordTicketEvent, ticketMessageMode, type TicketRow } from "./tickets";
import { formatErrorForLog } from "@omvi/core";

export type ConversationRow = typeof inboxConversations.$inferSelect;
export type InboxMessageRow = typeof inboxMessages.$inferSelect;

export function getInboxSettings(): Promise<InboxSettings> {
  return getSettingOrDefault("inbox", DEFAULT_INBOX_SETTINGS);
}

/** Pelaku audit untuk tindakan otomatis dari pesan pelanggan. */
export const WHATSAPP_ACTOR: AuditActor = { userId: null, label: "WhatsApp (pesan pelanggan)" };

/** Mode kirim balasan otomatis: otomatis hanya bila kirim otomatis menyala & WAHA siap, selain itu manual (tidak terkirim sendiri). */
export async function autoReplyMode(templateKey: string): Promise<"auto" | "manual"> {
  const mode = await ticketMessageMode(templateKey);
  if (mode === "manual") return "manual";
  const wa = await getSetting("whatsapp");
  return wa.autoEnabled && wahaConfigured().configured ? "auto" : "manual";
}

// ---------------------------------------------------------------------------
// Pencocokan nomor
// ---------------------------------------------------------------------------

/** Pelanggan dengan nomor ini: saring dulu di SQL dengan 8 digit terakhir, lalu cocokkan penuh lewat normalizeMsisdn. */
export async function matchCustomersByPhone(tx: DbOrTx, msisdn: string): Promise<PhoneMatch> {
  const tail = msisdn.slice(-8);
  const rows = await tx
    .select({ id: customers.id, phone: customers.phone })
    .from(customers)
    .where(sql`regexp_replace(coalesce(${customers.phone}, ''), '[^0-9]', '', 'g') like ${`%${tail}`}`);
  return classifyPhoneMatch(msisdn, rows);
}

// ---------------------------------------------------------------------------
// Pesan masuk
// ---------------------------------------------------------------------------

export type IngestResult =
  | { status: "ignored"; reason: "from_me" | "group" | "status" | "channel" | "unsupported" | "no_phone" }
  | { status: "duplicate" }
  | { status: "stored"; conversationId: string; messageId: string; match: PhoneMatch["state"]; action: AutoReplyAction | "error" };

/** Saring pesan yang tidak boleh masuk kotak masuk: pesan sendiri, grup, status, channel, nomor tak terbaca. */
export function ignoreReason(m: WahaIncomingMessage): Extract<IngestResult, { status: "ignored" }>["reason"] | null {
  if (m.fromMe) return "from_me";
  if (m.kind === "group") return "group";
  if (m.kind === "status") return "status";
  if (m.kind === "channel") return "channel";
  if (m.kind === "unsupported") return "unsupported";
  if (!normalizeMsisdn(m.senderPhone)) return "no_phone";
  return null;
}

export async function ingestIncomingMessage(m: WahaIncomingMessage, now: Date = new Date()): Promise<IngestResult> {
  const reason = ignoreReason(m);
  if (reason) return { status: "ignored", reason };
  const msisdn = normalizeMsisdn(m.senderPhone)!;
  const settings = await getInboxSettings();

  return db.transaction(async (tx) => {
    const match = await matchCustomersByPhone(tx, msisdn);
    await tx.insert(inboxConversations).values({ msisdn, lastMessageAt: now }).onConflictDoNothing({ target: inboxConversations.msisdn });
    // Kunci percakapan: pesan pengirim yang sama diproses satu per satu.
    const [conv] = await tx.select().from(inboxConversations).where(eq(inboxConversations.msisdn, msisdn)).for("update");
    if (!conv) throw new Error("Percakapan gagal dibuat");

    const [msg] = await tx
      .insert(inboxMessages)
      .values({
        conversationId: conv.id,
        wahaId: m.id,
        body: m.body,
        hasMedia: m.hasMedia,
        mediaMeta: m.media,
        sentAt: m.sentAt,
        receivedAt: now,
      })
      .onConflictDoNothing({ target: inboxMessages.wahaId })
      .returning();
    if (!msg) return { status: "duplicate" } satisfies IngestResult;

    // Tautan manual oleh staf dipertahankan; selain itu ikuti hasil pencocokan nomor terbaru.
    const keepManual = conv.matchState === "manual" && conv.customerId !== null;
    const state = keepManual ? ("manual" as const) : match.state;
    const customerId = keepManual ? conv.customerId : match.customerId;
    await tx
      .update(inboxConversations)
      .set({
        lastMessageAt: now,
        status: "open",
        matchState: state,
        customerId,
        ...(m.pushName ? { displayName: m.pushName } : {}),
      })
      .where(eq(inboxConversations.id, conv.id));

    // Pelanggan yang ditautkan manual dianggap cocok tunggal (staf yang memastikan); selain itu hanya hasil "single".
    const effective: PhoneMatch["state"] = keepManual ? "single" : match.state;
    let action: AutoReplyAction | "error" = "none";
    let ticketId: string | null = null;
    if (settings.autoReply) {
      try {
        const out = await tx.transaction((sp) => runAutoReply(sp, { conv, msgId: msg.id, body: m.body, customerId, match: effective, settings, now }));
        action = out.action;
        ticketId = out.ticketId;
      } catch (e) {
        console.error(formatErrorForLog("Balasan otomatis kotak masuk gagal", e));
        action = "error";
      }
    }
    if (action !== "none" || ticketId) {
      await tx.update(inboxMessages).set({ autoAction: action, ticketId }).where(eq(inboxMessages.id, msg.id));
    }
    return { status: "stored", conversationId: conv.id, messageId: msg.id, match: state === "manual" ? "single" : state, action } satisfies IngestResult;
  });
}

// ---------------------------------------------------------------------------
// Balasan otomatis
// ---------------------------------------------------------------------------

interface AutoReplyInput {
  conv: ConversationRow;
  msgId: string;
  body: string;
  customerId: string | null;
  match: PhoneMatch["state"];
  settings: InboxSettings;
  now: Date;
}

async function runAutoReply(tx: DbOrTx, i: AutoReplyInput): Promise<{ action: AutoReplyAction; ticketId: string | null }> {
  const intent = i.body.trim() ? detectInboxIntent(i.body, i.settings.keywords) : null;
  const since = new Date(i.now.getTime() - INBOX_RATE_WINDOW_MS);
  const [{ n: recent } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(inboxMessages)
    .where(
      and(
        eq(inboxMessages.conversationId, i.conv.id),
        gt(inboxMessages.receivedAt, since),
        inArray(inboxMessages.autoAction, ["bill", "ticket", "menu", "outside_hours", "unknown_sender"]),
      ),
    );
  const [human] = await tx
    .select({ id: messageOutbox.id })
    .from(messageOutbox)
    .where(and(eq(messageOutbox.refType, "inbox"), eq(messageOutbox.refId, i.conv.id), gt(messageOutbox.createdAt, new Date(i.now.getTime() - INBOX_HUMAN_ACTIVE_MS))))
    .limit(1);

  const action = decideAutoReply({
    settings: i.settings,
    intent,
    match: i.match,
    now: i.now,
    autoRepliesLastHour: recent,
    humanActive: !!human,
  });
  if (action === "none" || action === "rate_limited") return { action, ticketId: null };

  const wordVars = {
    kata_tagihan: (i.settings.keywords.bill[0] ?? "TAGIHAN").toUpperCase(),
    kata_gangguan: (i.settings.keywords.ticket[0] ?? "GANGGUAN").toUpperCase(),
    kata_menu: (i.settings.keywords.menu[0] ?? "MENU").toUpperCase(),
    jam_kerja: describeOfficeHours(i.settings.officeHours),
  };
  const reply = async (templateKey: string, variables: Record<string, string>, to?: Parameters<typeof enqueueTemplateMessage>[0]["to"], suffix = "auto", via: DbOrTx = tx) => {
    await enqueueTemplateMessage(
      {
        templateKey,
        mode: await autoReplyMode(templateKey),
        to: to ?? { type: "phone", phone: i.conv.msisdn },
        variables: { ...wordVars, ...variables },
        ref: { type: "inbox_auto", id: i.conv.id },
        dedupeKey: `inbox:${i.msgId}:${suffix}`,
      },
      { tx: via },
    );
  };

  switch (action) {
    case "menu":
      await reply("INBOX_MENU", {});
      return { action, ticketId: null };
    case "outside_hours":
      await reply("INBOX_DILUAR_JAM", {});
      return { action, ticketId: null };
    case "unknown_sender":
      await reply("INBOX_TIDAK_DIKENAL", {});
      return { action, ticketId: null };
    case "bill": {
      const lines = await billLines(tx, i.customerId!, i.now);
      // Pelanggan tanpa layanan berjalan: jawaban generik, tanpa data.
      if (!lines) {
        await reply("INBOX_TIDAK_DIKENAL", {});
        return { action: "unknown_sender", ticketId: null };
      }
      // Info rekening dari Pengaturan > Perusahaan; bila kosong, arahkan ke admin (variabel kosong membuat pesan ditolak).
      const company = await getSetting("company");
      await reply(
        "INBOX_TAGIHAN",
        { nama: maskCustomerName(lines.customerName), rincian_tagihan: lines.text, info_rekening: company.bankInfo.trim() || "Silakan hubungi admin untuk info pembayaran." },
        { type: "phone", phone: i.conv.msisdn },
      );
      return { action, ticketId: null };
    }
    case "ticket": {
      const t = await reportOutage(tx, i);
      if (!t) {
        await reply("INBOX_TIDAK_DIKENAL", {});
        return { action: "unknown_sender", ticketId: null };
      }
      // Balasan di savepoint sendiri: template nonaktif / variabel kosong tidak boleh membatalkan tiket yang sudah dibuat.
      try {
        await tx.transaction((sp) =>
          reply(
            "TIKET_DIBUAT",
            { kode_tiket: t.ticket.code, kategori_tiket: TICKET_CATEGORY_LABELS[t.ticket.category], target_selesai: fmtDateTime(t.ticket.slaDueAt), nama: "Kak" },
            { type: "phone", phone: i.conv.msisdn },
            "tiket",
            sp,
          ),
        );
      } catch (e) {
        console.error(formatErrorForLog("Balasan TIKET_DIBUAT kotak masuk gagal; tiket tetap tersimpan", e));
      }
      return { action, ticketId: t.ticket.id };
    }
  }
}

/** Rincian tagihan semua layanan berjalan milik pelanggan (null bila tidak ada). */
async function billLines(tx: DbOrTx, customerId: string, now: Date): Promise<{ text: string; customerName: string } | null> {
  const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, customerId));
  if (!customer) return null;
  const subs = await tx
    .select({
      status: subscriptions.status,
      isFasum: subscriptions.isFasum,
      nextDueDate: subscriptions.nextDueDate,
      packageName: packages.name,
      packagePrice: packages.price,
    })
    .from(subscriptions)
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(and(eq(subscriptions.customerId, customerId), sql`${subscriptions.status} <> 'terminated'`))
    .orderBy(subscriptions.createdAt);
  if (!subs.length) return null;
  const today = todayLocal(now);
  return { customerName: customer.name, text: subs.map((s) => describeBillLine(publicBill({ ...s, today }))).join("\n") };
}

/**
 * "GANGGUAN" dari pelanggan yang dikenal: buat tiket internet_mati (saluran WhatsApp). Bila layanannya
 * sudah punya tiket yang masih berjalan, cukup tambah komentar ke tiket itu (tidak membuat tiket ganda).
 * Pelanggan dengan beberapa layanan: tiket tanpa layanan tertentu, dicek per pelanggan.
 */
export async function reportOutage(
  tx: DbOrTx,
  i: { conv: Pick<ConversationRow, "id" | "msisdn">; msgId: string; body: string; customerId: string | null },
): Promise<{ ticket: TicketRow; created: boolean } | null> {
  if (!i.customerId) return null;
  const live = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.customerId, i.customerId), sql`${subscriptions.status} <> 'terminated'`));
  if (!live.length) return null;
  const subscriptionId = live.length === 1 ? live[0]!.id : null;

  // Satu tiket aktif per layanan (aturan bersama dengan portal pelanggan)
  const active = await findActiveCustomerTicket(tx, i.customerId, subscriptionId);
  const text = i.body.trim().slice(0, 500);
  if (active) {
    const ticket = active;
    await recordTicketEvent(tx, WHATSAPP_ACTOR, {
      ticketId: ticket.id,
      kind: "comment",
      body: `Pelanggan menghubungi lagi lewat WhatsApp: "${text}"`,
      meta: { source: "whatsapp", messageId: i.msgId },
    });
    await writeAudit(tx, WHATSAPP_ACTOR, { action: "ticket.comment", entityType: "ticket", entityId: ticket.id, after: { visibility: "internal", source: "whatsapp" } });
    return { ticket, created: false };
  }
  const ticket = await createTicket(tx, WHATSAPP_ACTOR, {
    customerId: i.customerId,
    subscriptionId,
    channel: "whatsapp",
    category: "internet_mati",
    priority: "normal",
    subject: "Laporan gangguan via WhatsApp",
    description: text || null,
  });
  return { ticket, created: true };
}
