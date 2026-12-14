import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, lineString, point, polygon, timestamps } from "./_common";
import { staff } from "./system";

/**
 * Topologi FTTH terstruktur:
 *   OLT -> PON port (1 port = 1 area) -> splitter 1:2 -> RK (1..2, splitter 1:8) -> ODP (1:8) -> pelanggan
 */

export type NodeStatus = "planned" | "active" | "inactive";

export const olts = pgTable("olts", {
  id: id(),
  name: text().notNull().unique(),
  vendor: text().notNull().default("ZTE"),
  model: text().notNull().default("C320"),
  mgmtHost: text(),
  snmpVersion: text().$type<"2c" | "3">().default("2c"),
  snmpCommunityEnc: text(),
  cliProtocol: text().$type<"telnet" | "ssh">().default("telnet"),
  cliPort: integer(),
  cliUsername: text(),
  cliPasswordEnc: text(),
  /**
   * Izin mode LIVE untuk OLT ini (bawaan mati). Perintah tulis baru benar-benar dikirim bila pengaturan global
   * zte.dryRun juga dimatikan; dry-run global selalu menang (kill switch). Hanya owner/super_admin yang boleh mengubahnya.
   */
  liveMode: boolean().notNull().default(false),
  location: point(),
  notes: text(),
  ...timestamps,
});

export const ponPorts = pgTable(
  "pon_ports",
  {
    id: id(),
    oltId: uuid()
      .notNull()
      .references(() => olts.id, { onDelete: "restrict" }),
    shelf: smallint().notNull(),
    slot: smallint().notNull(),
    port: smallint().notNull(),
    /** "1.1.1" -> interface gpon-olt_1/1/1 */
    code: text().notNull(),
    description: text(),
    ...timestamps,
  },
  (t) => [unique().on(t.oltId, t.shelf, t.slot, t.port), unique().on(t.oltId, t.code)],
);

export const areas = pgTable("areas", {
  id: id(),
  name: text().notNull().unique(),
  /** Singkatan, mis. "DENG". */
  shortCode: text().notNull().unique(),
  /** 1 PON port = 1 area. */
  ponPortId: uuid()
    .unique()
    .references(() => ponPorts.id, { onDelete: "restrict" }),
  coverage: polygon(),
  openedAt: date({ mode: "string" }),
  notes: text(),
  ...timestamps,
});

export const rks = pgTable(
  "rks",
  {
    id: id(),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "restrict" }),
    /** Output splitter 1:2 area (1 atau 2). */
    rkNo: smallint().notNull(),
    /** "DENG 1.1.1.1" */
    code: text().notNull().unique(),
    status: text().$type<NodeStatus>().notNull().default("active"),
    location: point(),
    locationRaw: text(),
    placement: text(),
    distanceM: doublePrecision(),
    cableType: text(),
    cableUsedM: doublePrecision(),
    inputPowerDbm: real(),
    builtAt: date({ mode: "string" }),
    picStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    unique().on(t.areaId, t.rkNo),
    check("rks_rk_no_range", sql`${t.rkNo} between 1 and 2`),
    index().using("gist", t.location),
  ],
);

export const rkPorts = pgTable(
  "rk_ports",
  {
    id: id(),
    rkId: uuid()
      .notNull()
      .references(() => rks.id, { onDelete: "cascade" }),
    portNo: smallint().notNull(),
    outputPowerDbm: real(),
  },
  (t) => [unique().on(t.rkId, t.portNo), check("rk_ports_port_range", sql`${t.portNo} between 1 and 8`)],
);

export const odps = pgTable(
  "odps",
  {
    id: id(),
    /** Port RK yang mencatu ODP ini (null untuk ODP terusan). */
    rkPortId: uuid().references(() => rkPorts.id, { onDelete: "restrict" }),
    /** ODP induk untuk ODP terusan (cascade). */
    parentOdpId: uuid(),
    /** "DENG 1.1.1.1.3" */
    code: text().notNull().unique(),
    status: text().$type<NodeStatus>().notNull().default("active"),
    location: point(),
    locationRaw: text(),
    placement: text(),
    distanceM: doublePrecision(),
    cableType: text(),
    cableUsedM: doublePrecision(),
    cableNote: text(),
    inputPowerDbm: real(),
    builtAt: date({ mode: "string" }),
    picStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("odps_rk_port_unique").on(t.rkPortId).where(sql`${t.rkPortId} is not null`),
    index().using("gist", t.location),
  ],
);

export const odpPorts = pgTable(
  "odp_ports",
  {
    id: id(),
    odpId: uuid()
      .notNull()
      .references(() => odps.id, { onDelete: "cascade" }),
    portNo: smallint().notNull(),
    outputPowerDbm: real(),
  },
  (t) => [unique().on(t.odpId, t.portNo), check("odp_ports_port_range", sql`${t.portNo} between 1 and 8`)],
);

/** Jalur kabel untuk digambar di peta (opsional). */
export const cableSegments = pgTable("cable_segments", {
  id: id(),
  name: text(),
  cableType: text(),
  coreCount: smallint(),
  lengthM: doublePrecision(),
  path: lineString().notNull(),
  fromType: text(),
  fromId: uuid(),
  toType: text(),
  toId: uuid(),
  notes: text(),
  ...timestamps,
});

/** Pengukuran redaman (baseline instalasi, cek teknisi, migrasi). Time-series SNMP ada di noc.ts. */
export const powerReadings = pgTable(
  "power_readings",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    nodeType: text().$type<"rk" | "odp" | "subscription">().notNull(),
    nodeId: uuid().notNull(),
    /** 0 = input, 1..8 = port output. Untuk pelanggan: null. */
    portNo: smallint(),
    kind: text().$type<"input" | "output" | "onu_rx" | "onu_tx" | "olt_rx">().notNull(),
    valueDbm: real().notNull(),
    source: text().$type<"install" | "technician" | "snmp" | "migration">().notNull(),
    workOrderId: uuid(),
    measuredAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.nodeType, t.nodeId, t.measuredAt)],
);
