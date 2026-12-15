import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id } from "./_common";
import { user } from "./auth";
import { customers } from "./customers";

/**
 * OTP login portal pelanggan. Kode 6 digit TIDAK disimpan: hanya HMAC-nya (kunci server). Berlaku 5 menit,
 * maksimal 5 percobaan; OTP baru membatalkan yang lama. Baris lama dibersihkan oleh API secara berkala.
 */
export const portalOtps = pgTable(
  "portal_otps",
  {
    id: id(),
    customerId: uuid()
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    codeHash: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    attempts: integer().notNull().default(0),
    consumedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.customerId, t.createdAt)],
);

/**
 * Tautan login sekali pakai yang dibuat staf dari profil pelanggan (berlaku 24 jam). Tokennya acak 256 bit;
 * hanya hash SHA-256 yang disimpan. Tautan dikirim manual oleh staf lewat wa.me.
 */
export const portalLoginLinks = pgTable(
  "portal_login_links",
  {
    id: id(),
    customerId: uuid()
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    tokenHash: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.customerId, t.createdAt)],
);

/**
 * Sesi portal pelanggan (terpisah dari sesi staf better-auth). Token acak hanya disimpan sebagai hash.
 * Berlaku 30 hari dan diperpanjang (sliding) saat dipakai.
 */
export const portalSessions = pgTable(
  "portal_sessions",
  {
    id: id(),
    customerId: uuid()
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    tokenHash: text().notNull().unique(),
    method: text().$type<"otp" | "link">().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    revokedAt: timestamp({ withTimezone: true }),
    userAgent: text(),
  },
  (t) => [index().on(t.customerId, t.expiresAt)],
);
