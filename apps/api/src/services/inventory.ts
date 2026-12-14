/**
 * Layanan inventaris yang dipakai ulang modul lain (validasi work order, PSB, tarik ONT).
 *
 * Semua fungsi menerima transaksi pemanggil supaya mutasi stok / perubahan aset ikut batal bila
 * transaksinya gagal, dan menulis audit log di transaksi yang sama. Berikan konteks Hono `c`
 * supaya pelakunya tercatat; tanpa `c` (mis. job worker) pelaku dicatat sebagai "Sistem".
 *
 *   await db.transaction(async (tx) => {
 *     // ... validasi work order ...
 *     await consumeMaterials(tx, { workOrderId: wo.id, lines, staffId: teknisiId, customerId }, { c });
 *     await installOnu(tx, { onuDeviceId, subscriptionId }, { c });
 *   });
 *
 * Pengurangan stok selalu mengunci baris barang (SELECT ... FOR UPDATE, urut id supaya tidak
 * deadlock) lalu memeriksa saldo, jadi dua transaksi paralel tidak bisa membuat saldo minus.
 * Hanya penyesuaian (adjust) yang boleh membuat saldo di bawah nol.
 */
import {
  assertOnuTransition,
  assertReturnWithinOutstanding,
  assertSufficientStock,
  formatAssetCode,
  mergeMaterialLines,
  roundQty,
  todayLocal,
  validateMovement,
  type MaterialLine,
  type OnuStatus,
  type StockMovementType,
} from "@omvi/core";
import { and, asc, desc, eq, inArray, ne, sql, type DbOrTx } from "@omvi/db";
import { auditLogs, items, onuDevices, ontModels, stockMovements, subscriptions, workOrders } from "@omvi/db/schema";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { env } from "../env";
import { audit, redact, type AuditEntry } from "../lib/audit";
import { createSecretBox } from "../lib/secrets";
import type { AuthedEnv } from "../types";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

export interface ServiceOptions {
  /** Konteks request untuk audit log (pelaku, IP). Tanpa ini pelaku dicatat "Sistem". */
  c?: Context<AuthedEnv>;
}

/** Audit di transaksi yang sama; tanpa konteks request dicatat sebagai "Sistem". */
export async function auditInTx(tx: DbOrTx, opts: ServiceOptions, entry: AuditEntry): Promise<void> {
  if (opts.c) return audit(opts.c, tx, entry);
  await tx.insert(auditLogs).values({
    actorUserId: null,
    actorLabel: "Sistem",
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: entry.before === undefined ? null : redact(entry.before),
    after: entry.after === undefined ? null : redact(entry.after),
  });
}

/** Aturan @omvi/core melempar Error biasa -> 400 dengan pesannya. */
function rule<T>(fn: () => T, status: 400 | 409 = 400): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(status, { message: (e as Error).message });
  }
}

const uuidList = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

// ---------------------------------------------------------------------------
// Stok
// ---------------------------------------------------------------------------

export type MovementRefType = "work_order" | "purchase" | "manual" | "migration";

export interface StockMovementInput {
  itemId: string;
  type: StockMovementType;
  qty: number;
  refType?: MovementRefType | null;
  refId?: string | null;
  customerId?: string | null;
  staffId?: string | null;
  supplierId?: string | null;
  movedAt?: Date;
  /** Wajib untuk penyesuaian (alasan). */
  notes?: string | null;
}

export type StockMovementRow = typeof stockMovements.$inferSelect;

/** Saldo terkini per barang (view stock_balances). */
export async function stockBalances(tx: DbOrTx, itemIds: readonly string[]): Promise<Map<string, number>> {
  if (!itemIds.length) return new Map();
  const { rows } = await tx.execute<{ itemId: string; qty: number }>(
    sql`select item_id as "itemId", qty from stock_balances where item_id in (${uuidList(itemIds)})`,
  );
  return new Map(rows.map((r) => [r.itemId, Number(r.qty)]));
}

/**
 * Catat satu atau beberapa mutasi stok secara atomik. Barang keluar tidak boleh membuat saldo
 * minus (409); penyesuaian boleh. Mengembalikan baris mutasi yang dibuat.
 */
