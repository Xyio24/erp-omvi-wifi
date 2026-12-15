import { bigserial, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { customers, subscriptions } from "./customers";
import { staff } from "./system";
import { workOrders } from "./workorders";

export const ticketChannel = pgEnum("ticket_channel", ["whatsapp", "telepon", "datang", "sistem", "alarm", "portal"]);

export const ticketCategory = pgEnum("ticket_category", [
  "internet_mati",
  "lambat",
  "putus_putus",
  "ganti_password_wifi",
  "pindah_lokasi",
  "tagihan",
  "lainnya",
]);

export const ticketPriority = pgEnum("ticket_priority", ["low", "normal", "high", "urgent"]);

export const ticketStatus = pgEnum("ticket_status", ["open", "in_progress", "waiting_customer", "resolved", "closed", "cancelled"]);

export const ticketEventKind = pgEnum("ticket_event_kind", ["created", "comment", "status", "assignment", "work_order", "update"]);

/**
 * Tiket helpdesk (keluhan pelanggan). Tidak pernah dihapus. Kode "TKT-<YYMM>-<NNNN>" dari tabel counters.
 * slaDueAt = batas penyelesaian (jam SLA per prioritas, setting "helpdesk"); firstResponseAt = tanggapan staf pertama.
 */
export const tickets = pgTable(
  "tickets",
  {
    id: id(),
    code: text().notNull().unique(),
    customerId: uuid().references(() => customers.id, { onDelete: "set null" }),
    subscriptionId: uuid().references(() => subscriptions.id, { onDelete: "set null" }),
    channel: ticketChannel().notNull().default("telepon"),
    category: ticketCategory().notNull().default("lainnya"),
    priority: ticketPriority().notNull().default("normal"),
    status: ticketStatus().notNull().default("open"),
    subject: text().notNull(),
    description: text(),
    assigneeStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    /** Awal hitungan SLA (waktu dibuat; diulang saat tiket dibuka lagi). */
    slaStartedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    slaDueAt: timestamp({ withTimezone: true }).notNull(),
    firstResponseAt: timestamp({ withTimezone: true }),
    resolvedAt: timestamp({ withTimezone: true }),
    closedAt: timestamp({ withTimezone: true }),
    resolution: text(),
    cancelReason: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    /** WO gangguan yang dibuat dari tiket ini (terakhir). */
    workOrderId: uuid().references(() => workOrders.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index().on(t.status, t.priority),
    index().on(t.customerId),
    index().on(t.assigneeStaffId),
    index().on(t.workOrderId),
    index().on(t.slaDueAt),
  ],
);

/** Timeline tiket: komentar (internal / terlihat pelanggan), perubahan status, penugasan, WO. */
export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    ticketId: uuid()
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    kind: ticketEventKind().notNull(),
    /** Hanya bermakna untuk komentar: "internal" (staf) atau "customer" (boleh disampaikan ke pelanggan). */
    visibility: text().$type<"internal" | "customer">().notNull().default("internal"),
    body: text(),
    fromStatus: ticketStatus(),
    toStatus: ticketStatus(),
    workOrderId: uuid().references(() => workOrders.id, { onDelete: "set null" }),
    meta: jsonb().$type<Record<string, unknown>>(),
    actorUserId: text().references(() => user.id, { onDelete: "set null" }),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.ticketId, t.at)],
);
