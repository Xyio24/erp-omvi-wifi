/**
 * Voucher hotspot MikroTik (menu "Voucher Hotspot").
 *
 * Hak akses (core hotspotPermissions): admin & NOC mengelola (profil, batch, kirim/tarik voucher router,
 * batalkan penjualan); kasir menjual & mencetak; owner/super_admin selalu penuh. Kode voucher hanya terbuka di
 * cetak/CSV (diaudit tanpa mencatat kodenya); daftar menampilkan kode tersamar.
 *
 * Perubahan router TIDAK dilakukan di sini: API membuat baris hotspot_action_runs dan memasukkan job ke antrean
 * "hotspot-actions"; apps/worker menjalankannya (dry-run sampai pemilik mematikan dry-run MikroTik dan
 * mengaktifkan live pada router).
 */
import {
  formatQuota,
  formatUptimeLimit,
  HOTSPOT_ACTION_LABELS,
  hotspotPermissions,
  maskVoucherCode,
  MAX_VOUCHERS_PER_BATCH,
  ROUTEROS_DURATION_RE,
  todayLocal,
  voucherCsv,
  VOUCHER_CODE_LENGTH_RANGE,
  DEFAULT_SSID_TEMPLATE,
  DEFAULT_VOUCHER_CODE_LENGTH,
  VOUCHER_PREFIX_RE,
  VOUCHER_STATUS_LABELS,
  VOUCHER_STATUSES,
  type HotspotPermissions,
} from "@omvi/core";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "@omvi/db";
import { cashAccounts, hotspotActionRuns, hotspotProfiles, hotspotSales, networkDevices, staff, voucherBatches, vouchers } from "@omvi/db/schema";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit, auditActor } from "../lib/audit";
import { optionalText, uuidParam, v } from "../lib/validate";
import { enqueueHotspotRun } from "../services/hotspot-queue";
import {
  buildPrintSheet,
  cancelBatch,
  createBatch,
  createHotspotRun,
  decryptCode,
  hashCode,
  hotspotSettings,
  resyncBatch,
  retireVouchers,
  sellVouchers,
  voidSale,
  type RunRow,
} from "../services/hotspot";
import { getSetting } from "./settings";
import type { AuthedEnv } from "../types";

function can(key: keyof HotspotPermissions) {
  return createMiddleware<AuthedEnv>(async (c, next) => {
    if (!hotspotPermissions(c.get("user").roles)[key]) throw new HTTPException(403, { message: "Anda tidak punya akses untuk aksi ini" });
    await next();
  });
}

const PROFILE_NAME_RE = /^[A-Za-z0-9 _.\-]{1,60}$/;
const RATE_LIMIT_RE = /^[A-Za-z0-9/ .:\-]{0,80}$/;

const profileFields = {
  routerId: z.uuid("Router tidak valid"),
  name: z.string().trim().min(1, "Nama wajib diisi").max(60),
  mikrotikProfile: z.string().trim().regex(PROFILE_NAME_RE, "Nama profil router: huruf, angka, spasi, _ . - (maks. 60)"),
  serverName: z.string().trim().regex(PROFILE_NAME_RE, "Nama server hotspot: huruf, angka, spasi, _ . -").nullish(),
  uptimeLimit: z
    .string()
    .trim()
    .regex(ROUTEROS_DURATION_RE, "Batas waktu format RouterOS, mis. 3h, 1d, 30m")
    .nullish(),
  quotaBytes: z.number().int().min(0).max(10 ** 13).nullish(),
  sharedUsers: z.number().int().min(1).max(100),
  rateLimit: z.string().trim().regex(RATE_LIMIT_RE, "Batas kecepatan tidak valid, mis. 2M/2M").nullish(),
  price: z.number().int().min(0).max(10_000_000),
  validityDays: z.number().int().min(1).max(3650).nullish(),
  active: z.boolean(),
  notes: optionalText,
};
const ProfileCreate = z.object({ ...profileFields, sharedUsers: profileFields.sharedUsers.default(1), active: profileFields.active.default(true) });
const ProfilePatch = z.object(profileFields).partial();