export async function recordStockMovements(
  tx: DbOrTx,
  inputs: readonly StockMovementInput[],
  opts: ServiceOptions = {},
): Promise<StockMovementRow[]> {
  if (!inputs.length) return [];
  const itemIds = [...new Set(inputs.map((m) => m.itemId))].sort();
  // Kunci baris barang (urut id) supaya pemeriksaan saldo & insert tidak balapan dengan transaksi lain
  const locked = await tx
    .select({ id: items.id, name: items.name, unit: items.unit, isSerialized: items.isSerialized })
    .from(items)
    .where(inArray(items.id, itemIds))
    .orderBy(asc(items.id))
    .for("update");
  if (locked.length !== itemIds.length) throw new HTTPException(404, { message: "Barang tidak ditemukan" });
  const itemById = new Map(locked.map((i) => [i.id, i]));

  for (const m of inputs) {
    const item = itemById.get(m.itemId)!;
    rule(() => validateMovement({ type: m.type, qty: m.qty, serialized: item.isSerialized, reason: m.notes }));
  }

  const deductions = new Map<string, number>();
  for (const m of inputs) if (m.type === "out") deductions.set(m.itemId, roundQty((deductions.get(m.itemId) ?? 0) + m.qty));
  if (deductions.size) {
    const balances = await stockBalances(tx, [...deductions.keys()]);
    for (const [itemId, needed] of deductions) {
      rule(() => assertSufficientStock(itemById.get(itemId)!, balances.get(itemId) ?? 0, needed), 409);
    }
  }

  await assertReturnsWithinOutstanding(tx, inputs, itemById);

  const createdBy = opts.c?.get("user").id ?? null;
  const rows = await tx
    .insert(stockMovements)
    .values(
      inputs.map((m) => ({
        itemId: m.itemId,
        type: m.type,
        qty: m.qty,
        refType: m.refType ?? null,
        refId: m.refId ?? null,
        customerId: m.customerId ?? null,
        staffId: m.staffId ?? null,
        supplierId: m.supplierId ?? null,
        movedAt: m.movedAt ?? new Date(),
        notes: m.notes ?? null,
        createdBy,
      })),
    )
    .returning();
  for (const row of rows) {
    await auditInTx(tx, opts, { action: `stock.${row.type}`, entityType: "item", entityId: row.itemId, after: row });
  }
  return rows;
}

/**
 * Barang kembali dibatasi oleh yang pernah keluar dan belum kembali. Cakupan dipilih dari yang
 * paling spesifik: teknisi, lalu work order, lalu pelanggan. Baris barang dikunci oleh pemanggil
 * (recordStockMovements) sehingga dua pengembalian paralel tidak bisa sama-sama lolos.
 */
async function assertReturnsWithinOutstanding(
  tx: DbOrTx,
  inputs: readonly StockMovementInput[],
  itemById: ReadonlyMap<string, { name: string; unit: string | null }>,
): Promise<void> {
  const wanted = new Map<string, { input: StockMovementInput; qty: number; label: string; scope: ReturnType<typeof sql> }>();
  for (const m of inputs) {
    if (m.type !== "return") continue;
    let key: string;
    let label: string;
    let scope: ReturnType<typeof sql>;
    if (m.staffId) {
      key = `s:${m.staffId}`;
      label = "teknisi ini";
      scope = sql`staff_id = ${m.staffId}::uuid`;
    } else if (m.refType === "work_order" && m.refId) {
      key = `w:${m.refId}`;
      label = "di work order ini";
      scope = sql`ref_type = 'work_order' and ref_id = ${m.refId}::uuid`;
    } else if (m.customerId) {
      key = `c:${m.customerId}`;
      label = "pelanggan ini";
      scope = sql`customer_id = ${m.customerId}::uuid`;
    } else {
      continue;
    }
    const k = `${m.itemId}|${key}`;
    const cur = wanted.get(k);
    wanted.set(k, { input: m, qty: roundQty((cur?.qty ?? 0) + m.qty), label, scope });
  }
  for (const { input, qty, label, scope } of wanted.values()) {
    const { rows } = await tx.execute<{ outstanding: number }>(
      sql`select coalesce(sum(case type when 'out' then qty when 'return' then -qty else 0 end), 0)::float8 as outstanding
          from stock_movements where item_id = ${input.itemId}::uuid and ${scope}`,
    );
    const outstanding = Number(rows[0]?.outstanding ?? 0);
    rule(() => assertReturnWithinOutstanding(itemById.get(input.itemId)!, outstanding, qty, label), 409);
  }
}

export interface WorkOrderMaterialsInput {
  workOrderId: string;
  lines: readonly MaterialLine[];
  /** Teknisi yang memakai / mengembalikan barang. */
  staffId?: string | null;
  customerId?: string | null;
  notes?: string | null;
  movedAt?: Date;
}

async function requireWorkOrder(tx: DbOrTx, id: string): Promise<{ id: string; code: string }> {
  const [wo] = await tx.select({ id: workOrders.id, code: workOrders.code }).from(workOrders).where(eq(workOrders.id, id));
  if (!wo) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
  return wo;
}

