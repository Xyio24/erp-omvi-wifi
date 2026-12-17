/**
 * Inventaris (pengganti workbook "STOCK BARANG"): master barang + saldo, mutasi stok,
 * barang yang dibawa teknisi, supplier, dan RAB pengadaan -> pembelian -> stok masuk.
 * Aset ONT (model & perangkat) ada di routes/onu-assets.ts.
 *
 * Hak akses (owner & super_admin selalu boleh):
 * - Barang: baca admin & teknisi; kelola admin.
 * - Mutasi, supplier, RAB: admin. Persetujuan RAB: owner/super admin; admin hanya bila total RAB
 *   <= batas persetujuan admin di Pengaturan › Inventaris (setting "inventory", bawaan 0 = tidak boleh).
 * - "Barang saya": setiap pegawai melihat barang yang ia bawa; admin boleh melihat milik pegawai lain.
 */
import {
  allowedPurchaseTransitions,
  DEFAULT_INVENTORY_SETTINGS,
  assertPurchaseTransition,
  canReceivePurchase,
  escapeLikePattern,
  formatPurchaseRequestCode,
  isPurchaseRequestEditable,
  MAX_MOVEMENT_QTY,
  purchaseApprovalDecision,
  planPurchaseReceipt,
  PURCHASE_REQUEST_STATUSES,
  purchaseCounterPeriod,
  purchaseRequestTotal,
  safeExternalUrl,
  STOCK_MOVEMENT_TYPES,
  stockLevel,
  todayLocal,
} from "@omvi/core";
import { and, asc, count, desc, eq, gte, inArray, lte, settings, sql, type DbOrTx, type SQL } from "@omvi/db";
import {
  customers,
  items,
  purchaseRequestLines,
  purchaseRequests,
  staff,
  stockMovements,
  suppliers,
  user as userTable,
  workOrders,
} from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { nextCounterValue } from "../lib/counters";
import { patchSchema, uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import { SETTING_SCHEMAS } from "./settings";
import { auditHistory, recordStockMovements, stockBalances } from "../services/inventory";
import type { AuthedEnv, CurrentUser, StaffRole } from "../types";

/** Role yang boleh melihat master barang & saldo. */
export const ITEM_READ_ROLES: readonly StaffRole[] = ["admin", "teknisi"];
const canReadItems = requireRole(...ITEM_READ_ROLES);
const canManage = requireRole("admin");
const isSuper = (u: CurrentUser) => u.roles.some((r) => r === "owner" || r === "super_admin");

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

/** Teks opsional dari form: "" -> null, dengan batas panjang. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === "" ? null : s))
    .nullish();

/** Link toko/marketplace: hanya http/https. */
const urlInput = optText(1000).refine((s) => !s || safeExternalUrl(s) !== null, "Link harus diawali http:// atau https://");

const qtyInput = z.number().finite().max(MAX_MOVEMENT_QTY);

/** Tanggal mutasi (YYYY-MM-DD), tidak boleh di masa depan. */
const movedOnInput = z.iso
  .date("Tanggal tidak valid")
  .refine((d) => d <= todayLocal(), "Tanggal tidak boleh di masa depan")
  .optional();

/** Hari ini = jam sekarang; tanggal lampau = pukul 12.00 WIB supaya urutan riwayat wajar. */
function movedAtFrom(movedOn: string | undefined): Date {
  if (!movedOn || movedOn === todayLocal()) return new Date();
  return new Date(`${movedOn}T12:00:00+07:00`);
}

const ItemFields = z.object({
  sku: optText(40),
  name: z.string().trim().min(1, "Nama barang wajib diisi").max(120),
  category: z.string().trim().min(1, "Kategori wajib diisi").max(60),
  brand: optText(60),
  unit: z.string().trim().min(1, "Satuan wajib diisi").max(20),
  minStock: z.number().min(0).max(MAX_MOVEMENT_QTY).default(0),
  isSerialized: z.boolean().default(false),
  active: z.boolean().default(true),
  notes: optText(1000),
});
const ItemCreate = ItemFields.extend({
  /** Stok awal (dicatat sebagai mutasi masuk). */
  openingQty: z.number().positive().max(MAX_MOVEMENT_QTY).optional(),
});
const ItemPatch = patchSchema(ItemFields).refine((p) => Object.keys(p).length > 0, "Tidak ada perubahan");

const ItemListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(60).optional(),
  /** 1 = hanya barang habis/menipis (lihat isLowStock di core). */
  low: z.enum(["0", "1"]).optional(),
  /** Bawaan: hanya barang aktif. "all" = termasuk nonaktif. */
  active: z.enum(["1", "0", "all"]).default("1"),
});

