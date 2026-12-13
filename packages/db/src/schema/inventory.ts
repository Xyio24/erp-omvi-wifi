import { boolean, doublePrecision, index, integer, pgTable, text, timestamp, uuid, unique } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { customers } from "./customers";
import { staff } from "./system";

/** Master barang (sheet Stock Barang). ONT diserialisasi di onu_devices. */
export const items = pgTable(
  "items",
  {
    id: id(),
    sku: text().unique(),
    name: text().notNull(),
    category: text().notNull(),
    brand: text(),
    unit: text().notNull(),
    minStock: doublePrecision().notNull().default(0),
    isSerialized: boolean().notNull().default(false),
    active: boolean().notNull().default(true),
    notes: text(),
    ...timestamps,
  },
  (t) => [unique().on(t.name, t.brand)],
);

/** Mutasi stok. Saldo = SUM(qty) dengan tanda sesuai type (lihat view di migrasi custom). */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    type: text().$type<"in" | "out" | "return" | "adjust">().notNull(),
    /** Selalu positif kecuali type "adjust" (boleh negatif). */
    qty: doublePrecision().notNull(),
    refType: text().$type<"work_order" | "purchase" | "manual" | "migration">(),
    refId: uuid(),
    customerId: uuid().references(() => customers.id, { onDelete: "set null" }),
    staffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    movedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    notes: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [index().on(t.itemId, t.movedAt)],
);

export const suppliers = pgTable("suppliers", {
  id: id(),
  name: text().notNull().unique(),
  contact: text(),
  url: text(),
  notes: text(),
  ...timestamps,
});

/** RAB pengadaan -> pembelian -> stok masuk. */
export const purchaseRequests = pgTable("purchase_requests", {
  id: id(),
  code: text().notNull().unique(),
  title: text().notNull(),
  status: text()
    .$type<"draft" | "submitted" | "approved" | "ordered" | "received" | "cancelled">()
    .notNull()
    .default("draft"),
  supplierId: uuid().references(() => suppliers.id, { onDelete: "set null" }),
  requestedBy: text().references(() => user.id, { onDelete: "set null" }),
  notes: text(),
  ...timestamps,
});

export const purchaseRequestLines = pgTable("purchase_request_lines", {
  id: id(),
  purchaseRequestId: uuid()
    .notNull()
    .references(() => purchaseRequests.id, { onDelete: "cascade" }),
  itemId: uuid().references(() => items.id, { onDelete: "set null" }),
  itemName: text().notNull(),
  category: text(),
  qty: doublePrecision().notNull(),
  unit: text(),
  unitPrice: integer().notNull().default(0),
  link: text(),
  notes: text(),
});