/**
 * Potong stok material yang dipakai di work order (mutasi "keluar", ref work_order).
 * Baris dengan barang sama digabung; seluruhnya gagal (409) bila salah satu stok tidak cukup.
 */
export async function consumeMaterials(tx: DbOrTx, input: WorkOrderMaterialsInput, opts: ServiceOptions = {}): Promise<StockMovementRow[]> {
  return workOrderMovements(tx, "out", input, opts);
}

/** Material sisa dari work order kembali ke gudang (mutasi "kembali", ref work_order). */
export async function returnMaterials(tx: DbOrTx, input: WorkOrderMaterialsInput, opts: ServiceOptions = {}): Promise<StockMovementRow[]> {
  return workOrderMovements(tx, "return", input, opts);
}

async function workOrderMovements(
  tx: DbOrTx,
  type: "out" | "return",
  input: WorkOrderMaterialsInput,
  opts: ServiceOptions,
): Promise<StockMovementRow[]> {
  const wo = await requireWorkOrder(tx, input.workOrderId);
  const lines = mergeMaterialLines(input.lines);
  return recordStockMovements(
    tx,
    lines.map((l) => ({
      itemId: l.itemId,
      type,
      qty: l.qty,
      refType: "work_order" as const,
      refId: wo.id,
      staffId: input.staffId ?? null,
      customerId: input.customerId ?? null,
      movedAt: input.movedAt,
      notes: input.notes ?? `${type === "out" ? "Dipakai di" : "Sisa dari"} ${wo.code}`,
    })),
    opts,
  );
}

// ---------------------------------------------------------------------------
// Aset ONT
// ---------------------------------------------------------------------------

export type OnuDeviceRow = typeof onuDevices.$inferSelect;

/**
 * Terbitkan kode aset berikutnya untuk model ONT (PREFIX-NNN). Counter dinaikkan dengan
 * UPDATE ... RETURNING: baris model terkunci sampai transaksi selesai, jadi registrasi paralel
 * tidak pernah mendapat kode yang sama. Kode yang kebetulan sudah dipakai (data lama) dilewati.
 */
export async function allocateAssetCode(tx: DbOrTx, modelId: string): Promise<string> {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const [model] = await tx
      .update(ontModels)
      .set({ lastNumber: sql`${ontModels.lastNumber} + 1` })
      .where(eq(ontModels.id, modelId))
      .returning({ prefix: ontModels.prefix, lastNumber: ontModels.lastNumber });
    if (!model) throw new HTTPException(404, { message: "Model ONT tidak ditemukan" });
    const code = formatAssetCode(model.prefix, model.lastNumber);
    const [taken] = await tx.select({ id: onuDevices.id }).from(onuDevices).where(eq(onuDevices.assetCode, code));
    if (!taken) return code;
  }
  throw new HTTPException(409, { message: "Tidak menemukan kode aset kosong untuk model ini" });
}

export interface NewOnuDevice {
  /** Sudah dinormalisasi & divalidasi (parseGponSn). */
  gponSn: string;
  superadminUser?: string | null;
  superadminPassword?: string | null;
  receivedAt?: string | null;
  notes?: string | null;
}

/** Daftarkan ONT baru (status stok) dengan kode aset otomatis. SN yang sudah terdaftar -> 409. */
export async function registerOnuDevices(
  tx: DbOrTx,
  input: { modelId: string; devices: readonly NewOnuDevice[] },
  opts: ServiceOptions = {},
): Promise<OnuDeviceRow[]> {
  if (!input.devices.length) return [];
  const sns = input.devices.map((d) => d.gponSn);
  const existing = await tx.select({ gponSn: onuDevices.gponSn }).from(onuDevices).where(inArray(onuDevices.gponSn, sns));
  if (existing.length) {
    throw new HTTPException(409, { message: `SN ONT sudah terdaftar: ${existing.map((e) => e.gponSn).join(", ")}` });
  }
  const created: OnuDeviceRow[] = [];
  for (const d of input.devices) {
    const assetCode = await allocateAssetCode(tx, input.modelId);
    const [row] = await tx
      .insert(onuDevices)
      .values({
        assetCode,
        modelId: input.modelId,
        gponSn: d.gponSn,
        superadminUserEnc: d.superadminUser ? box.encrypt(d.superadminUser) : null,
        superadminPassEnc: d.superadminPassword ? box.encrypt(d.superadminPassword) : null,
        status: "stock",
        receivedAt: d.receivedAt ?? todayLocal(),
        notes: d.notes ?? null,
      })
      .returning();
    await auditInTx(tx, opts, { action: "onu_device.create", entityType: "onu_device", entityId: row!.id, after: row });
    created.push(row!);
  }
  return created;
}