const nullable = <T>(x: T | null | undefined | ""): T | null => (x === undefined || x === "" ? null : x);

const BatchCreate = z.object({
  profileId: z.uuid("Profil tidak valid"),
  count: z.number().int().min(1).max(MAX_VOUCHERS_PER_BATCH),
  prefix: z.string().trim().toUpperCase().regex(VOUCHER_PREFIX_RE, "Awalan hanya huruf besar/angka, maksimal 6 karakter").default(""),
  codeLength: z.number().int().min(VOUCHER_CODE_LENGTH_RANGE[0]).max(VOUCHER_CODE_LENGTH_RANGE[1]).default(DEFAULT_VOUCHER_CODE_LENGTH),
  notes: optionalText,
});

const IdempotencyHeader = z.object({
  "idempotency-key": z
    .string("Header Idempotency-Key wajib diisi")
    .regex(/^[A-Za-z0-9_.:-]{8,128}$/, "Idempotency-Key: 8–128 karakter huruf, angka, - _ . :"),
});

const SaleInput = z
  .object({
    voucherIds: z.array(z.uuid()).min(1).max(200).optional(),
    codes: z.array(z.string().trim().min(4).max(40)).min(1).max(200).optional(),
    batchId: z.uuid().optional(),
    from: z.number().int().min(1).optional(),
    to: z.number().int().min(1).optional(),
    cashAccountId: z.uuid("Akun kas tidak valid"),
    resellerStaffId: z.uuid().nullish(),
    notes: optionalText,
  })
  .refine((b) => [b.voucherIds, b.codes, b.batchId !== undefined ? b.batchId : undefined].filter((x) => x !== undefined).length === 1, "Pilih voucher dengan salah satu cara: daftar ID, daftar kode, atau rentang nomor dalam batch")
  .refine((b) => b.batchId === undefined || (b.from !== undefined && b.to !== undefined), "Rentang butuh nomor awal dan akhir");

const DateQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const SELECT_VOUCHER = {
  id: vouchers.id,
  batchId: vouchers.batchId,
  batchCode: voucherBatches.code,
  profileId: vouchers.profileId,
  profileName: hotspotProfiles.name,
  seq: vouchers.seq,
  codeEnc: vouchers.codeEnc,
  status: vouchers.status,
  price: vouchers.price,
  soldAt: vouchers.soldAt,
  syncedAt: vouchers.syncedAt,
  syncError: vouchers.syncError,
  retireRequestedAt: vouchers.retireRequestedAt,
  firstUsedAt: vouchers.firstUsedAt,
  expiresAt: vouchers.expiresAt,
  lastUsedAt: vouchers.lastUsedAt,
  usedUptimeSec: vouchers.usedUptimeSec,
  usedBytes: vouchers.usedBytes,
} as const;

type VoucherListRow = { codeEnc: string } & Record<string, unknown>;

/** Daftar voucher TIDAK membawa kode lengkap: hanya tersamar. */
function publicVoucher<T extends VoucherListRow>({ codeEnc, ...rest }: T) {
  let code = "••••";
  try {
    code = maskVoucherCode(decryptCode(codeEnc));
  } catch {
    /* kunci enkripsi berbeda: tampilkan penanda saja */
  }
  return { ...rest, codeMasked: code };
}

function runPublic(r: RunRow) {
  return { ...r, actionLabel: HOTSPOT_ACTION_LABELS[r.action] };
}

