import { bigserial, boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";

export const staffRole = pgEnum("staff_role", ["owner", "super_admin", "admin", "kasir", "noc", "teknisi", "sales"]);

/** Pegawai/mitra: teknisi, kasir, sales/AE, admin. Boleh punya akun login (user_id) atau tidak. */
export const staff = pgTable("staff", {
  id: id(),
  name: text().notNull(),
  phone: text(),
  userId: text()
    .unique()
    .references(() => user.id, { onDelete: "set null" }),
  active: boolean().notNull().default(true),
  notes: text(),
  ...timestamps,
});

export const staffRoles = pgTable(
  "staff_roles",
  {
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    role: staffRole().notNull(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.role] })],
);

/** Pengaturan aplikasi (format ID pelanggan, aturan billing, threshold redaman, info perusahaan, ...). */
export const settings = pgTable("settings", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedBy: text().references(() => user.id, { onDelete: "set null" }),
});

/** Penomoran dokumen (WO-PSB-2612-0001, KW-2612-0001, ...). */
export const counters = pgTable("counters", {
  key: text().primaryKey(),
  value: integer().notNull().default(0),
});

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    actorUserId: text().references(() => user.id, { onDelete: "set null" }),
    actorLabel: text(),
    action: text().notNull(),
    entityType: text().notNull(),
    entityId: text(),
    before: jsonb(),
    after: jsonb(),
    ip: text(),
    userAgent: text(),
  },
  (t) => [index().on(t.entityType, t.entityId), index().on(t.at)],
);

/** File (foto lapangan, KTP, bukti transfer). externalUrl dipakai untuk link Google Drive hasil migrasi. */
export const attachments = pgTable(
  "attachments",
  {
    id: id(),
    ownerType: text().notNull(),
    ownerId: uuid().notNull(),
    kind: text().notNull(),
    storageKey: text(),
    externalUrl: text(),
    mimeType: text(),
    sizeBytes: integer(),
    uploadedBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.ownerType, t.ownerId)],
);

/**
 * Kunci idempoten (header Idempotency-Key) untuk permintaan yang diulang klien yang kehilangan sinyal
 * (PWA teknisi: mulai/simpan/kirim WO dan unggah foto). Kunci sama = hasil pertama dikembalikan, tidak ada duplikat.
 * responseStatus kosong = permintaan pertama masih berjalan.
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text().notNull(),
    /** "METHOD /path": kunci yang sama dipakai untuk permintaan lain ditolak. */
    scope: text().notNull(),
    responseStatus: integer(),
    responseBody: jsonb(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.userId, t.key), index().on(t.createdAt)],
);