const MovementInput = z
  .object({
    itemId: z.uuid("Barang wajib dipilih"),
    type: z.enum(STOCK_MOVEMENT_TYPES),
    qty: qtyInput,
    staffId: z.uuid().nullish(),
    customerId: z.uuid().nullish(),
    supplierId: z.uuid().nullish(),
    workOrderId: z.uuid().nullish(),
    movedOn: movedOnInput,
    notes: optText(500),
  })
  .refine(
    (m) => !(m.type === "out" || m.type === "return") || Boolean(m.staffId || m.customerId || m.workOrderId),
    { message: "Isi teknisi, pelanggan, atau work order", path: ["staffId"] },
  )
  .refine((m) => m.type !== "adjust" || Boolean(m.notes), { message: "Alasan penyesuaian wajib diisi", path: ["notes"] });

const MovementListQuery = z.object({
  itemId: z.uuid().optional(),
  type: z.enum(STOCK_MOVEMENT_TYPES).optional(),
  staffId: z.uuid().optional(),
  customerId: z.uuid().optional(),
  refType: z.enum(["work_order", "purchase", "manual", "migration"]).optional(),
  refId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

const SupplierInput = z.object({
  name: z.string().trim().min(1, "Nama supplier wajib diisi").max(120),
  contact: optText(200),
  url: urlInput,
  notes: optText(1000),
});

const PurchaseLineInput = z
  .object({
    itemId: z.uuid().nullish(),
    itemName: optText(120),
    category: optText(60),
    qty: z.number().positive("Jumlah harus lebih dari 0").max(MAX_MOVEMENT_QTY),
    unit: optText(20),
    unitPrice: z.number().int("Harga satuan dalam Rupiah (tanpa sen)").min(0).max(1_000_000_000),
    link: urlInput,
    notes: optText(500),
  })
  .refine((l) => Boolean(l.itemId || l.itemName), { message: "Pilih barang atau isi nama barang", path: ["itemName"] });
type PurchaseLineInputT = z.infer<typeof PurchaseLineInput>;

const PurchaseRequestInput = z.object({
  title: z.string().trim().min(1, "Judul RAB wajib diisi").max(160),
  supplierId: z.uuid().nullish(),
  notes: optText(2000),
  lines: z.array(PurchaseLineInput).min(1, "RAB minimal satu baris").max(100),
});

const PurchaseStatusInput = z
  .object({
    status: z.enum(PURCHASE_REQUEST_STATUSES).refine((s) => s !== "received", "Gunakan penerimaan barang untuk status Diterima"),
    reason: optText(500),
  })
  .refine((s) => s.status !== "cancelled" || Boolean(s.reason), { message: "Alasan pembatalan wajib diisi", path: ["reason"] });

const ReceiveInput = z
  .object({
    lines: z.array(z.object({ lineId: z.uuid(), qty: z.number().min(0).max(MAX_MOVEMENT_QTY) })).max(100).default([]),
    movedOn: movedOnInput,
    notes: optText(500),
    /** Tandai RAB selesai diterima walau sebagian barang tidak datang. */
    close: z.boolean().default(false),
  })
  .refine((r) => r.close || r.lines.some((l) => l.qty > 0), { message: "Isi jumlah barang yang diterima", path: ["lines"] });

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/** Aturan @omvi/core melempar Error biasa -> 400. */
function rule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

const balanceSql = sql<number>`coalesce((select b.qty from stock_balances b where b.item_id = ${items.id}), 0)::float8`;

function withLevel<T extends { balance: number; minStock: number }>(row: T) {
  return { ...row, level: stockLevel(row.balance, row.minStock) };
}

async function loadItem(id: string) {
  const [row] = await db
    .select({ item: items, balance: balanceSql })
    .from(items)
    .where(eq(items.id, id));
  if (!row) throw new HTTPException(404, { message: "Barang tidak ditemukan" });
  return withLevel({ ...row.item, balance: Number(row.balance) });
}

type PurchaseRequestRow = typeof purchaseRequests.$inferSelect;

/** Baris RAB siap simpan: baris yang menunjuk master barang melengkapi nama/satuan/kategori dari master. */
async function resolvePurchaseLines(tx: DbOrTx, lines: PurchaseLineInputT[]) {
  const itemIds = [...new Set(lines.flatMap((l) => (l.itemId ? [l.itemId] : [])))];
  const master = itemIds.length
    ? await tx
        .select({ id: items.id, name: items.name, unit: items.unit, category: items.category, isSerialized: items.isSerialized })
        .from(items)
        .where(inArray(items.id, itemIds))
    : [];
  const byId = new Map(master.map((i) => [i.id, i]));
  return lines.map((l, i) => {
    const item = l.itemId ? byId.get(l.itemId) : undefined;
    if (l.itemId && !item) throw new HTTPException(400, { message: `Barang di baris ${i + 1} tidak ditemukan` });
    if (item?.isSerialized && !Number.isInteger(l.qty)) {
      throw new HTTPException(400, { message: `${item.name} dihitung per unit (jumlah harus bilangan bulat)` });
    }
    return {
      lineNo: i + 1,
      itemId: l.itemId ?? null,
      itemName: l.itemName ?? item!.name,
      category: l.category ?? item?.category ?? null,
      qty: l.qty,
      unit: l.unit ?? item?.unit ?? null,
      unitPrice: l.unitPrice,
      link: l.link ?? null,
      notes: l.notes ?? null,
    };
  });
}

async function loadPurchaseRequest(id: string) {
  const [row] = await db
    .select({
      pr: purchaseRequests,
      supplierName: suppliers.name,
      requestedByName: sql<string | null>`(select u.name from "user" u where u.id = ${purchaseRequests.requestedBy})`,
      approvedByName: sql<string | null>`(select u.name from "user" u where u.id = ${purchaseRequests.approvedBy})`,
    })
    .from(purchaseRequests)
    .leftJoin(suppliers, eq(suppliers.id, purchaseRequests.supplierId))
    .where(eq(purchaseRequests.id, id));
  if (!row) throw new HTTPException(404, { message: "RAB tidak ditemukan" });
  const lines = await db
    .select({ line: purchaseRequestLines, itemSku: items.sku, itemActive: items.active })
    .from(purchaseRequestLines)
    .leftJoin(items, eq(items.id, purchaseRequestLines.itemId))
    .where(eq(purchaseRequestLines.purchaseRequestId, id))
    .orderBy(asc(purchaseRequestLines.lineNo));
  const lineRows = lines.map((l) => ({
    ...l.line,
    link: safeExternalUrl(l.line.link),
    itemSku: l.itemSku,
    subtotal: Math.round(l.line.qty * l.line.unitPrice),
  }));
  return {
    ...row.pr,
    supplierName: row.supplierName,
    requestedByName: row.requestedByName,
    approvedByName: row.approvedByName,
    total: purchaseRequestTotal(lineRows),
    receivedTotal: purchaseRequestTotal(lineRows.map((l) => ({ qty: l.receivedQty, unitPrice: l.unitPrice }))),
    allowedTransitions: allowedPurchaseTransitions(row.pr.status),
    lines: lineRows,
  };
}

/** Batas persetujuan admin (rupiah) dari Pengaturan; 0 bila belum diatur. */
async function loadApprovalLimit(tx: DbOrTx = db): Promise<number> {
  const [row] = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, "inventory"));
  const parsed = SETTING_SCHEMAS.inventory.safeParse(row?.value);
  return parsed.success ? parsed.data.approvalLimit : DEFAULT_INVENTORY_SETTINGS.approvalLimit;
}

