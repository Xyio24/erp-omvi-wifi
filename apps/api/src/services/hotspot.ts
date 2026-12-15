/**
 * Voucher hotspot (sisi API): membuat batch, menjual, membatalkan penjualan, menarik voucher, dan membangun
 * data cetak. Semua fungsi bekerja di dalam transaksi pemanggil; penulisan ke router SELALU lewat baris
 * hotspot_action_runs + antrean "hotspot-actions" (services/hotspot-queue.ts), tidak pernah langsung.
 *
 * - Kode voucher dibuat dengan crypto.randomInt, disimpan terenkripsi (codeEnc) + HMAC (codeHash) untuk pencarian.
 * - Penjualan idempoten (kunci dari klien) dan memposting uang masuk ke buku kas (kategori sistem "Voucher hotspot",
 *   refType hotspot_sale). Komisi reseller (bawaan 0%) dicatat sebagai fee "other".
 * - Voucher hanya dijual bila sudah terbukti ada di router (status synced), kecuali pengaturan
 *   hotspot.allowSaleUnsynced menyala.
 */
import { randomInt, randomUUID } from "node:crypto";
import {
  generateVoucherCodes,
  groupVoucherCode,
  HOTSPOT_ACTION_LABELS,
  hotspotSettingsSchema,
  MAX_VOUCHERS_PER_SALE,
  normalizeVoucherCode,
  planVoucherSale,
  resellerCommission,
  todayLocal,
  VOUCHER_LIVE_STATUSES,
  voucherBatchCode,
  voucherLoginUrl,
  type HotspotAction,
  type HotspotSettings,
  type VoucherStatus,
  DEFAULT_HOTSPOT_SETTINGS,
  formatQuota,
  formatUptimeLimit,
  formatValidity,
} from "@omvi/core";
import { and, asc, eq, inArray, isNotNull, isNull, sql, type DbOrTx } from "@omvi/db";
import {
  cashTransactions,
  commissions,
  hotspotActionRuns,
  hotspotProfiles,
  hotspotSales,
  networkDevices,
  staff,
  voucherBatches,
  vouchers,
} from "@omvi/db/schema";
import { resolveHotspotSsid } from "@omvi/zte";
import { HTTPException } from "hono/http-exception";
import { env } from "../env";
import { writeAudit, type AuditActor } from "../lib/audit";
import { nextCounterValue } from "../lib/counters";
import { createSecretBox } from "../lib/secrets";
import { voucherCodeHash } from "../lib/voucher-hash";
import { getSettingOrDefault } from "../routes/settings";
import { getActiveAccount, reverseRows, systemCategoryId } from "./cash-ledger";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

export type VoucherRow = typeof vouchers.$inferSelect;
export type ProfileRow = typeof hotspotProfiles.$inferSelect;
export type BatchRow = typeof voucherBatches.$inferSelect;
export type SaleRow = typeof hotspotSales.$inferSelect;
export type RunRow = typeof hotspotActionRuns.$inferSelect;

export const hashCode = (code: string) => voucherCodeHash(env.OMVI_ENCRYPTION_KEY, code);

export async function hotspotSettings(): Promise<HotspotSettings> {
  return getSettingOrDefault("hotspot", { ...DEFAULT_HOTSPOT_SETTINGS });
}

/** Pengaturan hotspot tanpa melempar; dipakai pencetakan. */
export function safeHotspotSettings(value: unknown): HotspotSettings {
  return hotspotSettingsSchema.safeParse(value).data ?? { ...DEFAULT_HOTSPOT_SETTINGS };
}

// ---------------------------------------------------------------------------
// Baris aksi router
// ---------------------------------------------------------------------------

export interface CreateRunInput {
  action: HotspotAction;
  routerId: string;
  batchId?: string | null;
  params?: Record<string, unknown>;
  actor: AuditActor;
}

export async function createHotspotRun(tx: DbOrTx, input: CreateRunInput): Promise<RunRow> {
  const [run] = await tx
    .insert(hotspotActionRuns)
    .values({
      action: input.action,
      routerId: input.routerId,
      batchId: input.batchId ?? null,
      params: input.params ?? {},
      actorUserId: input.actor.userId,
      actorLabel: input.actor.label,
    })
    .returning();
  return run!;
}

// ---------------------------------------------------------------------------
// Batch
// ---------------------------------------------------------------------------

