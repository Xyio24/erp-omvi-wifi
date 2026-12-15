import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { AcsAction, AcsLinkSource, AcsMode, AcsRunStatus, AcsSnapshot } from "@omvi/core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { subscriptions } from "./customers";

/**
 * Perangkat ONT yang dikenal GenieACS (TR-069), disalin berkala dari NBI oleh apps/worker. `snapshot` adalah
 * ringkasan (SSID, klien, WAN, versi) TANPA password. Satu layanan paling banyak punya satu perangkat.
 */
export const acsDevices = pgTable(
  "acs_devices",
  {
    id: id(),
    /** _id perangkat di GenieACS ("<OUI>-<ProductClass>-<Serial>"). */
    acsId: text().notNull().unique(),
    manufacturer: text(),
    productClass: text(),
    serialNumber: text(),
    softwareVersion: text(),
    hardwareVersion: text(),
    lastInformAt: timestamp({ withTimezone: true }),
    snapshot: jsonb().$type<AcsSnapshot>(),
    subscriptionId: uuid().references(() => subscriptions.id, { onDelete: "set null" }),
    linkSource: text().$type<AcsLinkSource>(),
    /** Alasan penautan otomatis ditahan (mis. SN dan PPPoE menunjuk layanan berbeda). */
    linkConflict: text(),
    linkedAt: timestamp({ withTimezone: true }),
    /** Terakhir disalin dari NBI. */
    refreshedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("acs_devices_subscription_unique").on(t.subscriptionId).where(sql`${t.subscriptionId} is not null`),
    index().on(t.serialNumber),
    index().on(t.lastInformAt),
  ],
);

/**
 * Riwayat aksi ACS (sinkron, segarkan, reboot, ganti WiFi, tes koneksi). API membuat baris "queued" lalu memasukkan
 * job {runId} ke antrean "acs-actions"; apps/worker mengisi hasilnya. Password WiFi baru hanya ada terenkripsi di
 * `secretPayloadEnc` selama job belum selesai, dikosongkan sesudahnya.
 */
export const acsActionRuns = pgTable(
  "acs_action_runs",
  {
    id: id(),
    action: text().$type<AcsAction>().notNull(),
    deviceId: uuid().references(() => acsDevices.id, { onDelete: "set null" }),
    subscriptionId: uuid().references(() => subscriptions.id, { onDelete: "set null" }),
    /** Mode efektif saat dijalankan; null selama belum diproses. */
    mode: text().$type<AcsMode>(),
    status: text().$type<AcsRunStatus>().notNull().default("queued"),
    /** Parameter TANPA rahasia (band, SSID baru, passwordChanged). */
    params: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    secretPayloadEnc: text(),
    result: jsonb().$type<Record<string, unknown>>(),
    error: text(),
    attempts: integer().notNull().default(0),
    actorUserId: text().references(() => user.id, { onDelete: "set null" }),
    actorLabel: text().notNull().default("Sistem"),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.deviceId, t.createdAt), index().on(t.subscriptionId, t.createdAt), index().on(t.status)],
);