export const hotspotRoutes = new Hono<AuthedEnv>()
  /** Hak akses pengguna saat ini + pengaturan yang relevan di UI (tanpa rahasia). */
  .get("/meta", can("view"), async (c) => {
    const settings = await hotspotSettings();
    return c.json({
      permissions: hotspotPermissions(c.get("user").roles),
      settings: { allowSaleUnsynced: settings.allowSaleUnsynced, resellerCommissionPercent: settings.resellerCommissionPercent, hasLoginUrl: settings.loginUrl !== "", defaultRouterId: settings.routerId },
      statuses: VOUCHER_STATUS_LABELS,
    });
  })

  /** Pilihan untuk form: akun kas aktif, router aktif, dan pegawai aktif (reseller). Tanpa rahasia. */
  .get("/options", can("view"), async (c) => {
    const [accounts, routers, resellers] = await Promise.all([
      db.select({ id: cashAccounts.id, name: cashAccounts.name, type: cashAccounts.type }).from(cashAccounts).where(eq(cashAccounts.active, true)).orderBy(asc(cashAccounts.name)),
      db.select({ id: networkDevices.id, name: networkDevices.name, liveMode: networkDevices.liveMode }).from(networkDevices).where(eq(networkDevices.active, true)).orderBy(asc(networkDevices.name)),
      db.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.active, true)).orderBy(asc(staff.name)),
    ]);
    return c.json({ cashAccounts: accounts, routers, resellers });
  })

  // ------------------------------------------------------------------ Profil
  .get("/profiles", can("view"), async (c) => {
    const rows = await db
      .select({ profile: hotspotProfiles, routerName: networkDevices.name })
      .from(hotspotProfiles)
      .innerJoin(networkDevices, eq(networkDevices.id, hotspotProfiles.routerId))
      .orderBy(asc(networkDevices.name), asc(hotspotProfiles.name));
    return c.json(
      rows.map((r) => ({
        ...r.profile,
        routerName: r.routerName,
        uptimeLabel: formatUptimeLimit(r.profile.uptimeLimit),
        quotaLabel: formatQuota(r.profile.quotaBytes),
      })),
    );
  })
  .post("/profiles", can("manage"), v("json", ProfileCreate), async (c) => {
    const b = c.req.valid("json");
    await assertRouter(b.routerId);
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(hotspotProfiles)
        .values({
          routerId: b.routerId,
          name: b.name,
          mikrotikProfile: b.mikrotikProfile,
          serverName: nullable(b.serverName),
          uptimeLimit: nullable(b.uptimeLimit),
          quotaBytes: b.quotaBytes ? b.quotaBytes : null,
          sharedUsers: b.sharedUsers,
          rateLimit: nullable(b.rateLimit),
          price: b.price,
          validityDays: b.validityDays ?? null,
          active: b.active,
          notes: b.notes ?? null,
        })
        .returning();
      await audit(c, tx, { action: "hotspot.profile.create", entityType: "hotspot_profile", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })
  .patch("/profiles/:id", can("manage"), v("param", uuidParam), v("json", ProfilePatch), async (c) => {
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(hotspotProfiles).where(eq(hotspotProfiles.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Profil tidak ditemukan" });
      if (b.routerId && b.routerId !== before.routerId) {
        const [used] = await tx.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.profileId, id)).limit(1);
        if (used) throw new HTTPException(409, { message: "Router profil tidak bisa diganti karena sudah punya voucher" });
        await assertRouter(b.routerId);
      }
      const [updated] = await tx
        .update(hotspotProfiles)
        .set({
          ...(b.routerId !== undefined ? { routerId: b.routerId } : {}),
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.mikrotikProfile !== undefined ? { mikrotikProfile: b.mikrotikProfile } : {}),
          ...(b.serverName !== undefined ? { serverName: nullable(b.serverName) } : {}),
          ...(b.uptimeLimit !== undefined ? { uptimeLimit: nullable(b.uptimeLimit) } : {}),
          ...(b.quotaBytes !== undefined ? { quotaBytes: b.quotaBytes ? b.quotaBytes : null } : {}),
          ...(b.sharedUsers !== undefined ? { sharedUsers: b.sharedUsers } : {}),
          ...(b.rateLimit !== undefined ? { rateLimit: nullable(b.rateLimit) } : {}),
          ...(b.price !== undefined ? { price: b.price } : {}),
          ...(b.validityDays !== undefined ? { validityDays: b.validityDays ?? null } : {}),
          ...(b.active !== undefined ? { active: b.active } : {}),
          ...(b.notes !== undefined ? { notes: b.notes ?? null } : {}),
        })
        .where(eq(hotspotProfiles.id, id))
        .returning();
      await audit(c, tx, { action: "hotspot.profile.update", entityType: "hotspot_profile", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })

  // ------------------------------------------------------------------ Batch
  .get("/batches", can("view"), async (c) => {
    const rows = await db
      .select({ batch: voucherBatches, profileName: hotspotProfiles.name, price: hotspotProfiles.price })
      .from(voucherBatches)
      .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, voucherBatches.profileId))
      .orderBy(desc(voucherBatches.createdAt))
      .limit(100);
    const counts = rows.length
      ? await db
          .select({ batchId: vouchers.batchId, status: vouchers.status, n: sql<number>`count(*)::int` })
          .from(vouchers)
          .where(inArray(vouchers.batchId, rows.map((r) => r.batch.id)))
          .groupBy(vouchers.batchId, vouchers.status)
      : [];
    return c.json(
      rows.map((r) => ({
        ...r.batch,
        profileName: r.profileName,
        statusCounts: Object.fromEntries(counts.filter((x) => x.batchId === r.batch.id).map((x) => [x.status, x.n])),
      })),
    );
  })
  .post("/batches", can("manage"), v("json", BatchCreate), async (c) => {
    const b = c.req.valid("json");
    const out = await db.transaction((tx) => createBatch(tx, { ...b, actor: auditActor(c) }));
    await enqueueHotspotRun(out.run.id, "sync");
    return c.json({ batch: out.batch, run: runPublic(out.run) }, 201);
  })
  .get("/batches/:id", can("view"), v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db
      .select({ batch: voucherBatches, profile: hotspotProfiles, routerName: networkDevices.name })
      .from(voucherBatches)
      .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, voucherBatches.profileId))
      .innerJoin(networkDevices, eq(networkDevices.id, voucherBatches.routerId))
      .where(eq(voucherBatches.id, id));
    if (!row) throw new HTTPException(404, { message: "Batch tidak ditemukan" });
    const counts = await db
      .select({ status: vouchers.status, n: sql<number>`count(*)::int` })
      .from(vouchers)
      .where(eq(vouchers.batchId, id))
      .groupBy(vouchers.status);
    const runs = await db.select().from(hotspotActionRuns).where(eq(hotspotActionRuns.batchId, id)).orderBy(desc(hotspotActionRuns.createdAt)).limit(20);
    return c.json({
      ...row.batch,
      profile: { id: row.profile.id, name: row.profile.name, price: row.profile.price },
      routerName: row.routerName,
      statusCounts: Object.fromEntries(counts.map((x) => [x.status, x.n])),
      runs: runs.map(runPublic),
    });
  })
  /** Kirim ulang voucher yang belum ada di router (dan lanjutkan penarikan tertunda). */
  .post("/batches/:id/sync", can("manage"), v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const runs = await db.transaction((tx) => resyncBatch(tx, id, auditActor(c)));
    for (const r of runs) await enqueueHotspotRun(r.id, r.action);
    return c.json({ runs: runs.map(runPublic) }, 202);
  })
  .post("/batches/:id/cancel", can("manage"), v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const out = await db.transaction((tx) => cancelBatch(tx, id, auditActor(c)));
    if (out.run) await enqueueHotspotRun(out.run.id, "retire");
    return c.json({ batch: out.batch, retiring: out.retiring, run: out.run ? runPublic(out.run) : null });
  })

  // ------------------------------------------------------------------ Voucher
  .get(
    "/vouchers",
    can("view"),
    v(
      "query",
      z.object({
        batchId: z.uuid().optional(),
        profileId: z.uuid().optional(),
        status: z.enum(VOUCHER_STATUSES).optional(),
        /** Cari kode lengkap (persis) atau awalan 2+ karakter pada nomor urut tidak didukung: kode tidak pernah di-LIKE. */
        code: z.string().trim().min(4).max(40).optional(),
        seq: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    ),
    async (c) => {
      const q = c.req.valid("query");
      const where = and(
        q.batchId ? eq(vouchers.batchId, q.batchId) : undefined,
        q.profileId ? eq(vouchers.profileId, q.profileId) : undefined,
        q.status ? eq(vouchers.status, q.status) : undefined,
        q.code ? eq(vouchers.codeHash, hashCode(q.code)) : undefined,
        q.seq ? eq(vouchers.seq, q.seq) : undefined,
      );
      const rows = await db
        .select(SELECT_VOUCHER)
        .from(vouchers)
        .innerJoin(voucherBatches, eq(voucherBatches.id, vouchers.batchId))
        .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, vouchers.profileId))
        .where(where)
        .orderBy(desc(voucherBatches.createdAt), asc(vouchers.seq))
        .limit(q.limit)
        .offset(q.offset);
      const [{ total } = { total: 0 }] = await db.select({ total: sql<number>`count(*)::int` }).from(vouchers).where(where);
      return c.json({ items: rows.map(publicVoucher), total });
    },
  )
  /** Tarik voucher yang dipilih dari router (hapus bila belum terjual/dipakai, selain itu nonaktifkan). */
  .post("/vouchers/retire", can("manage"), v("json", z.object({ voucherIds: z.array(z.uuid()).min(1).max(500) })), async (c) => {
    const { voucherIds } = c.req.valid("json");
    const out = await db.transaction((tx) => retireVouchers(tx, voucherIds, auditActor(c)));
    for (const r of out.runs) await enqueueHotspotRun(r.id, "retire");
    return c.json({ requested: out.requested, skipped: out.skipped, runs: out.runs.map(runPublic) }, 202);
  })

  // ------------------------------------------------------------------ Penjualan
  .post("/sales", can("sell"), v("header", IdempotencyHeader), v("json", SaleInput), async (c) => {
    const b = c.req.valid("json");
    const key = c.req.valid("header")["idempotency-key"];
    const selection = b.voucherIds
      ? ({ type: "ids", voucherIds: b.voucherIds } as const)
      : b.codes
        ? ({ type: "codes", codes: b.codes } as const)
        : ({ type: "range", batchId: b.batchId!, from: b.from!, to: b.to! } as const);
    const result = await db.transaction((tx) =>
      sellVouchers(tx, { selection, cashAccountId: b.cashAccountId, resellerStaffId: b.resellerStaffId ?? null, idempotencyKey: key, notes: b.notes ?? null, actor: auditActor(c) }),
    );
    return c.json({ sale: result.sale, replayed: result.replayed, total: result.total, voucherCount: result.voucherCount, commissionAmount: result.commissionAmount }, result.replayed ? 200 : 201);
  })
  .get("/sales", can("view"), v("query", DateQuery.extend({ limit: z.coerce.number().int().min(1).max(200).default(50) })), async (c) => {
    const q = c.req.valid("query");
    const range = saleRange(q);
    const rows = await db
      .select({ sale: hotspotSales, resellerName: staff.name })
      .from(hotspotSales)
      .leftJoin(staff, eq(staff.id, hotspotSales.resellerStaffId))
      .where(and(gte(hotspotSales.soldAt, range.start), lte(hotspotSales.soldAt, range.end)))
      .orderBy(desc(hotspotSales.soldAt))
      .limit(q.limit);
    return c.json(rows.map((r) => ({ ...r.sale, resellerName: r.resellerName })));
  })
  .get("/sales/report", can("view"), v("query", DateQuery), async (c) => {
    const range = saleRange(c.req.valid("query"));
    const live = and(gte(hotspotSales.soldAt, range.start), lte(hotspotSales.soldAt, range.end), sql`${hotspotSales.voidedAt} is null`);
    const day = sql<string>`to_char(${hotspotSales.soldAt} at time zone 'Asia/Jakarta', 'YYYY-MM-DD')`;
    const [totals] = await db
      .select({ sales: sql<number>`count(*)::int`, vouchers: sql<number>`coalesce(sum(${hotspotSales.voucherCount}), 0)::int`, revenue: sql<number>`coalesce(sum(${hotspotSales.total}), 0)::int`, commission: sql<number>`coalesce(sum(${hotspotSales.commissionAmount}), 0)::int` })
      .from(hotspotSales)
      .where(live);
    const byDay = await db
      .select({ day, vouchers: sql<number>`sum(${hotspotSales.voucherCount})::int`, revenue: sql<number>`sum(${hotspotSales.total})::int` })
      .from(hotspotSales)
      .where(live)
      .groupBy(day)
      .orderBy(day);
    const bySeller = await db
      .select({ seller: hotspotSales.soldByLabel, vouchers: sql<number>`sum(${hotspotSales.voucherCount})::int`, revenue: sql<number>`sum(${hotspotSales.total})::int` })
      .from(hotspotSales)
      .where(live)
      .groupBy(hotspotSales.soldByLabel)
      .orderBy(desc(sql`sum(${hotspotSales.total})`));
    const byProfile = await db
      .select({ profile: hotspotProfiles.name, vouchers: sql<number>`count(*)::int`, revenue: sql<number>`sum(${vouchers.price})::int` })
      .from(vouchers)
      .innerJoin(hotspotSales, eq(hotspotSales.id, vouchers.saleId))
      .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, vouchers.profileId))
      .where(live)
      .groupBy(hotspotProfiles.name)
      .orderBy(desc(sql`sum(${vouchers.price})`));
    return c.json({ from: range.from, to: range.to, totals: totals ?? { sales: 0, vouchers: 0, revenue: 0, commission: 0 }, byDay, bySeller, byProfile });
  })
  .get("/sales/:id", can("view"), v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db
      .select({ sale: hotspotSales, resellerName: staff.name })
      .from(hotspotSales)
      .leftJoin(staff, eq(staff.id, hotspotSales.resellerStaffId))
      .where(eq(hotspotSales.id, id));
    if (!row) throw new HTTPException(404, { message: "Penjualan tidak ditemukan" });
    const items = await db
      .select(SELECT_VOUCHER)
      .from(vouchers)
      .innerJoin(voucherBatches, eq(voucherBatches.id, vouchers.batchId))
      .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, vouchers.profileId))
      .where(eq(vouchers.saleId, id))
      .orderBy(asc(voucherBatches.code), asc(vouchers.seq));
    return c.json({ ...row.sale, resellerName: row.resellerName, items: items.map(publicVoucher) });
  })
  .post("/sales/:id/void", can("manage"), v("param", uuidParam), v("json", z.object({ reason: z.string().trim().min(3, "Alasan wajib diisi").max(300) })), async (c) => {
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const sale = await db.transaction((tx) => voidSale(tx, id, reason, auditActor(c)));
    return c.json(sale);
  })

  // ------------------------------------------------------------------ Cetak & CSV
  .get(
    "/print",
    can("print"),
    v(
      "query",
      z
        .object({
          batchId: z.uuid().optional(),
          from: z.coerce.number().int().min(1).optional(),
          to: z.coerce.number().int().min(1).optional(),
          ids: z.string().regex(/^[0-9a-f-]{36}(,[0-9a-f-]{36}){0,499}$/i).optional(),
        })
        .refine((q) => q.batchId || q.ids, "Sebutkan batch atau daftar voucher"),
    ),
    async (c) => {
      const q = c.req.valid("query");
      const ids = await selectIds(q);
      if (!ids.length) throw new HTTPException(404, { message: "Tidak ada voucher untuk dicetak" });
      const [company, provisioning, settings] = await Promise.all([getSetting("company"), getSetting("provisioning"), hotspotSettings()]);
      const sheet = await db.transaction(async (tx) => {
        const s = await buildPrintSheet(tx, ids, { name: company.name, adminWhatsapp: company.adminWhatsapp, ssidTemplate: provisioning.ssidTemplate ?? DEFAULT_SSID_TEMPLATE }, settings);
        await audit(c, tx, { action: "hotspot.voucher.print", entityType: "voucher", after: { count: s.cards.length, batchId: q.batchId ?? null } });
        return s;
      });
      return c.json(sheet);
    },
  )
  .get(
    "/export.csv",
    can("print"),
    v("query", z.object({ batchId: z.uuid(), status: z.enum(VOUCHER_STATUSES).optional() })),
    async (c) => {
      const q = c.req.valid("query");
      const rows = await db
        .select({ ...SELECT_VOUCHER })
        .from(vouchers)
        .innerJoin(voucherBatches, eq(voucherBatches.id, vouchers.batchId))
        .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, vouchers.profileId))
        .where(and(eq(vouchers.batchId, q.batchId), q.status ? eq(vouchers.status, q.status) : undefined))
        .orderBy(asc(vouchers.seq));
      if (!rows.length) throw new HTTPException(404, { message: "Tidak ada voucher untuk diekspor" });
      const csv = voucherCsv(
        ["No", "Kode", "Batch", "Profil", "Harga", "Status"],
        rows.map((r) => [r.seq, decryptCode(r.codeEnc), r.batchCode, r.profileName, r.price, VOUCHER_STATUS_LABELS[r.status]]),
      );
      await audit(c, db, { action: "hotspot.voucher.export", entityType: "voucher_batch", entityId: q.batchId, after: { count: rows.length } });
      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header("Content-Disposition", `attachment; filename="voucher-${rows[0]!.batchCode}.csv"`);
      c.header("Cache-Control", "no-store");
      return c.body("﻿" + csv);
    },
  )

  // ------------------------------------------------------------------ Riwayat aksi router
  .get("/runs", can("view"), v("query", z.object({ batchId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(30) })), async (c) => {
    const q = c.req.valid("query");
    const rows = await db
      .select()
      .from(hotspotActionRuns)
      .where(q.batchId ? eq(hotspotActionRuns.batchId, q.batchId) : undefined)
      .orderBy(desc(hotspotActionRuns.createdAt))
      .limit(q.limit);
    return c.json(rows.map(runPublic));
  })
  /** Minta pembacaan pemakaian voucher dari router sekarang (selain jadwal otomatis). */
  .post("/usage/refresh", can("manage"), v("json", z.object({ routerId: z.uuid() })), async (c) => {
    const { routerId } = c.req.valid("json");
    await assertRouter(routerId);
    const run = await db.transaction(async (tx) => {
      const r = await createHotspotRun(tx, { action: "usage", routerId, actor: auditActor(c) });
      await audit(c, tx, { action: "hotspot.usage.refresh", entityType: "network_device", entityId: routerId });
      return r;
    });
    await enqueueHotspotRun(run.id, "usage");
    return c.json(runPublic(run), 202);
  });