export interface CreateBatchInput {
  profileId: string;
  count: number;
  prefix?: string;
  codeLength: number;
  notes?: string | null;
  actor: AuditActor;
}

export async function createBatch(tx: DbOrTx, input: CreateBatchInput): Promise<{ batch: BatchRow; run: RunRow }> {
  const [profile] = await tx.select().from(hotspotProfiles).where(eq(hotspotProfiles.id, input.profileId)).for("share");
  if (!profile) throw new HTTPException(404, { message: "Profil hotspot tidak ditemukan" });
  if (!profile.active) throw new HTTPException(400, { message: `Profil "${profile.name}" nonaktif` });
  const [router] = await tx.select({ active: networkDevices.active, name: networkDevices.name }).from(networkDevices).where(eq(networkDevices.id, profile.routerId));
  if (!router?.active) throw new HTTPException(400, { message: "Router profil ini nonaktif atau tidak ditemukan" });

  const prefix = (input.prefix ?? "").toUpperCase();
  let codes: string[];
  try {
    codes = await uniqueCodes(tx, input.count, input.codeLength, prefix);
  } catch (e) {
    if (e instanceof RangeError) throw new HTTPException(400, { message: e.message });
    throw e;
  }

  const yymm = todayLocal().replace(/-/g, "").slice(2, 6);
  const batchCode = voucherBatchCode(yymm, await nextCounterValue(tx, `hotspot_batch:${yymm}`));
  const [batch] = await tx
    .insert(voucherBatches)
    .values({
      code: batchCode,
      profileId: profile.id,
      routerId: profile.routerId,
      count: input.count,
      prefix,
      codeLength: input.codeLength,
      notes: input.notes?.trim() || null,
      createdBy: input.actor.userId,
      createdByLabel: input.actor.label,
    })
    .returning();

  const rows = codes.map((code, i) => ({
    batchId: batch!.id,
    profileId: profile.id,
    routerId: profile.routerId,
    seq: i + 1,
    codeEnc: box.encrypt(code),
    codeHash: hashCode(code),
    price: profile.price,
  }));
  for (let i = 0; i < rows.length; i += 200) await tx.insert(vouchers).values(rows.slice(i, i + 200));

  const run = await createHotspotRun(tx, { action: "sync", routerId: profile.routerId, batchId: batch!.id, actor: input.actor });
  await writeAudit(tx, input.actor, {
    action: "hotspot.batch.create",
    entityType: "voucher_batch",
    entityId: batch!.id,
    after: { code: batch!.code, profile: profile.name, count: input.count, prefix, codeLength: input.codeLength, price: profile.price },
  });
  return { batch: batch!, run };
}

/** Buat `count` kode yang belum ada di database (hash unik). */
async function uniqueCodes(tx: DbOrTx, count: number, length: number, prefix: string): Promise<string[]> {
  const chosen = new Map<string, string>(); // hash -> kode
  const rejected = new Set<string>();
  for (let attempt = 0; attempt < 6 && chosen.size < count; attempt++) {
    const need = count - chosen.size;
    const taken = new Set([...rejected, ...chosen.values()]);
    const fresh = generateVoucherCodes({ count: need, length, prefix, randomInt, taken });
    const hashes = fresh.map((c) => [c, hashCode(c)] as const);
    const existing = new Set(
      (await tx.select({ h: vouchers.codeHash }).from(vouchers).where(inArray(vouchers.codeHash, hashes.map(([, h]) => h)))).map((r) => r.h),
    );
    for (const [code, hash] of hashes) {
      if (existing.has(hash)) rejected.add(code);
      else chosen.set(hash, code);
    }
  }
  if (chosen.size < count) throw new RangeError("Gagal membuat kode unik; perpanjang kode voucher");
  return [...chosen.values()];
}

