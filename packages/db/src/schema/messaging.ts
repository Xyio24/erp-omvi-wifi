import { boolean, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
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

/** Antrean & log semua pesan (otomatis via WAHA maupun manual). */
export const messageOutbox = pgTable(
  "message_outbox",
  {
    id: id(),
    templateKey: text(),
    channel: text().$type<"waha" | "manual">().notNull(),
    toChatId: text().notNull(),
    toLabel: text(),
    body: text().notNull(),
    status: text()
      .$type<"pending" | "sending" | "sent" | "failed" | "manual_pending" | "manual_done" | "cancelled">()
      .notNull(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    providerMessageId: text(),
    refType: text(),
    refId: uuid(),
    scheduledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp({ withTimezone: true }),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.status, t.scheduledAt), index().on(t.refType, t.refId)],
);
