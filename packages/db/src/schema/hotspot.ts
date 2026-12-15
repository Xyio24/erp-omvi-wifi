import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, bigint } from "drizzle-orm/pg-core";
import type { BatchStatus, HotspotAction, HotspotRunStatus, NetworkMode, VoucherStatus } from "@omvi/core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { cashAccounts, cashTransactions, commissions } from "./finance";
import { networkDevices } from "./noc";
import { staff } from "./system";

/**
 * Voucher hotspot MikroTik. Profil user-profile di router (kecepatan, shared users) dibuat admin di router;
 * ERP hanya mencatat nama profilnya + harga jual. User hotspot milik ERP selalu bertanda komentar
 * "omvi-v:<kode batch>" (lihat @omvi/core hotspot.ts); user lain di router tidak pernah disentuh.
 */
export const hotspotProfiles = pgTable(
  "hotspot_profiles",
  {
    id: id(),
    /** Router tempat voucher ini dipakai. */
    routerId: uuid()
      .notNull()
      .references(() => networkDevices.id, { onDelete: "restrict" }),
    name: text().notNull(),
    /** Nama user-profile hotspot di router (dibuat admin di router; ERP tidak membuat/mengubah profil). */
    mikrotikProfile: text().notNull(),
    /** Nama server hotspot di router; null = "all". */
    serverName: text(),
    /** limit-uptime format RouterOS ("3h", "1d"); null = tanpa batas. */
    uptimeLimit: text(),
    /** limit-bytes-total; null = tanpa kuota. */
    quotaBytes: bigint({ mode: "number" }),
    /** Informasi (diatur di profil router): jumlah perangkat bersamaan & batas kecepatan. */
    sharedUsers: integer().notNull().default(1),
    rateLimit: text(),
    price: integer().notNull().default(0),
    /** Masa berlaku sejak pertama dipakai (hari); null = tanpa batas waktu. */
    validityDays: integer(),
    active: boolean().notNull().default(true),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("hotspot_profiles_router_name_unique").on(t.routerId, t.name),
    check("hotspot_profiles_price_range", sql`${t.price} >= 0`),
    check("hotspot_profiles_shared_users_range", sql`${t.sharedUsers} between 1 and 100`),
    check("hotspot_profiles_validity_range", sql`${t.validityDays} is null or ${t.validityDays} between 1 and 3650`),
  ],
);

export const voucherBatches = pgTable(
  "voucher_batches",
  {
    id: id(),
    /** "HV-yymm-nnn". */
    code: text().notNull().unique(),
    profileId: uuid()
      .notNull()
      .references(() => hotspotProfiles.id, { onDelete: "restrict" }),
    routerId: uuid()
      .notNull()
      .references(() => networkDevices.id, { onDelete: "restrict" }),
    count: integer().notNull(),
    prefix: text().notNull().default(""),
    codeLength: integer().notNull(),
    status: text().$type<BatchStatus>().notNull().default("active"),
    notes: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdByLabel: text().notNull().default("Sistem"),
    cancelledAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.profileId), index().on(t.createdAt), check("voucher_batches_count_range", sql`${t.count} between 1 and 500`)],
);

/** Penjualan voucher (satu transaksi kasir = satu baris, berisi beberapa voucher) + baris kas masuk. */
export const hotspotSales = pgTable(
  "hotspot_sales",
  {
    id: id(),
    /** Kunci idempoten dari klien: kirim ulang tidak pernah membuat penjualan/baris kas kedua. */
    idempotencyKey: text().notNull().unique(),
    voucherCount: integer().notNull(),
    total: integer().notNull(),
    cashAccountId: uuid()
      .notNull()
      .references(() => cashAccounts.id, { onDelete: "restrict" }),
    cashTransactionId: uuid().references(() => cashTransactions.id, { onDelete: "restrict" }),
    /** Reseller (pegawai) yang menjual + komisinya (pengaturan hotspot.resellerCommissionPercent, bawaan 0). */
    resellerStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    commissionPercent: integer().notNull().default(0),
    commissionAmount: integer().notNull().default(0),
    commissionId: uuid().references(() => commissions.id, { onDelete: "set null" }),
    soldBy: text().references(() => user.id, { onDelete: "set null" }),
    soldByLabel: text().notNull().default("Sistem"),
    notes: text(),
    soldAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Penjualan dibatalkan (koreksi): baris kas dibalik, voucher kembali dijual. */
    voidedAt: timestamp({ withTimezone: true }),
    voidedBy: text().references(() => user.id, { onDelete: "set null" }),
    voidReason: text(),
    ...timestamps,
  },
  (t) => [index().on(t.soldAt), index().on(t.soldBy), check("hotspot_sales_total_nonneg", sql`${t.total} >= 0`)],
);