/** Cadangan keselamatan: nonaktifkan batch & tarik semua voucher yang belum terjual/dipakai. */
export async function cancelBatch(tx: DbOrTx, batchId: string, actor: AuditActor): Promise<{ batch: BatchRow; retiring: number; run: RunRow | null }> {
  const [batch] = await tx.select().from(voucherBatches).where(eq(voucherBatches.id, batchId)).for("update");
  if (!batch) throw new HTTPException(404, { message: "Batch tidak ditemukan" });
  if (batch.status === "cancelled") throw new HTTPException(409, { message: "Batch ini sudah dibatalkan" });
  const [updated] = await tx.update(voucherBatches).set({ status: "cancelled", cancelledAt: new Date() }).where(eq(voucherBatches.id, batchId)).returning();
  const rows = await tx
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(and(eq(vouchers.batchId, batchId), inArray(vouchers.status, ["generated", "synced"])))
    .for("update");
  const run = await requestRetire(tx, batch.routerId, batchId, rows.map((r) => r.id), actor);
  await writeAudit(tx, actor, { action: "hotspot.batch.cancel", entityType: "voucher_batch", entityId: batchId, after: { code: batch.code, retiring: rows.length } });
  return { batch: updated!, retiring: rows.length, run };
}

/** Tandai voucher "sedang ditarik" (tidak bisa dijual) dan buat run tarik. */
export async function requestRetire(tx: DbOrTx, routerId: string, batchId: string | null, voucherIds: string[], actor: AuditActor): Promise<RunRow | null> {
  if (!voucherIds.length) return null;
  await tx.update(vouchers).set({ retireRequestedAt: new Date() }).where(and(inArray(vouchers.id, voucherIds), isNull(vouchers.retireRequestedAt)));
  return createHotspotRun(tx, { action: "retire", routerId, batchId, params: { voucherIds }, actor });
}

/** Tarik voucher tertentu (status masih hidup). Voucher yang tidak memenuhi syarat dilewati. */
export async function retireVouchers(tx: DbOrTx, voucherIds: string[], actor: AuditActor): Promise<{ requested: number; skipped: number; runs: RunRow[] }> {
  const rows = await tx.select().from(vouchers).where(inArray(vouchers.id, voucherIds)).for("update");
  if (rows.length !== new Set(voucherIds).size) throw new HTTPException(404, { message: "Sebagian voucher tidak ditemukan" });
  const eligible = rows.filter((r) => VOUCHER_LIVE_STATUSES.includes(r.status) && !r.retireRequestedAt);
  const byRouter = new Map<string, string[]>();
  for (const r of eligible) byRouter.set(r.routerId, [...(byRouter.get(r.routerId) ?? []), r.id]);
  const runs: RunRow[] = [];
  for (const [routerId, ids] of byRouter) {
    const run = await requestRetire(tx, routerId, null, ids, actor);
    if (run) runs.push(run);
  }
  await writeAudit(tx, actor, { action: "hotspot.voucher.retire", entityType: "voucher", after: { requested: eligible.length, skipped: rows.length - eligible.length } });
  return { requested: eligible.length, skipped: rows.length - eligible.length, runs };
}

/** Kirim ulang voucher batch yang belum ada di router (dan lanjutkan penarikan yang tertunda). */
export async function resyncBatch(tx: DbOrTx, batchId: string, actor: AuditActor): Promise<RunRow[]> {
  const [batch] = await tx.select().from(voucherBatches).where(eq(voucherBatches.id, batchId));
  if (!batch) throw new HTTPException(404, { message: "Batch tidak ditemukan" });
  const runs: RunRow[] = [];
  if (batch.status === "active") runs.push(await createHotspotRun(tx, { action: "sync", routerId: batch.routerId, batchId, actor }));
  const pending = await tx
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(and(eq(vouchers.batchId, batchId), isNotNull(vouchers.retireRequestedAt), sql`${vouchers.status} <> 'disabled'`));
  if (pending.length) runs.push(await createHotspotRun(tx, { action: "retire", routerId: batch.routerId, batchId, params: { voucherIds: pending.map((p) => p.id) }, actor }));
  await writeAudit(tx, actor, { action: "hotspot.batch.resync", entityType: "voucher_batch", entityId: batchId, after: { runs: runs.map((r) => HOTSPOT_ACTION_LABELS[r.action]) } });
  return runs;
}

// ---------------------------------------------------------------------------
// Penjualan
// ---------------------------------------------------------------------------

export type SaleSelection =
  | { type: "ids"; voucherIds: string[] }
  | { type: "codes"; codes: string[] }
  | { type: "range"; batchId: string; from: number; to: number };

export interface SellInput {
  selection: SaleSelection;
  cashAccountId: string;
  resellerStaffId?: string | null;
  idempotencyKey: string;
  notes?: string | null;
  actor: AuditActor;
}

