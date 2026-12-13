import { boolean, date, index, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid, bigserial } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { areas, odps, rks } from "./network";
import { customers, leads, subscriptions } from "./customers";
import { staff } from "./system";

export const woType = pgEnum("wo_type", [
  "open_area",
  "build_rk",
  "build_odp",
  "psb",
  "gangguan",
  "dismantle",
  "relocate",
  "device_swap",
]);

export const woStatus = pgEnum("wo_status", [
  "draft",
  "assigned",
  "in_progress",
  "submitted",
  "validated",
  "closed",
  "cancelled",
]);

/**
 * Work order. Tidak pernah dihapus (beda dengan sheet lama yang deleteRow setelah validasi).
 * payload = data spesifik jenis WO saat dibuat; submission = data dari teknisi (redaman, kabel, SN, ...).
 */
export const workOrders = pgTable(
  "work_orders",
  {
    id: id(),
    code: text().notNull().unique(),
    type: woType().notNull(),
    status: woStatus().notNull().default("draft"),
    priority: text().$type<"low" | "normal" | "high" | "urgent">().notNull().default("normal"),
    title: text().notNull(),
    areaId: uuid().references(() => areas.id, { onDelete: "set null" }),
    rkId: uuid().references(() => rks.id, { onDelete: "set null" }),
    odpId: uuid().references(() => odps.id, { onDelete: "set null" }),
    customerId: uuid().references(() => customers.id, { onDelete: "set null" }),
    subscriptionId: uuid().references(() => subscriptions.id, { onDelete: "set null" }),
    leadId: uuid().references(() => leads.id, { onDelete: "set null" }),
    scheduledDate: date({ mode: "string" }),
    payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    submission: jsonb().$type<Record<string, unknown>>(),
    notes: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    submittedAt: timestamp({ withTimezone: true }),
    validatedBy: text().references(() => user.id, { onDelete: "set null" }),
    validatedAt: timestamp({ withTimezone: true }),
    closedAt: timestamp({ withTimezone: true }),
    cancelReason: text(),
    ...timestamps,
  },
  (t) => [index().on(t.type, t.status), index().on(t.customerId)],
);

export const workOrderAssignees = pgTable(
  "work_order_assignees",
  {
    workOrderId: uuid()
      .notNull()
      .references(() => workOrders.id, { onDelete: "cascade" }),
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: "restrict" }),
    isLead: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.workOrderId, t.staffId] })],
);

export const workOrderEvents = pgTable(
  "work_order_events",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workOrderId: uuid()
      .notNull()
      .references(() => workOrders.id, { onDelete: "cascade" }),
    fromStatus: woStatus(),
    toStatus: woStatus().notNull(),
    note: text(),
    actorUserId: text().references(() => user.id, { onDelete: "set null" }),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.workOrderId, t.at)],
);
