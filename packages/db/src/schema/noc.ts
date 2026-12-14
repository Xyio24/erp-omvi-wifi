import { bigint, boolean, index, integer, pgTable, real, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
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

export const alarms = pgTable(
  "alarms",
  {
    id: id(),
    scopeType: text().$type<"subscription" | "odp" | "rk" | "pon" | "olt" | "router">().notNull(),
    scopeId: uuid().notNull(),
    type: text()
      .$type<"los" | "dying_gasp" | "offline" | "low_rx" | "high_rx" | "degraded" | "unreachable">()
      .notNull(),
    severity: text().$type<"info" | "minor" | "major" | "critical">().notNull(),
    title: text().notNull(),
    detail: text(),
    affectedCount: integer().notNull().default(1),
    parentAlarmId: uuid(),
    ticketWorkOrderId: uuid().references(() => workOrders.id, { onDelete: "set null" }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    clearedAt: timestamp({ withTimezone: true }),
    ackAt: timestamp({ withTimezone: true }),
    ackBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index().on(t.scopeType, t.scopeId), index().on(t.clearedAt, t.severity)],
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