export interface SellResult {
  sale: SaleRow;
  replayed: boolean;
  total: number;
  voucherCount: number;
  commissionAmount: number;
}

async function resolveSelection(tx: DbOrTx, sel: SaleSelection): Promise<string[]> {
  if (sel.type === "ids") return [...new Set(sel.voucherIds)];
  if (sel.type === "codes") {
    const codes = [...new Set(sel.codes.map(normalizeVoucherCode).filter(Boolean))];
    const hashes = codes.map(hashCode);
    const rows = await tx.select({ id: vouchers.id, h: vouchers.codeHash }).from(vouchers).where(inArray(vouchers.codeHash, hashes));
    if (rows.length !== hashes.length) {
      const found = new Set(rows.map((r) => r.h));
      const missing = codes.filter((_, i) => !found.has(hashes[i]!));
      throw new HTTPException(404, { message: `${missing.length} kode voucher tidak ditemukan` });
    }
    return rows.map((r) => r.id);
  }
  if (sel.to < sel.from) throw new HTTPException(400, { message: "Rentang nomor tidak valid (akhir lebih kecil dari awal)" });
  if (sel.to - sel.from + 1 > MAX_VOUCHERS_PER_SALE) throw new HTTPException(400, { message: `Satu penjualan maksimal ${MAX_VOUCHERS_PER_SALE} voucher` });
  const rows = await tx
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(and(eq(vouchers.batchId, sel.batchId), sql`${vouchers.seq} between ${sel.from} and ${sel.to}`))
    .orderBy(asc(vouchers.seq));
  if (rows.length !== sel.to - sel.from + 1) throw new HTTPException(404, { message: "Sebagian nomor voucher dalam rentang tidak ada di batch ini" });
  return rows.map((r) => r.id);
}

async function saleVoucherIds(tx: DbOrTx, saleId: string): Promise<string[]> {
  return (await tx.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.saleId, saleId))).map((r) => r.id).sort();
}

async function replay(tx: DbOrTx, existing: SaleRow, ids: string[]): Promise<SellResult> {
  const have = await saleVoucherIds(tx, existing.id);
  const want = [...ids].sort();
  if (have.length !== want.length || have.some((id, i) => id !== want[i])) {
    throw new HTTPException(409, { message: "Kunci idempoten ini sudah dipakai untuk penjualan lain" });
  }
  return { sale: existing, replayed: true, total: existing.total, voucherCount: existing.voucherCount, commissionAmount: existing.commissionAmount };
}

