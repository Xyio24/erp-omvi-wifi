import { date, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { staff } from "./system";

/** Model ONT + counter kode aset (sheet STOCK "Bank": Model, Prefix, Last Number). */
export const ontModels = pgTable("ont_models", {
  id: id(),
  /** "ZTE F609 - V3" */
  name: text().notNull().unique(),
  /** "F609V3" -> kode aset F609V3-001 */
  prefix: text().notNull().unique(),
  brand: text(),
  /** "ZTE Single-Band", "Huawei Dual-Band" */
  category: text(),
  lastNumber: integer().notNull().default(0),
  /** Template config ONU di OLT (null = pakai template default). */
  provisioningTemplate: text(),
  ...timestamps,
});

export const onuStatus = pgEnum("onu_status", ["stock", "installed", "faulty", "returned", "lost"]);

export const onuDevices = pgTable("onu_devices", {
  id: id(),
  assetCode: text().notNull().unique(),
  modelId: uuid()
    .notNull()
    .references(() => ontModels.id, { onDelete: "restrict" }),
  gponSn: text().notNull().unique(),
  superadminUserEnc: text(),
  superadminPassEnc: text(),
  status: onuStatus().notNull().default("stock"),
  receivedAt: date({ mode: "string" }),
  issuedAt: date({ mode: "string" }),
  /** QC terakhir: pegawai, waktu, label hasil (mis. "OK") & catatan. */
  qcStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
  qcAt: timestamp({ withTimezone: true }),
  qcLabel: text(),
  qcNote: text(),
  notes: text(),
  ...timestamps,
});
