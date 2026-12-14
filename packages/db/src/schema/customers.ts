import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { id, point, timestamps } from "./_common";
import { odpPorts, ponPorts } from "./network";
import { staff } from "./system";
import { onuDevices } from "./devices";

export const packages = pgTable("packages", {
  id: id(),
  /** "15 Mbps" */
  name: text().notNull().unique(),
  speedMbps: integer().notNull(),
  /** Harga per siklus (Rupiah). Satu-satunya sumber harga. */
  price: integer().notNull(),
  /** Nama PPP profile di MikroTik (di sheet lama sama dengan nama paket). */
  mikrotikProfile: text().notNull(),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  ...timestamps,
});

export const customers = pgTable(
  "customers",
  {
    id: id(),
    /** ID pelanggan (skema lama: 111137). Immutable, unik untuk semua pelanggan termasuk yang berhenti. */
    code: text().notNull().unique(),
    idStrategy: text().notNull().default("legacy-odp-port"),
    name: text().notNull(),
    phone: text(),
    address: text(),
    location: point(),
    locationRaw: text(),
    nik: text(),
    closingByStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    /** Label closing dari sheet lama: "Admin", "Sales", "AE 1". */
    closingByLabel: text(),
    cashbackProgram: text(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index().using("gist", t.location), index().on(t.name)],
);

export const subscriptionStatus = pgEnum("subscription_status", [
  "pending_install",
  "active",
  "isolated",
  "suspended",
  "terminated",
]);

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: id(),
    customerId: uuid()
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    packageId: uuid()
      .notNull()
      .references(() => packages.id, { onDelete: "restrict" }),
    status: subscriptionStatus().notNull().default("pending_install"),
    /** Fasum = tidak ditagih (kantor, fasilitas umum). */
    isFasum: boolean().notNull().default(false),
    odpPortId: uuid().references(() => odpPorts.id, { onDelete: "restrict" }),
    ponPortId: uuid().references(() => ponPorts.id, { onDelete: "restrict" }),
    /** Nomor ONU di PON (gpon-onu_1/1/1:N). */
    onuIndex: smallint(),
    onuDeviceId: uuid().references(() => onuDevices.id, { onDelete: "set null" }),
    pppoeUsername: text().notNull(),
    pppoePasswordEnc: text(),
    /** Kapan password PPPoE terakhir dibuat/diganti lewat sistem. null = masih password lama (belum dirotasi). */
    pppoePasswordRotatedAt: timestamp({ withTimezone: true }),
    /** Password baru sudah disimpan di ERP tetapi belum dipasang di router/ONU (dipakai alur MikroTik & provisioning). */
    pppoeSyncPending: boolean().notNull().default(false),
    psbDate: date({ mode: "string" }),
    activatedAt: timestamp({ withTimezone: true }),
    nextDueDate: date({ mode: "string" }),
    isolatedSince: date({ mode: "string" }),
    /** Tunda isolir sampai tanggal ini (termasuk). null = tidak ditunda. */
    isolationDeferredUntil: date({ mode: "string" }),
    isolationDeferReason: text(),
    /** Pegawai yang menunda & kapan (nama user disimpan di audit; kolom ini untuk tampilan cepat). */
    isolationDeferredBy: text().references(() => user.id, { onDelete: "set null" }),
    isolationDeferredAt: timestamp({ withTimezone: true }),
    terminatedAt: timestamp({ withTimezone: true }),
    terminationReason: text(),
    ...timestamps,
  },
  (t) => [
    // 1 port ODP hanya untuk 1 layanan yang belum berhenti
    uniqueIndex("subscriptions_odp_port_live").on(t.odpPortId).where(sql`${t.status} <> 'terminated' and ${t.odpPortId} is not null`),
    uniqueIndex("subscriptions_onu_slot_live")
      .on(t.ponPortId, t.onuIndex)
      .where(sql`${t.status} <> 'terminated' and ${t.onuIndex} is not null`),
    uniqueIndex("subscriptions_pppoe_live").on(t.pppoeUsername).where(sql`${t.status} <> 'terminated'`),
    index().on(t.customerId),
    index().on(t.status, t.nextDueDate),
  ],
);

export type LeadStatus = "new" | "scheduled" | "converted" | "rejected" | "cancelled";

export const leads = pgTable(
  "leads",
  {
    id: id(),
    source: text().$type<"sales_form" | "ae_form" | "web" | "admin" | "migration">().notNull(),
    closingByStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    closingByLabel: text(),
    name: text().notNull(),
    address: text(),
    phone: text(),
    location: point(),
    locationRaw: text(),
    packageId: uuid().references(() => packages.id, { onDelete: "set null" }),
    packageInterest: text(),
    requestedInstallDate: date({ mode: "string" }),
    cashbackInfo: text(),
    status: text().$type<LeadStatus>().notNull().default("new"),
    convertedCustomerId: uuid().references(() => customers.id, { onDelete: "set null" }),
    submittedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    notes: text(),
    ...timestamps,
  },
  (t) => [index().on(t.status)],
);