export async function sellVouchers(tx: DbOrTx, input: SellInput): Promise<SellResult> {
  const ids = await resolveSelection(tx, input.selection);
  if (!ids.length) throw new HTTPException(400, { message: "Pilih minimal satu voucher" });
  if (ids.length > MAX_VOUCHERS_PER_SALE) throw new HTTPException(400, { message: `Satu penjualan maksimal ${MAX_VOUCHERS_PER_SALE} voucher` });

  const findKey = async () => (await tx.select().from(hotspotSales).where(eq(hotspotSales.idempotencyKey, input.idempotencyKey)))[0];
  const early = await findKey();
  if (early) return replay(tx, early, ids);

  // Kunci urut ID supaya dua penjualan yang tumpang tindih tidak saling deadlock
  const rows = await tx.select().from(vouchers).where(inArray(vouchers.id, ids)).orderBy(asc(vouchers.id)).for("update");
  if (rows.length !== ids.length) throw new HTTPException(404, { message: "Sebagian voucher tidak ditemukan" });
  // Permintaan kembar yang menunggu kunci baris melihat penjualan pertama di sini
  const raced = await findKey();
  if (raced) return replay(tx, raced, ids);

  const batches = await tx.select({ id: voucherBatches.id, status: voucherBatches.status }).from(voucherBatches).where(inArray(voucherBatches.id, [...new Set(rows.map((r) => r.batchId))]));
  const cancelled = new Set(batches.filter((b) => b.status === "cancelled").map((b) => b.id));

  const settings = await hotspotSettings();
  const plan = planVoucherSale(
    rows.map((r) => ({ id: r.id, status: r.status as VoucherStatus, price: r.price, syncedAt: r.syncedAt })),
    settings.allowSaleUnsynced,
  );
  const blocked = rows.filter((r) => r.retireRequestedAt || cancelled.has(r.batchId));
  const rejected = [
    ...plan.rejected,
    ...blocked.filter((r) => !plan.rejected.some((x) => x.id === r.id)).map((r) => ({ id: r.id, reason: cancelled.has(r.batchId) ? "batch sudah dibatalkan" : "sedang ditarik dari router" })),
  ];
  if (rejected.length) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const shown = rejected.slice(0, 5).map((r) => `#${byId.get(r.id)?.seq ?? "?"}: ${r.reason}`);
    throw new HTTPException(409, {
      message: `${rejected.length} voucher tidak bisa dijual (${shown.join("; ")}${rejected.length > 5 ? "; …" : ""})`,
    });
  }
  const total = plan.total;

  const account = await getActiveAccount(tx, input.cashAccountId);
  let commissionPercent = 0;
  let commissionAmount = 0;
  if (input.resellerStaffId) {
    const [reseller] = await tx.select({ id: staff.id, active: staff.active }).from(staff).where(eq(staff.id, input.resellerStaffId));
    if (!reseller?.active) throw new HTTPException(400, { message: "Reseller tidak ditemukan atau nonaktif" });
    commissionPercent = settings.resellerCommissionPercent;
    commissionAmount = resellerCommission(total, commissionPercent);
  }

  const saleId = randomUUID();
  const now = new Date();
  let cashTransactionId: string | null = null;
  if (total > 0) {
    const [cash] = await tx
      .insert(cashTransactions)
      .values({
        accountId: account.id,
        direction: "in",
        amount: total,
        txDate: todayLocal(now),
        categoryId: await systemCategoryId(tx, "hotspot_voucher"),
        description: `Penjualan voucher hotspot ${rows.length} lembar`,
        refType: "hotspot_sale",
        refId: saleId,
        createdBy: input.actor.userId,
      })
      .returning({ id: cashTransactions.id });
    cashTransactionId = cash!.id;
  }
  let commissionId: string | null = null;
  if (commissionAmount > 0) {
    const [c] = await tx
      .insert(commissions)
      .values({
        staffId: input.resellerStaffId!,
        type: "other",
        amount: commissionAmount,
        notes: `Komisi reseller voucher hotspot (${commissionPercent}% dari ${total})`,
        createdBy: input.actor.userId,
      })
      .returning({ id: commissions.id });
    commissionId = c!.id;
  }

  const [sale] = await tx
    .insert(hotspotSales)
    .values({
      id: saleId,
      idempotencyKey: input.idempotencyKey,
      voucherCount: rows.length,
      total,
      cashAccountId: account.id,
      cashTransactionId,
      resellerStaffId: input.resellerStaffId ?? null,
      commissionPercent,
      commissionAmount,
      commissionId,
      soldBy: input.actor.userId,
      soldByLabel: input.actor.label,
      notes: input.notes?.trim() || null,
      soldAt: now,
    })
    .onConflictDoNothing({ target: hotspotSales.idempotencyKey })
    .returning();
  if (!sale) throw new HTTPException(409, { message: "Kunci idempoten sedang dipakai penjualan lain; muat ulang lalu coba lagi" });

  await tx.update(vouchers).set({ status: "sold", saleId, soldAt: now, soldBy: input.actor.userId }).where(inArray(vouchers.id, ids));
  await writeAudit(tx, input.actor, {
    action: "hotspot.sale",
    entityType: "hotspot_sale",
    entityId: saleId,
    after: { vouchers: rows.length, total, cashAccount: account.name, commissionAmount, reseller: input.resellerStaffId ?? null },
  });
  return { sale, replayed: false, total, voucherCount: rows.length, commissionAmount };
}

/**
 * Batalkan penjualan (koreksi kasir): hanya selama semua voucher belum dipakai. Baris kas dibalik, komisi
 * dibatalkan, voucher kembali ke status siap jual.
 */
