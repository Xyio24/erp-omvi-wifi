import type { OutboxStatus } from "@omvi/core";
import { boolean, index, integer, pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";

/** Menu "Template Pesan": isi bisa diubah admin tanpa menyentuh kode. */
export const messageTemplates = pgTable("message_templates", {
  id: id(),
  key: text().notNull().unique(),
  name: text().notNull(),
  description: text(),
  audience: text().$type<"customer" | "technician_group" | "noc_group">().notNull(),
  sendMode: text().$type<"auto" | "manual" | "both">().notNull().default("both"),
  body: text().notNull(),
  active: boolean().notNull().default(true),
  updatedBy: text().references(() => user.id, { onDelete: "set null" }),
  ...timestamps,
});

/** Tujuan grup WhatsApp (grup teknisi, grup NOC). chatId format WAHA: "1203...@g.us". */
export const waTargets = pgTable("wa_targets", {
  id: id(),
  key: text().notNull().unique(),
  name: text().notNull(),
  chatId: text(),
  active: boolean().notNull().default(true),
  ...timestamps,
});

/**
 * Antrean & log semua pesan (otomatis via WAHA maupun manual). Pesan otomatis diproses
 * apps/worker: queued -> sending -> sent | failed (dicoba ulang dengan backoff). "held" = ditahan
 * sementara (alasan di holdReason), manual_pending/manual_done = dikirim manusia lewat wa.me.
 */
export const messageOutbox = pgTable(
  "message_outbox",
  {
    id: id(),
    templateKey: text(),
    channel: text().$type<"waha" | "manual">().notNull(),
    toChatId: text().notNull(),
    toLabel: text(),
    body: text().notNull(),
    status: text().$type<OutboxStatus>().notNull(),
    /** Alasan status "held", mis. kirim otomatis dimatikan atau batas harian tercapai. */
    holdReason: text(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    /** Kunci pesan WhatsApp (wahaMessageKey) untuk mencocokkan webhook message.ack. */
    providerMessageId: text(),
    /** Ack terakhir dari WAHA: -1 gagal, 0 pending, 1 server, 2 diterima, 3 dibaca, 4 diputar. */
    ack: smallint(),
    ackAt: timestamp({ withTimezone: true }),
    refType: text(),
    refId: uuid(),
    /** Kunci idempoten dari modul pemanggil: pesan dengan kunci sama tidak diantrekan dua kali. */
    dedupeKey: text().unique(),
    scheduledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Waktu terakhir worker mengambil pesan ini untuk dikirim. */
    attemptedAt: timestamp({ withTimezone: true }),
    sentAt: timestamp({ withTimezone: true }),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.status, t.scheduledAt),
    index().on(t.refType, t.refId),
    index().on(t.providerMessageId),
    index().on(t.createdAt),
    // Kuota harian: hitung pesan terkirim hari ini
    index().on(t.sentAt),
  ],
);
