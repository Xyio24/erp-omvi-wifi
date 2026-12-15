import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { customers } from "./customers";
import { tickets } from "./helpdesk";
import { staff } from "./system";

/**
 * Kotak masuk WhatsApp: satu percakapan per nomor pengirim (62...). Pesan masuk dari webhook WAHA;
 * balasan keluar tersimpan di message_outbox (ref_type = "inbox"/"inbox_auto", ref_id = id percakapan).
 * Isi pesan adalah data pelanggan: hanya admin, kasir, noc; dihapus job retensi harian.
 */
export const inboxConversations = pgTable(
  "inbox_conversations",
  {
    id: id(),
    /** Nomor pengirim ternormalisasi (62...). */
    msisdn: text().notNull().unique(),
    /** Nama tampilan WhatsApp (pushName); bukan nama pelanggan. */
    displayName: text(),
    /** Pelanggan yang dikaitkan: otomatis bila tepat satu pelanggan memakai nomor ini, atau manual oleh staf. */
    customerId: uuid().references(() => customers.id, { onDelete: "set null" }),
    /** single = satu pelanggan cocok; ambiguous = beberapa; none = tidak ada; manual = ditautkan staf. */
    matchState: text().$type<"single" | "ambiguous" | "none" | "manual">().notNull().default("none"),
    status: text().$type<"open" | "done">().notNull().default("open"),
    assigneeStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    lastMessageAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [index().on(t.status, t.lastMessageAt), index().on(t.customerId), index().on(t.assigneeStaffId)],
);

/** Pesan masuk. Hanya metadata media (tanpa unduhan). wahaId unik = dedupe pengiriman ulang webhook. */
export const inboxMessages = pgTable(
  "inbox_messages",
  {
    id: id(),
    conversationId: uuid()
      .notNull()
      .references(() => inboxConversations.id, { onDelete: "cascade" }),
    /** ID pesan lengkap dari WAHA ("false_62...@c.us_3EB0..."). */
    wahaId: text().notNull(),
    body: text().notNull().default(""),
    hasMedia: boolean().notNull().default(false),
    /** { mimetype, filename, size } saja. */
    mediaMeta: jsonb().$type<{ mimetype: string | null; filename: string | null; size: number | null }>(),
    /** Waktu pesan menurut WhatsApp. */
    sentAt: timestamp({ withTimezone: true }),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** null = belum dibaca staf. */
    readAt: timestamp({ withTimezone: true }),
    readBy: text().references(() => user.id, { onDelete: "set null" }),
    /** Hasil balasan otomatis: none | bill | ticket | menu | outside_hours | unknown_sender | rate_limited | error. */
    autoAction: text(),
    /** Tiket yang dibuat dari pesan ini (otomatis "GANGGUAN" atau tombol "Buat tiket"). */
    ticketId: uuid().references(() => tickets.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("inbox_messages_wahaId_unique").on(t.wahaId),
    index().on(t.conversationId, t.receivedAt),
    index().on(t.receivedAt),
    index("inbox_messages_unread").on(t.conversationId).where(sql`${t.readAt} is null`),
  ],
);

