import { sql } from "drizzle-orm";
import { check, date, index, integer, jsonb, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { customers, subscriptions } from "./customers";
import { payments } from "./billing";

/**
 * Tagihan online (QRIS / virtual account) lewat payment gateway.
 *
 * externalId = referensi buatan kita (order_id / external_id / reference_id di provider), unik per
 * provider; dipakai mencocokkan webhook. providerRef = ID milik provider (transaction_id, qr_id, ...).
 * amount = yang dibayar pelanggan (baseAmount + adminFee). dueDateAtCreation = jatuh tempo layanan
 * saat checkout dibuat, untuk mendeteksi periode yang ternyata sudah dibayar lewat kasir.
 * Charge tidak pernah dihapus; paymentId terisi saat diposting.
 */
export const paymentGatewayCharges = pgTable(
  "payment_gateway_charges",
  {
    id: id(),
    provider: text().$type<"simulator" | "midtrans" | "xendit">().notNull(),
    environment: text().$type<"sandbox" | "production">().notNull(),
    externalId: text().notNull(),
    providerRef: text(),
    subscriptionId: uuid()
      .notNull()
      .references(() => subscriptions.id, { onDelete: "restrict" }),
    customerId: uuid()
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    periods: smallint().notNull().default(1),
    baseAmount: integer().notNull(),
    adminFee: integer().notNull().default(0),
    amount: integer().notNull(),
    /** Perkiraan biaya provider yang dicatat saat diposting (0 = tidak dicatat). */
    providerFee: integer().notNull().default(0),
    channel: text().$type<"qris" | "va">().notNull(),
    bankCode: text(),
    status: text().$type<"pending" | "paid" | "expired" | "failed" | "review">().notNull().default("pending"),
    reviewReason: text().$type<"amount_mismatch" | "period_paid" | "poll_paid" | "environment_mismatch" | "post_failed" | "payment_voided">(),
    /** Teks QRIS (EMV) untuk dibuat menjadi gambar QR. */
    qrString: text(),
    vaNumber: text(),
    /** Kode biller (Mandiri bill payment) bila ada. */
    billerCode: text(),
    payUrl: text(),
    dueDateAtCreation: date({ mode: "string" }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    paidAt: timestamp({ withTimezone: true }),
    paymentId: uuid().references(() => payments.id, { onDelete: "restrict" }),
    /** staff = dibuat staf ERP, portal = portal pelanggan, system = job/otomatis. */
    requestSource: text().$type<"staff" | "portal" | "system">().notNull().default("staff"),
    requestedBy: text().references(() => user.id, { onDelete: "set null" }),
    failureReason: text(),
    lastPolledAt: timestamp({ withTimezone: true }),
    resolvedAt: timestamp({ withTimezone: true }),
    resolvedBy: text().references(() => user.id, { onDelete: "set null" }),
    resolutionNote: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("payment_gateway_charges_provider_external_unique").on(t.provider, t.externalId),
    index().on(t.subscriptionId, t.status),
    index().on(t.status, t.expiresAt),
    index().on(t.customerId),
    index().on(t.createdAt),
    check("payment_gateway_charges_amount_positive", sql`${t.amount} > 0`),
  ],
);

/**
 * Notifikasi (webhook / polling) yang sudah diproses. eventId unik per provider: pengiriman ulang
 * dari provider (retry) tidak diproses dua kali. Tidak menyimpan isi mentah (hanya hash & ringkasan).
 * Notifikasi untuk charge yang tidak dikenal juga dicatat di sini (result "unknown_charge").
 */
export const paymentGatewayEvents = pgTable(
  "payment_gateway_events",
  {
    id: id(),
    provider: text().$type<"simulator" | "midtrans" | "xendit">().notNull(),
    eventId: text().notNull(),
    externalId: text(),
    chargeId: uuid().references(() => paymentGatewayCharges.id, { onDelete: "set null" }),
    payloadHash: text().notNull(),
    /** Ringkasan aman: status provider & nominal. */
    summary: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    result: text().notNull(),
    detail: text(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Tinjauan notifikasi tak dikenal selesai (mis. sudah ditangani manual). */
    resolvedAt: timestamp({ withTimezone: true }),
    resolvedBy: text().references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("payment_gateway_events_provider_event_unique").on(t.provider, t.eventId), index().on(t.chargeId), index().on(t.result, t.receivedAt)],
);

/**
 * Kunci API provider, terenkripsi (AES-256-GCM, kolom *Enc). Write-only: tidak pernah dikembalikan ke klien.
 * apiKeyEnc = Server Key (Midtrans) / Secret Key (Xendit); webhookSecretEnc = callback token Xendit atau
 * rahasia HMAC simulator (Midtrans memakai Server Key untuk tanda tangan sehingga kolom ini kosong).
 */
export const paymentGatewayCredentials = pgTable(
  "payment_gateway_credentials",
  {
    id: id(),
    provider: text().$type<"simulator" | "midtrans" | "xendit">().notNull(),
    environment: text().$type<"sandbox" | "production">().notNull(),
    apiKeyEnc: text(),
    webhookSecretEnc: text(),
    updatedBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("payment_gateway_credentials_provider_env_unique").on(t.provider, t.environment)],
);

/** Hasil rekonsiliasi harian (charge vs pembayaran vs kas). Terjadwal: satu baris per tanggal bisnis. */
export const paymentGatewayReconciliations = pgTable(
  "payment_gateway_reconciliations",
  {
    id: id(),
    businessDate: date({ mode: "string" }).notNull(),
    trigger: text().$type<"schedule" | "manual">().notNull().default("schedule"),
    status: text().$type<"running" | "success" | "failed">().notNull().default("running"),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
    /** Hitungan: charge diperiksa, lunas, jumlah temuan per jenis, total nominal. */
    summary: jsonb().$type<Record<string, number>>().notNull().default({}),
    findings: jsonb()
      .$type<{ issue: string; chargeId: string | null; externalId: string | null; paymentId: string | null; paymentCode: string | null; detail: string }[]>()
      .notNull()
      .default([]),
    error: text(),
    requestedBy: text().references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("payment_gateway_reconciliations_schedule_once").on(t.businessDate).where(sql`${t.trigger} = 'schedule'`),
    index().on(t.startedAt),
  ],
);