/** Info persetujuan untuk UI: batas admin dan apakah pengguna ini boleh menyetujui RAB tersebut. */
function approvalInfo(user: CurrentUser, total: number, limit: number) {
  const decision = purchaseApprovalDecision(user.roles, total, limit);
  return { adminLimit: limit, canApprove: decision.allowed, denyReason: decision.message ?? null };
}

// ---------------------------------------------------------------------------
// Routes: /api/inventory
// ---------------------------------------------------------------------------

export const inventoryRoutes = new Hono<AuthedEnv>()
  // ----- Barang -----
  .get("/items", canReadItems, v("query", ItemListQuery), async (c) => {
    const f = c.req.valid("query");
    const conds: SQL[] = [];
    if (f.q) {
      const like = `%${escapeLikePattern(f.q)}%`;
      conds.push(sql`(${items.name} ilike ${like} or ${items.sku} ilike ${like} or ${items.brand} ilike ${like})`);
    }
    if (f.category) conds.push(eq(items.category, f.category));
    if (f.active !== "all") conds.push(eq(items.active, f.active === "1"));
    // Sama dengan isLowStock(): habis (<= 0) atau menipis (<= stok minimum)
    if (f.low === "1") conds.push(sql`(${balanceSql} <= 0 or (${items.minStock} > 0 and ${balanceSql} <= ${items.minStock}))`);
    const rows = await db
      .select({ item: items, balance: balanceSql })
      .from(items)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(items.category), asc(items.name));
    return c.json(rows.map((r) => withLevel({ ...r.item, balance: Number(r.balance) })));
  })
  .get("/items/:id", canReadItems, v("param", uuidParam), async (c) => c.json(await loadItem(c.req.valid("param").id)))
  .post("/items", canManage, v("json", ItemCreate), async (c) => {
    const { openingQty, ...input } = c.req.valid("json");
    const id = await db.transaction(async (tx) => {
      const [created] = await tx.insert(items).values(input).returning();
      await audit(c, tx, { action: "item.create", entityType: "item", entityId: created!.id, after: created });
      if (openingQty) {
        await recordStockMovements(tx, [{ itemId: created!.id, type: "in", qty: openingQty, refType: "manual", notes: "Stok awal" }], { c });
      }
      return created!.id;
    });
    return c.json(await loadItem(id), 201);
  })
  .patch("/items/:id", canManage, v("param", uuidParam), v("json", ItemPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(items).where(eq(items.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Barang tidak ditemukan" });
      if (input.isSerialized && !before.isSerialized) {
        const [frac] = await tx
          .select({ n: count() })
          .from(stockMovements)
          .where(and(eq(stockMovements.itemId, id), sql`${stockMovements.qty} <> trunc(${stockMovements.qty})`));
        if (frac && frac.n > 0) throw new HTTPException(400, { message: "Barang sudah punya mutasi pecahan; tidak bisa dijadikan berserial" });
      }
      const [updated] = await tx.update(items).set(input).where(eq(items.id, id)).returning();
      await audit(c, tx, { action: "item.update", entityType: "item", entityId: id, before, after: updated });
    });
    return c.json(await loadItem(id));
  })
  .delete("/items/:id", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.delete(items).where(eq(items.id, id)).returning();
      if (!before) throw new HTTPException(404, { message: "Barang tidak ditemukan" });
      await audit(c, tx, { action: "item.delete", entityType: "item", entityId: id, before });
    });
    return c.body(null, 204);
  })

  // ----- Mutasi stok -----
  .get("/movements", canManage, v("query", MovementListQuery), async (c) => {
    const f = c.req.valid("query");
    const conds: SQL[] = [];
    if (f.itemId) conds.push(eq(stockMovements.itemId, f.itemId));
    if (f.type) conds.push(eq(stockMovements.type, f.type));
    if (f.staffId) conds.push(eq(stockMovements.staffId, f.staffId));
    if (f.customerId) conds.push(eq(stockMovements.customerId, f.customerId));
    if (f.refType) conds.push(eq(stockMovements.refType, f.refType));
    if (f.refId) conds.push(eq(stockMovements.refId, f.refId));
    if (f.from) conds.push(gte(stockMovements.movedAt, new Date(`${f.from}T00:00:00+07:00`)));
    if (f.to) conds.push(lte(stockMovements.movedAt, new Date(`${f.to}T23:59:59.999+07:00`)));
    const where = conds.length ? and(...conds) : undefined;

    const [[total], rows] = await Promise.all([
      db.select({ n: count() }).from(stockMovements).where(where),
      db
        .select({
          id: stockMovements.id,
          itemId: stockMovements.itemId,
          itemName: items.name,
          itemUnit: items.unit,
          itemSku: items.sku,
          type: stockMovements.type,
          qty: stockMovements.qty,
          refType: stockMovements.refType,
          refId: stockMovements.refId,
          refCode: sql<string | null>`case ${stockMovements.refType}
            when 'work_order' then (select w.code from work_orders w where w.id = ${stockMovements.refId})
            when 'purchase' then (select p.code from purchase_requests p where p.id = ${stockMovements.refId})
            end`,
          staffId: stockMovements.staffId,
          staffName: staff.name,
          customerId: stockMovements.customerId,
          customerCode: customers.code,
          customerName: customers.name,
          supplierId: stockMovements.supplierId,
          supplierName: suppliers.name,
          movedAt: stockMovements.movedAt,
          notes: stockMovements.notes,
          createdByName: userTable.name,
          /** Saldo barang setelah mutasi ini (urut waktu mutasi). */
          balanceAfter: sql<number>`(select coalesce(sum(case m2.type when 'out' then -m2.qty else m2.qty end), 0)::float8
            from stock_movements m2 where m2.item_id = ${stockMovements.itemId}
            and (m2.moved_at, m2.id) <= (${stockMovements.movedAt}, ${stockMovements.id}))`,
        })
        .from(stockMovements)
        .innerJoin(items, eq(items.id, stockMovements.itemId))
        .leftJoin(staff, eq(staff.id, stockMovements.staffId))
        .leftJoin(customers, eq(customers.id, stockMovements.customerId))
        .leftJoin(suppliers, eq(suppliers.id, stockMovements.supplierId))
        .leftJoin(userTable, eq(userTable.id, stockMovements.createdBy))
        .where(where)
        .orderBy(desc(stockMovements.movedAt), desc(stockMovements.id))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
    ]);
    return c.json({
      items: rows.map((r) => ({ ...r, balanceAfter: Number(r.balanceAfter) })),
      total: total?.n ?? 0,
      page: f.page,
      pageSize: f.pageSize,
    });
  })
  .post("/movements", canManage, v("json", MovementInput), async (c) => {
    const { workOrderId, movedOn, ...m } = c.req.valid("json");
    const rows = await db.transaction(async (tx) => {
      if (workOrderId) {
        const [wo] = await tx.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.id, workOrderId));
        if (!wo) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
      }
      return recordStockMovements(
        tx,
        [
          {
            ...m,
            refType: workOrderId ? "work_order" : "manual",
            refId: workOrderId ?? null,
            movedAt: movedAtFrom(movedOn),
          },
        ],
        { c },
      );
    });
    const row = rows[0]!;
    const balance = (await stockBalances(db, [row.itemId])).get(row.itemId) ?? 0;
    return c.json({ ...row, balance }, 201);
  })

  /**
   * Barang yang dibawa pegawai (keluar ke dia dikurangi yang dikembalikan) + riwayat terakhir.
   * Bawaan: pegawai yang login. Admin boleh melihat pegawai lain lewat ?staffId=.
   */
  .get("/my-items", v("query", z.object({ staffId: z.uuid().optional() })), async (c) => {
    const user = c.get("user");
    const { staffId: wanted } = c.req.valid("query");
    if (wanted && wanted !== user.staffId && !hasRole(user, ["admin"])) {
      throw new HTTPException(403, { message: "Anda hanya bisa melihat barang milik sendiri" });
    }
    const staffId = wanted ?? user.staffId;
    if (!staffId) return c.json({ staffId: null, items: [], movements: [] });

    const [summary, movements] = await Promise.all([
      db
        .select({
          itemId: items.id,
          name: items.name,
          sku: items.sku,
          unit: items.unit,
          category: items.category,
          issued: sql<number>`coalesce(sum(${stockMovements.qty}) filter (where ${stockMovements.type} = 'out'), 0)::float8`,
          returned: sql<number>`coalesce(sum(${stockMovements.qty}) filter (where ${stockMovements.type} = 'return'), 0)::float8`,
          lastMovedAt: sql<string>`max(${stockMovements.movedAt})`.mapWith(stockMovements.movedAt),
        })
        .from(stockMovements)
        .innerJoin(items, eq(items.id, stockMovements.itemId))
        .where(and(eq(stockMovements.staffId, staffId), inArray(stockMovements.type, ["out", "return"])))
        .groupBy(items.id)
        .orderBy(asc(items.name)),
      db
        .select({
          id: stockMovements.id,
          itemId: stockMovements.itemId,
          itemName: items.name,
          itemUnit: items.unit,
          type: stockMovements.type,
          qty: stockMovements.qty,
          refType: stockMovements.refType,
          refCode: sql<string | null>`case when ${stockMovements.refType} = 'work_order'
            then (select w.code from work_orders w where w.id = ${stockMovements.refId}) end`,
          customerCode: customers.code,
          customerName: customers.name,
          movedAt: stockMovements.movedAt,
          notes: stockMovements.notes,
        })
        .from(stockMovements)
        .innerJoin(items, eq(items.id, stockMovements.itemId))
        .leftJoin(customers, eq(customers.id, stockMovements.customerId))
        .where(eq(stockMovements.staffId, staffId))
        .orderBy(desc(stockMovements.movedAt), desc(stockMovements.id))
        .limit(50),
    ]);
    return c.json({
      staffId,
      items: summary.map((s) => ({ ...s, outstanding: Math.round((Number(s.issued) - Number(s.returned)) * 1000) / 1000 })),
      movements,
    });
  })

  // ----- Supplier -----
  .get("/suppliers", canManage, async (c) => {
    const rows = await db
      .select({
        supplier: suppliers,
        purchaseCount: sql<number>`(select count(*)::int from purchase_requests p where p.supplier_id = suppliers.id)`,
      })
      .from(suppliers)
      .orderBy(asc(suppliers.name));
    return c.json(rows.map((r) => ({ ...r.supplier, url: safeExternalUrl(r.supplier.url), purchaseCount: r.purchaseCount })));
  })
  .post("/suppliers", canManage, v("json", SupplierInput), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(suppliers).values(input).returning();
      await audit(c, tx, { action: "supplier.create", entityType: "supplier", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })
  .patch("/suppliers/:id", canManage, v("param", uuidParam), v("json", SupplierInput.partial()), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(suppliers).where(eq(suppliers.id, id));
      if (!before) throw new HTTPException(404, { message: "Supplier tidak ditemukan" });
      const [updated] = await tx.update(suppliers).set(input).where(eq(suppliers.id, id)).returning();
      await audit(c, tx, { action: "supplier.update", entityType: "supplier", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })
  .delete("/suppliers/:id", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.delete(suppliers).where(eq(suppliers.id, id)).returning();
      if (!before) throw new HTTPException(404, { message: "Supplier tidak ditemukan" });
      await audit(c, tx, { action: "supplier.delete", entityType: "supplier", entityId: id, before });
    });
    return c.body(null, 204);
  })

  // ----- RAB / pembelian -----
  .get(
    "/purchase-requests",
    canManage,
    v("query", z.object({ status: z.enum(PURCHASE_REQUEST_STATUSES).optional(), q: z.string().trim().max(100).optional() })),
    async (c) => {
      const f = c.req.valid("query");
      const conds: SQL[] = [];
      if (f.status) conds.push(eq(purchaseRequests.status, f.status));
      if (f.q) {
        const like = `%${escapeLikePattern(f.q)}%`;
        conds.push(sql`(${purchaseRequests.code} ilike ${like} or ${purchaseRequests.title} ilike ${like})`);
      }
      const rows = await db
        .select({
          id: purchaseRequests.id,
          code: purchaseRequests.code,
          title: purchaseRequests.title,
          status: purchaseRequests.status,
          supplierId: purchaseRequests.supplierId,
          supplierName: suppliers.name,
          createdAt: purchaseRequests.createdAt,
          updatedAt: purchaseRequests.updatedAt,
          approvedAt: purchaseRequests.approvedAt,
          receivedAt: purchaseRequests.receivedAt,
          lineCount: sql<number>`(select count(*)::int from purchase_request_lines l where l.purchase_request_id = ${purchaseRequests.id})`,
          total: sql<number>`(select coalesce(round(sum(l.qty * l.unit_price)), 0)::float8 from purchase_request_lines l
            where l.purchase_request_id = ${purchaseRequests.id})`,
          qtyOrdered: sql<number>`(select coalesce(sum(l.qty), 0)::float8 from purchase_request_lines l where l.purchase_request_id = ${purchaseRequests.id})`,
          qtyReceived: sql<number>`(select coalesce(sum(l.received_qty), 0)::float8 from purchase_request_lines l where l.purchase_request_id = ${purchaseRequests.id})`,
        })
        .from(purchaseRequests)
        .leftJoin(suppliers, eq(suppliers.id, purchaseRequests.supplierId))
        .where(conds.length ? and(...conds) : undefined)
        .orderBy(desc(purchaseRequests.createdAt))
        .limit(200);
      return c.json(rows.map((r) => ({ ...r, total: Number(r.total), qtyOrdered: Number(r.qtyOrdered), qtyReceived: Number(r.qtyReceived) })));
    },
  )
  .get("/purchase-requests/:id", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const pr = await loadPurchaseRequest(id);
    const history = await auditHistory(db, "purchase_request", id);
    return c.json({ ...pr, history, approval: approvalInfo(c.get("user"), pr.total, await loadApprovalLimit()) });
  })
  .post("/purchase-requests", canManage, v("json", PurchaseRequestInput), async (c) => {
    const { lines, ...input } = c.req.valid("json");
    const today = todayLocal();
    const id = await db.transaction(async (tx) => {
      const resolved = await resolvePurchaseLines(tx, lines);
      const seq = await nextCounterValue(tx, `RAB-${purchaseCounterPeriod(today)}`);
      const code = formatPurchaseRequestCode(today, seq);
      const [created] = await tx
        .insert(purchaseRequests)
        .values({ ...input, code, status: "draft", requestedBy: c.get("user").id })
        .returning();
      await tx.insert(purchaseRequestLines).values(resolved.map((l) => ({ ...l, purchaseRequestId: created!.id })));
      await audit(c, tx, {
        action: "purchase_request.create",
        entityType: "purchase_request",
        entityId: created!.id,
        after: { ...created, lines: resolved, total: purchaseRequestTotal(resolved) },
      });
      return created!.id;
    });
    return c.json(await loadPurchaseRequest(id), 201);
  })
  .patch(
    "/purchase-requests/:id",
    canManage,
    v("param", uuidParam),
    v("json", PurchaseRequestInput.partial().refine((p) => Object.keys(p).length > 0, "Tidak ada perubahan")),
    async (c) => {
      const { id } = c.req.valid("param");
      const { lines, ...input } = c.req.valid("json");
      await db.transaction(async (tx) => {
        const [before] = await tx.select().from(purchaseRequests).where(eq(purchaseRequests.id, id)).for("update");
        if (!before) throw new HTTPException(404, { message: "RAB tidak ditemukan" });
        if (!isPurchaseRequestEditable(before.status)) {
          throw new HTTPException(409, { message: "RAB hanya bisa diubah selama masih draft" });
        }
        const resolved = lines ? await resolvePurchaseLines(tx, lines) : undefined;
        if (Object.keys(input).length) await tx.update(purchaseRequests).set(input).where(eq(purchaseRequests.id, id));
        else await tx.update(purchaseRequests).set({ updatedAt: new Date() }).where(eq(purchaseRequests.id, id));
        if (resolved) {
          await tx.delete(purchaseRequestLines).where(eq(purchaseRequestLines.purchaseRequestId, id));
          await tx.insert(purchaseRequestLines).values(resolved.map((l) => ({ ...l, purchaseRequestId: id })));
        }
        await audit(c, tx, {
          action: "purchase_request.update",
          entityType: "purchase_request",
          entityId: id,
          before,
          after: { ...input, ...(resolved ? { lines: resolved, total: purchaseRequestTotal(resolved) } : {}) },
        });
      });
      return c.json(await loadPurchaseRequest(id));
    },
  )
  .post("/purchase-requests/:id/status", canManage, v("param", uuidParam), v("json", PurchaseStatusInput), async (c) => {
    const { id } = c.req.valid("param");
    const { status, reason } = c.req.valid("json");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(purchaseRequests).where(eq(purchaseRequests.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "RAB tidak ditemukan" });
      if (status === "approved" && !isSuper(user)) {
        // Admin hanya boleh menyetujui RAB di bawah batas dari owner; total dihitung server dari baris RAB (bukan dari klien)
        const lines = await tx.select().from(purchaseRequestLines).where(eq(purchaseRequestLines.purchaseRequestId, id));
        const decision = purchaseApprovalDecision(user.roles, purchaseRequestTotal(lines), await loadApprovalLimit(tx));
        if (!decision.allowed) throw new HTTPException(403, { message: decision.message });
      }
      rule(() => assertPurchaseTransition(before.status, status));
      const patch: Partial<PurchaseRequestRow> = { status };
      if (status === "approved") Object.assign(patch, { approvedBy: user.id, approvedAt: new Date() });
      if (status === "draft") Object.assign(patch, { approvedBy: null, approvedAt: null });
      if (status === "cancelled") patch.cancelReason = reason ?? null;
      await tx.update(purchaseRequests).set(patch).where(eq(purchaseRequests.id, id));
      await audit(c, tx, {
        action: `purchase_request.${status}`,
        entityType: "purchase_request",
        entityId: id,
        before: { status: before.status },
        after: { status, reason: reason ?? null, ...(status === "approved" && !isSuper(user) ? { approvedByAdminUnderLimit: true } : {}) },
      });
    });
    return c.json(await loadPurchaseRequest(id));
  })
  /** Penerimaan barang (boleh bertahap): baris yang terhubung ke master barang menjadi mutasi masuk. */
  .post("/purchase-requests/:id/receive", canManage, v("param", uuidParam), v("json", ReceiveInput), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    await db.transaction(async (tx) => {
      const [pr] = await tx.select().from(purchaseRequests).where(eq(purchaseRequests.id, id)).for("update");
      if (!pr) throw new HTTPException(404, { message: "RAB tidak ditemukan" });
      if (!canReceivePurchase(pr.status)) {
        throw new HTTPException(409, { message: "Barang hanya bisa diterima setelah RAB berstatus Dipesan" });
      }
      const lines = await tx.select().from(purchaseRequestLines).where(eq(purchaseRequestLines.purchaseRequestId, id));
      const receipts = input.lines.filter((l) => l.qty > 0);
      const plan = receipts.length ? rule(() => planPurchaseReceipt(lines, receipts)) : null;

      if (plan) {
        for (const l of plan.lines) {
          await tx.update(purchaseRequestLines).set({ receivedQty: l.receivedQty }).where(eq(purchaseRequestLines.id, l.id));
        }
        const movedAt = movedAtFrom(input.movedOn);
        await recordStockMovements(
          tx,
          plan.lines.flatMap((l) =>
            l.itemId
              ? [
                  {
                    itemId: l.itemId,
                    type: "in" as const,
                    qty: l.qty,
                    refType: "purchase" as const,
                    refId: pr.id,
                    supplierId: pr.supplierId,
                    movedAt,
                    notes: input.notes ?? `Penerimaan ${pr.code}`,
                  },
                ]
              : [],
          ),
          { c },
        );
      }
      const complete = plan?.complete || input.close;
      if (complete) await tx.update(purchaseRequests).set({ status: "received", receivedAt: new Date() }).where(eq(purchaseRequests.id, id));
      await audit(c, tx, {
        action: "purchase_request.receive",
        entityType: "purchase_request",
        entityId: id,
        before: { status: pr.status },
        after: {
          status: complete ? "received" : pr.status,
          received: (plan?.lines ?? []).map((l) => ({ lineId: l.id, qty: l.qty })),
          closed: input.close,
          notes: input.notes ?? null,
        },
      });
    });
    return c.json(await loadPurchaseRequest(id));
  })
  .delete("/purchase-requests/:id", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(purchaseRequests).where(eq(purchaseRequests.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "RAB tidak ditemukan" });
      if (before.status !== "draft") throw new HTTPException(409, { message: "Hanya RAB draft yang bisa dihapus; batalkan RAB lainnya" });
      await tx.delete(purchaseRequests).where(eq(purchaseRequests.id, id));
      await audit(c, tx, { action: "purchase_request.delete", entityType: "purchase_request", entityId: id, before });
    });
    return c.body(null, 204);
  });
