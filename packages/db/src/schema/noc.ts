import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { tickets } from "./helpdesk";
import { workOrders } from "./workorders";

/** Router MikroTik (PPPoE server) yang dipantau & dikendalikan lewat RouterOS API. */
export const networkDevices = pgTable("network_devices", {
  id: id(),
  kind: text().$type<"mikrotik">().notNull().default("mikrotik"),
  role: text().$type<"pppoe_server" | "core" | "other">().notNull().default("pppoe_server"),
  name: text().notNull().unique(),
  host: text().notNull(),
  apiPort: integer().notNull().default(8729),
  apiTls: boolean().notNull().default(true),
  /**
   * Pin sidik jari SHA-256 sertifikat TLS router (64 digit hex huruf besar, tanpa ":") untuk
   * sertifikat self-signed. null = verifikasi CA biasa. Bukan rahasia (sidik jari sertifikat publik).
   */
  tlsFingerprint: text(),
  username: text(),
  passwordEnc: text(),
  snmpCommunityEnc: text(),
  active: boolean().notNull().default(true),
  /**
   * Izin mode LIVE untuk router ini (bawaan mati). Perintah tulis baru benar-benar dikirim bila
   * pengaturan global mikrotik.dryRun juga dimatikan; dry-run global selalu menang (kill switch).
   * Hanya owner/super_admin yang boleh mengubahnya.
   */
  liveMode: boolean().notNull().default(false),
  notes: text(),
  ...timestamps,
});

export type AlarmScopeTypeColumn = "subscription" | "odp" | "rk" | "pon" | "olt" | "router" | "system";
export type AlarmTypeColumn = "los" | "dying_gasp" | "offline" | "low_rx" | "high_rx" | "degraded" | "unreachable" | "stale_data";

/**
 * Alarm NOC. Satu alarm TERBUKA per (scopeType, scopeId, type) (indeks unik parsial); setelah padam, kemunculan
 * berikutnya membuat baris BARU (riwayat tiap kejadian terpisah). parentAlarmId = alarm induk yang menjelaskan
 * alarm ini (mis. alarm ONU di bawah alarm ODP): anak disembunyikan dari daftar utama. Ditulis mesin alarm
 * apps/worker (alarm-engine.ts); aturan di packages/core/src/alarms.ts.
 */
export const alarms = pgTable(
  "alarms",
  {
    id: id(),
    scopeType: text().$type<AlarmScopeTypeColumn>().notNull(),
    scopeId: uuid().notNull(),
    type: text().$type<AlarmTypeColumn>().notNull(),
    severity: text().$type<"info" | "minor" | "major" | "critical">().notNull(),
    title: text().notNull(),
    detail: text(),
    affectedCount: integer().notNull().default(1),
    parentAlarmId: uuid(),
    ticketWorkOrderId: uuid().references(() => workOrders.id, { onDelete: "set null" }),
    /** Tiket otomatis (atau tiket induk) untuk gangguan ini. */
    ticketId: uuid().references(() => tickets.id, { onDelete: "set null" }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    clearedAt: timestamp({ withTimezone: true }),
    ackAt: timestamp({ withTimezone: true }),
    ackBy: text().references(() => user.id, { onDelete: "set null" }),
    ackNote: text(),
    /** Kapan alarm ini diumumkan ke grup WhatsApp NOC (null = belum / tidak pernah). */
    notifiedAt: timestamp({ withTimezone: true }),
    /** Kapan pemulihannya diumumkan. */
    recoveryNotifiedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index().on(t.scopeType, t.scopeId),
    index().on(t.clearedAt, t.severity),
    index().on(t.parentAlarmId),
    index().on(t.ticketId),
    uniqueIndex("alarms_open_scope_type").on(t.scopeType, t.scopeId, t.type).where(sql`${t.clearedAt} is null`),
  ],
);

/**
 * Hitungan debounce mesin alarm per kondisi (sumber kebenaran di database supaya worker yang restart tidak
 * mengulang hitungan dari nol). Valkey tidak dipakai untuk ini.
 */
export const alarmConditions = pgTable(
  "alarm_conditions",
  {
    scopeType: text().$type<AlarmScopeTypeColumn>().notNull(),
    scopeId: uuid().notNull(),
    type: text().$type<AlarmTypeColumn>().notNull(),
    badCycles: integer().notNull().default(0),
    goodCycles: integer().notNull().default(0),
    /** Waktu sampel terakhir yang sudah dihitung. */
    lastSampleAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.scopeType, t.scopeId, t.type] })],
);

/** Jendela pemeliharaan terencana per lingkup: menahan tiket otomatis & notifikasi alarm di lingkup itu dan di bawahnya. */
export const alarmMaintenance = pgTable(
  "alarm_maintenance",
  {
    id: id(),
    scopeType: text().$type<AlarmScopeTypeColumn>().notNull(),
    scopeId: uuid().notNull(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    reason: text().notNull(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    cancelledAt: timestamp({ withTimezone: true }),
    cancelledBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index().on(t.scopeType, t.scopeId), index().on(t.endsAt)],
);

// ---------------------------------------------------------------------------
// Time-series (dijadikan hypertable TimescaleDB lewat migrasi custom). Tanpa primary key.
// ---------------------------------------------------------------------------

export const onuOptical = pgTable(
  "onu_optical",
  {
    time: timestamp({ withTimezone: true }).notNull(),
    subscriptionId: uuid().notNull(),
    onuRxDbm: real(),
    onuTxDbm: real(),
    oltRxDbm: real(),
    temperatureC: real(),
    voltageV: real(),
  },
  (t) => [index().on(t.subscriptionId, t.time)],
);

export const onuStateSamples = pgTable(
  "onu_state_samples",
  {
    time: timestamp({ withTimezone: true }).notNull(),
    subscriptionId: uuid().notNull(),
    /** working | los | dying_gasp | offline | logging | auth_failed */
    state: text().notNull(),
  },
  (t) => [index().on(t.subscriptionId, t.time)],
);

export const trafficSamples = pgTable(
  "traffic_samples",
  {
    time: timestamp({ withTimezone: true }).notNull(),
    subscriptionId: uuid().notNull(),
    rxBps: bigint({ mode: "number" }),
    txBps: bigint({ mode: "number" }),
    online: boolean().notNull(),
    ipAddress: text(),
  },
  (t) => [index().on(t.subscriptionId, t.time)],
);