async function lockOnu(tx: DbOrTx, onuDeviceId: string): Promise<OnuDeviceRow> {
  const [device] = await tx.select().from(onuDevices).where(eq(onuDevices.id, onuDeviceId)).for("update");
  if (!device) throw new HTTPException(404, { message: "ONT tidak ditemukan" });
  return device;
}

/**
 * Pasang ONT (status stok) ke layanan pelanggan: status -> terpasang, subscriptions.onuDeviceId
 * diisi. Layanan harus masih hidup dan belum memakai ONT lain.
 */
export async function installOnu(
  tx: DbOrTx,
  input: { onuDeviceId: string; subscriptionId: string; issuedAt?: string | null; note?: string | null },
  opts: ServiceOptions = {},
): Promise<OnuDeviceRow> {
  const device = await lockOnu(tx, input.onuDeviceId);
  rule(() => assertOnuTransition({ from: device.status, to: "installed", subscriptionId: input.subscriptionId }));

  const [sub] = await tx
    .select({ id: subscriptions.id, status: subscriptions.status, onuDeviceId: subscriptions.onuDeviceId, customerId: subscriptions.customerId })
    .from(subscriptions)
    .where(eq(subscriptions.id, input.subscriptionId))
    .for("update");
  if (!sub) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  if (sub.status === "terminated") throw new HTTPException(400, { message: "Layanan sudah berhenti" });
  if (sub.onuDeviceId && sub.onuDeviceId !== device.id) {
    throw new HTTPException(409, { message: "Layanan ini masih memakai ONT lain; tarik ONT lama terlebih dahulu" });
  }
  const [other] = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.onuDeviceId, device.id), ne(subscriptions.id, sub.id), ne(subscriptions.status, "terminated")));
  if (other) throw new HTTPException(409, { message: "ONT ini masih tercatat di layanan lain" });

  // Lepas tautan lama di layanan yang sudah berhenti supaya satu ONT hanya terhubung ke satu layanan
  await tx.update(subscriptions).set({ onuDeviceId: null }).where(and(eq(subscriptions.onuDeviceId, device.id), ne(subscriptions.id, sub.id)));
  await tx.update(subscriptions).set({ onuDeviceId: device.id }).where(eq(subscriptions.id, sub.id));
  const [updated] = await tx
    .update(onuDevices)
    .set({ status: "installed", issuedAt: input.issuedAt ?? todayLocal() })
    .where(eq(onuDevices.id, device.id))
    .returning();

  await auditInTx(tx, opts, {
    action: "onu_device.install",
    entityType: "onu_device",
    entityId: device.id,
    before: { status: device.status },
    after: { status: "installed", subscriptionId: sub.id, customerId: sub.customerId, note: input.note ?? null },
  });
  await auditInTx(tx, opts, {
    action: "subscription.onu_install",
    entityType: "subscription",
    entityId: sub.id,
    before: { onuDeviceId: sub.onuDeviceId },
    after: { onuDeviceId: device.id, assetCode: device.assetCode, gponSn: device.gponSn },
  });
  return updated!;
}

export type OnuReleaseStatus = Extract<OnuStatus, "returned" | "faulty" | "lost">;

/**
 * Lepas ONT terpasang dari layanannya (tarik/dismantle, rusak, hilang). Bisa memakai id ONT atau
 * id layanan. Hasil QC lama dikosongkan: ONT tarikan wajib di-QC ulang sebelum kembali ke stok.
 */