export const vouchers = pgTable(
  "vouchers",
  {
    id: id(),
    batchId: uuid()
      .notNull()
      .references(() => voucherBatches.id, { onDelete: "restrict" }),
    profileId: uuid()
      .notNull()
      .references(() => hotspotProfiles.id, { onDelete: "restrict" }),
    routerId: uuid()
      .notNull()
      .references(() => networkDevices.id, { onDelete: "restrict" }),
    /** Urutan dalam batch (1..count): dipakai untuk menjual rentang ("nomor 1 sampai 20"). */
    seq: integer().notNull(),
    /** Kode voucher (= nama user & password hotspot) terenkripsi; tidak pernah dikirim ke daftar. */
    codeEnc: text().notNull(),
    /** HMAC-SHA256 kode (kunci turunan OMVI_ENCRYPTION_KEY) untuk pencarian & keunikan tanpa membuka kode. */
    codeHash: text().notNull(),
    status: text().$type<VoucherStatus>().notNull().default("generated"),
    /** Harga saat batch dibuat (profil bisa berubah harga kemudian). */
    price: integer().notNull(),
    saleId: uuid().references(() => hotspotSales.id, { onDelete: "restrict" }),
    soldAt: timestamp({ withTimezone: true }),
    soldBy: text().references(() => user.id, { onDelete: "set null" }),
    /** Sudah ada di router (diverifikasi worker pada mode live). */
    syncedAt: timestamp({ withTimezone: true }),
    syncError: text(),
    /** Penarikan diminta tetapi belum dikonfirmasi worker: voucher tidak boleh dijual lagi. */
    retireRequestedAt: timestamp({ withTimezone: true }),
    disabledAt: timestamp({ withTimezone: true }),
    firstUsedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    usedUptimeSec: integer().notNull().default(0),
    usedBytes: bigint({ mode: "number" }).notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("vouchers_code_hash_unique").on(t.codeHash),
    uniqueIndex("vouchers_batch_seq_unique").on(t.batchId, t.seq),
    index().on(t.batchId, t.status),
    index().on(t.routerId, t.status),
    index().on(t.saleId),
    check("vouchers_price_nonneg", sql`${t.price} >= 0`),
  ],
);

/**
 * Riwayat aksi router voucher (kirim, tarik, baca pemakaian). API membuat baris "queued" lalu memasukkan job
 * {runId} ke antrean "hotspot-actions"; apps/worker mengisi hasilnya. Nama user (= kode) pada perintah yang
 * tercatat disamarkan; tidak ada kode lengkap atau password di baris ini.
 */
export const hotspotActionRuns = pgTable(
  "hotspot_action_runs",
  {
    id: id(),
    action: text().$type<HotspotAction>().notNull(),
    routerId: uuid()
      .notNull()
      .references(() => networkDevices.id, { onDelete: "restrict" }),
    batchId: uuid().references(() => voucherBatches.id, { onDelete: "set null" }),
    /** Mode efektif saat dijalankan; null selama belum diproses. */
    mode: text().$type<NetworkMode>(),
    status: text().$type<HotspotRunStatus>().notNull().default("queued"),
    /** Parameter tanpa rahasia: { voucherIds: [...] } bila bukan seluruh batch. */
    params: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** Perintah tulis yang dikirim / akan dikirim (nama disamarkan, password ditutup), dipotong. */
    commands: jsonb().$type<string[]>().notNull().default([]),
    /** Ringkasan terstruktur: jumlah per hasil, daftar gagal (kode tersamar), verifikasi. */
    result: jsonb().$type<Record<string, unknown>>(),
    error: text(),
    attempts: integer().notNull().default(0),
    actorUserId: text().references(() => user.id, { onDelete: "set null" }),
    actorLabel: text().notNull().default("Sistem"),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index().on(t.batchId, t.createdAt), index().on(t.routerId, t.action, t.createdAt), index().on(t.status)],
);