export async function voidSale(tx: DbOrTx, saleId: string, reason: string, actor: AuditActor): Promise<SaleRow> {
  const [sale] = await tx.select().from(hotspotSales).where(eq(hotspotSales.id, saleId)).for("update");
  if (!sale) throw new HTTPException(404, { message: "Penjualan tidak ditemukan" });
  if (sale.voidedAt) throw new HTTPException(409, { message: "Penjualan ini sudah dibatalkan" });
  const rows = await tx.select().from(vouchers).where(eq(vouchers.saleId, saleId)).for("update");
  const used = rows.filter((r) => r.status !== "sold");
  if (used.length) throw new HTTPException(409, { message: `${used.length} voucher sudah dipakai/ditarik; penjualan tidak bisa dibatalkan` });

  if (sale.cashTransactionId) {
    const [cash] = await tx.select().from(cashTransactions).where(eq(cashTransactions.id, sale.cashTransactionId));
    if (cash) await reverseRows(tx, [cash], { reason, txDate: todayLocal(), createdBy: actor.userId });
  }
  if (sale.commissionId) {
    const [c] = await tx.select({ status: commissions.status }).from(commissions).where(eq(commissions.id, sale.commissionId));
    if (c && c.status === "paid") throw new HTTPException(409, { message: "Komisi reseller sudah dibayar; batalkan pembayaran komisi lebih dulu" });
    await tx.update(commissions).set({ status: "cancelled", cancelReason: `Penjualan voucher dibatalkan: ${reason}` }).where(eq(commissions.id, sale.commissionId));
  }
  // Kembali ke status sebelum dijual: sudah terbukti di router = siap jual, selain itu = dibuat
  await tx.update(vouchers).set({ status: sql`case when ${vouchers.syncedAt} is not null then 'synced' else 'generated' end`, saleId: null, soldAt: null, soldBy: null }).where(eq(vouchers.saleId, saleId));
  const [updated] = await tx.update(hotspotSales).set({ voidedAt: new Date(), voidedBy: actor.userId, voidReason: reason }).where(eq(hotspotSales.id, saleId)).returning();
  await writeAudit(tx, actor, { action: "hotspot.sale.void", entityType: "hotspot_sale", entityId: saleId, after: { reason, vouchers: rows.length, total: sale.total } });
  return updated!;
}

// ---------------------------------------------------------------------------
// Cetak
// ---------------------------------------------------------------------------

export interface VoucherCard {
  id: string;
  seq: number;
  code: string;
  codeGrouped: string;
  profileName: string;
  price: number;
  duration: string;
  quota: string;
  validity: string;
  batchCode: string;
  /** Tautan login otomatis (untuk QR); null bila URL login belum diisi. */
  loginLink: string | null;
}

export interface PrintSheet {
  company: string;
  ssid: string;
  ssidWarnings: string[];
  dnsName: string;
  note: string;
  hasQr: boolean;
  cards: VoucherCard[];
}

export async function buildPrintSheet(
  tx: DbOrTx,
  ids: string[],
  company: { name: string; adminWhatsapp: string; ssidTemplate: string },
  settings: HotspotSettings,
): Promise<PrintSheet> {
  const rows = await tx
    .select({
      id: vouchers.id,
      seq: vouchers.seq,
      codeEnc: vouchers.codeEnc,
      price: vouchers.price,
      status: vouchers.status,
      profileName: hotspotProfiles.name,
      uptimeLimit: hotspotProfiles.uptimeLimit,
      quotaBytes: hotspotProfiles.quotaBytes,
      validityDays: hotspotProfiles.validityDays,
      batchCode: voucherBatches.code,
    })
    .from(vouchers)
    .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, vouchers.profileId))
    .innerJoin(voucherBatches, eq(voucherBatches.id, vouchers.batchId))
    .where(inArray(vouchers.id, ids))
    .orderBy(asc(voucherBatches.code), asc(vouchers.seq));
  const ssid = resolveHotspotSsid({ ssidTemplate: company.ssidTemplate, adminNumber: company.adminWhatsapp }, "");
  const cards = rows
    .filter((r) => r.status !== "disabled")
    .map((r) => {
      const code = box.decrypt(r.codeEnc);
      return {
        id: r.id,
        seq: r.seq,
        code,
        codeGrouped: groupVoucherCode(code),
        profileName: r.profileName,
        price: r.price,
        duration: formatUptimeLimit(r.uptimeLimit),
        quota: formatQuota(r.quotaBytes),
        validity: formatValidity(r.validityDays),
        batchCode: r.batchCode,
        loginLink: voucherLoginUrl(settings.loginUrl, code),
      };
    });
  return { company: company.name, ssid: ssid.ssid, ssidWarnings: ssid.warnings, dnsName: settings.dnsName, note: settings.cardNote, hasQr: Boolean(settings.loginUrl), cards };
}

export function decryptCode(codeEnc: string): string {
  return box.decrypt(codeEnc);
}