async function assertRouter(routerId: string) {
  const [router] = await db.select({ active: networkDevices.active }).from(networkDevices).where(eq(networkDevices.id, routerId));
  if (!router) throw new HTTPException(404, { message: "Router tidak ditemukan" });
  if (!router.active) throw new HTTPException(400, { message: "Router nonaktif" });
}

/** Rentang tanggal (WIB) -> batas waktu; bawaan bulan berjalan. */
function saleRange(q: { from?: string | undefined; to?: string | undefined }) {
  const today = todayLocal();
  const from = q.from ?? `${today.slice(0, 8)}01`;
  const to = q.to ?? today;
  if (from > to) throw new HTTPException(400, { message: "Tanggal awal harus sebelum tanggal akhir" });
  return { from, to, start: new Date(`${from}T00:00:00+07:00`), end: new Date(`${to}T23:59:59.999+07:00`) };
}

async function selectIds(q: { batchId?: string | undefined; from?: number | undefined; to?: number | undefined; ids?: string | undefined }): Promise<string[]> {
  if (q.ids) return [...new Set(q.ids.split(","))];
  const rows = await db
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(
      and(
        eq(vouchers.batchId, q.batchId!),
        q.from !== undefined ? gte(vouchers.seq, q.from) : undefined,
        q.to !== undefined ? lte(vouchers.seq, q.to) : undefined,
      ),
    )
    .orderBy(asc(vouchers.seq))
    .limit(MAX_VOUCHERS_PER_BATCH);
  return rows.map((r) => r.id);
}