export async function releaseOnu(
  tx: DbOrTx,
  input: { onuDeviceId?: string | null; subscriptionId?: string | null; status?: OnuReleaseStatus; note?: string | null },
  opts: ServiceOptions = {},
): Promise<OnuDeviceRow> {
  let onuDeviceId = input.onuDeviceId ?? null;
  if (!onuDeviceId && input.subscriptionId) {
    const [sub] = await tx.select({ onuDeviceId: subscriptions.onuDeviceId }).from(subscriptions).where(eq(subscriptions.id, input.subscriptionId));
    if (!sub) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
    onuDeviceId = sub.onuDeviceId;
  }
  if (!onuDeviceId) throw new HTTPException(400, { message: "Layanan ini tidak memakai ONT" });

  const device = await lockOnu(tx, onuDeviceId);
  const to = input.status ?? "returned";
  if (device.status !== "installed") throw new HTTPException(400, { message: "ONT tidak sedang terpasang" });
  rule(() => assertOnuTransition({ from: device.status, to }));

  const released = await tx
    .update(subscriptions)
    .set({ onuDeviceId: null })
    .where(eq(subscriptions.onuDeviceId, device.id))
    .returning({ id: subscriptions.id, customerId: subscriptions.customerId });
  const [updated] = await tx
    .update(onuDevices)
    .set({ status: to, qcStaffId: null, qcAt: null, qcLabel: null, qcNote: null })
    .where(eq(onuDevices.id, device.id))
    .returning();

  await auditInTx(tx, opts, {
    action: "onu_device.release",
    entityType: "onu_device",
    entityId: device.id,
    before: { status: device.status, subscriptionIds: released.map((s) => s.id) },
    after: { status: to, note: input.note ?? null },
  });
  for (const s of released) {
    await auditInTx(tx, opts, {
      action: "subscription.onu_release",
      entityType: "subscription",
      entityId: s.id,
      before: { onuDeviceId: device.id, assetCode: device.assetCode, gponSn: device.gponSn },
      after: { onuDeviceId: null, onuStatus: to },
    });
  }
  return updated!;
}

/**
 * Ubah status ONT selain pasang/lepas (stok -> rusak/hilang, ditarik -> stok/rusak,
 * rusak -> stok/hilang). Pasang & lepas memakai installOnu / releaseOnu.
 */
export async function changeOnuStatus(
  tx: DbOrTx,
  input: { onuDeviceId: string; status: OnuStatus; note?: string | null; qc?: { staffId: string; label?: string | null; note?: string | null } | null },
  opts: ServiceOptions = {},
): Promise<OnuDeviceRow> {
  const device = await lockOnu(tx, input.onuDeviceId);
  if (input.status === "installed") throw new HTTPException(400, { message: "Pasang ONT lewat pilihan layanan pelanggan" });
  if (device.status === "installed") {
    return releaseOnu(tx, { onuDeviceId: device.id, status: input.status as OnuReleaseStatus, note: input.note }, opts);
  }
  const qcStaffId = input.qc?.staffId ?? device.qcStaffId;
  rule(() => assertOnuTransition({ from: device.status, to: input.status, qcStaffId }));

  const qc = input.qc ? { qcStaffId: input.qc.staffId, qcAt: new Date(), qcLabel: input.qc.label ?? null, qcNote: input.qc.note ?? null } : {};
  const [updated] = await tx
    .update(onuDevices)
    .set({ status: input.status, ...qc })
    .where(eq(onuDevices.id, device.id))
    .returning();
  await auditInTx(tx, opts, {
    action: "onu_device.status",
    entityType: "onu_device",
    entityId: device.id,
    before: { status: device.status },
    after: { status: input.status, note: input.note ?? null, ...(input.qc ? { qc: input.qc } : {}) },
  });
  return updated!;
}

// ---------------------------------------------------------------------------
// Riwayat
// ---------------------------------------------------------------------------

/** Buang kolom rahasia (…Enc) dari snapshot audit sebelum dikirim ke klien. */
export function sanitizeAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeAuditValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !k.endsWith("Enc"))
        .map(([k, x]) => [k, sanitizeAuditValue(x)]),
    );
  }
  return value;
}

/** Riwayat perubahan satu entitas dari audit log (terbaru dulu). */
export async function auditHistory(tx: DbOrTx, entityType: string, entityId: string, limit = 100) {
  const rows = await tx
    .select({
      id: auditLogs.id,
      at: auditLogs.at,
      actorLabel: auditLogs.actorLabel,
      action: auditLogs.action,
      before: auditLogs.before,
      after: auditLogs.after,
    })
    .from(auditLogs)
    .where(and(eq(auditLogs.entityType, entityType), eq(auditLogs.entityId, entityId)))
    .orderBy(desc(auditLogs.at), desc(auditLogs.id))
    .limit(limit);
  return rows.map((r) => ({ ...r, before: sanitizeAuditValue(r.before), after: sanitizeAuditValue(r.after) }));
}

/** Baca kredensial superadmin (hanya untuk endpoint "Lihat kredensial" yang diaudit). */
export function decryptOnuCredentials(device: Pick<OnuDeviceRow, "superadminUserEnc" | "superadminPassEnc">) {
  return {
    superadminUser: device.superadminUserEnc ? box.decrypt(device.superadminUserEnc) : null,
    superadminPassword: device.superadminPassEnc ? box.decrypt(device.superadminPassEnc) : null,
  };
}

/** Enkripsi kredensial untuk PATCH: undefined = tidak diubah, null/"" = dihapus. */
export function encryptCredential(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  return v === null || v === "" ? null : box.encrypt(v);
}
