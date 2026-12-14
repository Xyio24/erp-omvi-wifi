import { sql } from "drizzle-orm";
import { boolean, check, doublePrecision, index, integer, pgTable, text, timestamp, uuid, unique } from "drizzle-orm/pg-core";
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
    /** Teknisi/pegawai yang membawa (keluar) atau mengembalikan barang. */
    staffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    /** Asal barang masuk (pembelian langsung / penerimaan RAB). */
    supplierId: uuid().references(() => suppliers.id, { onDelete: "set null" }),
    movedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Untuk penyesuaian: alasan (wajib). */
    notes: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    index().on(t.itemId, t.movedAt),
    index().on(t.staffId),
    index().on(t.refType, t.refId),
    check("stock_movements_type_valid", sql`${t.type} in ('in', 'out', 'return', 'adjust')`),
    check("stock_movements_qty_sign", sql`(${t.type} = 'adjust' and ${t.qty} <> 0) or (${t.type} <> 'adjust' and ${t.qty} > 0)`),
  ],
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
  approvedBy: text().references(() => user.id, { onDelete: "set null" }),
  approvedAt: timestamp({ withTimezone: true }),
  receivedAt: timestamp({ withTimezone: true }),
  cancelReason: text(),
  notes: text(),
  ...timestamps,
});

export const purchaseRequestLines = pgTable(
  "purchase_request_lines",
  {
    id: id(),
    purchaseRequestId: uuid()
      .notNull()
      .references(() => purchaseRequests.id, { onDelete: "cascade" }),
    /** Urutan baris di RAB (mulai 1). */
    lineNo: integer().notNull().default(0),
    /** null = barang bebas (tidak masuk stok saat diterima). */
    itemId: uuid().references(() => items.id, { onDelete: "set null" }),
    itemName: text().notNull(),
    category: text(),
    qty: doublePrecision().notNull(),
    unit: text(),
    unitPrice: integer().notNull().default(0),
    /** Jumlah yang sudah diterima (penerimaan boleh bertahap). */
    receivedQty: doublePrecision().notNull().default(0),
    link: text(),
    notes: text(),
  },
  (t) => [
    index().on(t.purchaseRequestId, t.lineNo),
    check("purchase_request_lines_qty_positive", sql`${t.qty} > 0`),
    check("purchase_request_lines_received_range", sql`${t.receivedQty} >= 0 and ${t.receivedQty} <= ${t.qty}`),
  ],
);
