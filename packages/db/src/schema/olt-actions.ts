import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { OltAction, OltMode, OltRunStatus, PppoeRotationStatus } from "@omvi/core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { subscriptions } from "./customers";
import { olts } from "./network";
import { workOrders } from "./workorders";

/**
 * Riwayat aksi OLT (provisioning ONU, aksi jarak jauh, tes koneksi, scan). API membuat baris "queued" lalu
 * memasukkan job {runId} ke antrean "olt-actions"; apps/worker mengisi hasilnya. Perintah dan output yang
 * tersimpan SUDAH disamarkan (password ditutup) dan dipotong; perintah asli (berisi password) hanya ada di
 * kolom terenkripsi `secretPayloadEnc` selama job belum selesai dan dikosongkan setelahnya.
 */
export const oltActionRuns = pgTable(
  "olt_action_runs",
  {
    id: id(),
    action: text().$type<OltAction>().notNull(),
    oltId: uuid()
      .notNull()
      .references(() => olts.id, { onDelete: "restrict" }),
    subscriptionId: uuid().references(() => subscriptions.id, { onDelete: "set null" }),
    workOrderId: uuid().references(() => workOrders.id, { onDelete: "set null" }),
    /** Rotasi password PPPoE yang memicu aksi ini (pppoe_rotations.id), bila ada. */
    rotationId: uuid(),
    /** Mode efektif saat dijalankan; null selama belum diproses. */
    mode: text().$type<OltMode>(),
    status: text().$type<OltRunStatus>().notNull().default("queued"),
    /** Parameter TANPA rahasia (port PON, nomor ONU, SN, nama template, ...). */
    params: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** {commands: string[], secrets: string[]} terenkripsi; dikosongkan setelah job selesai. */
    secretPayloadEnc: text(),
    /** Perintah yang dikirim / akan dikirim, disamarkan. */
    commands: jsonb().$type<string[]>().notNull().default([]),
    /** Output OLT yang disamarkan dan dipotong. */
    output: text(),
    /** Hasil terstruktur (daftar ONU baru, redaman, detail ONU, hasil verifikasi). */
    result: jsonb().$type<Record<string, unknown>>(),
    error: text(),
    attempts: integer().notNull().default(0),
    actorUserId: text().references(() => user.id, { onDelete: "set null" }),
    actorLabel: text().notNull().default("Sistem"),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index().on(t.oltId, t.createdAt),
    index().on(t.subscriptionId, t.createdAt),
    index().on(t.workOrderId),
    index().on(t.status),
  ],
);

/**
 * Rotasi password PPPoE satu layanan. Password baru disimpan terenkripsi di sini (password aktif di
 * subscriptions tetap yang lama) sampai ONU DAN router terverifikasi; baru lalu menjadi password aktif.
 * Urutan wajib: ONU dulu, router kemudian. Hanya satu rotasi terbuka per layanan.
 */
export const pppoeRotations = pgTable(
  "pppoe_rotations",
  {
    id: id(),
    subscriptionId: uuid()
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    status: text().$type<PppoeRotationStatus>().notNull().default("pending"),
    /** Password baru; dikosongkan saat selesai/simulasi/batal. */
    newPasswordEnc: text(),
    /** Rantai disimulasikan (dry-run): perangkat tidak diubah. */
    dryRun: boolean().notNull().default(true),
    error: text(),
    requestedBy: text().references(() => user.id, { onDelete: "set null" }),
    requestedByLabel: text().notNull().default("Sistem"),
    onuDoneAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index().on(t.subscriptionId, t.createdAt),
    uniqueIndex("pppoe_rotations_open_per_subscription")
      .on(t.subscriptionId)
      .where(sql`${t.status} in ('pending', 'onu_done', 'failed', 'onu_unsure')`),
  ],
);
