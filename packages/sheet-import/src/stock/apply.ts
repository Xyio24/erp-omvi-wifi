/**
 * Tulis inventaris (STOCK BARANG) ke database dalam SATU transaksi. Dry-run menjalankan semua perintah
 * lalu di-rollback.
 *
 *   Bank             → ont_models (dibuat bila belum ada; counter lastNumber hanya pernah dinaikkan)
 *   MASTER/INPUT ONT → onu_devices. SN yang sudah ada (mis. dibuat migrasi pelanggan saat ONU-nya
 *                      terpasang) DIGABUNG, bukan diduplikasi: kode aset sementara MIG-<SN> diganti kode
 *                      aset dari MASTER, isian kosong (superadmin, tanggal, QC, catatan) dilengkapi. ONU yang
 *                      terpasang di layanan aktif tetap berstatus terpasang.
 *   Stock Barang     → items + saldo awal sebagai stock_movements "in" (refType "migration")
 *   Log Barang Keluar→ stock_movements "out" (refType "migration") dengan pelanggan & teknisi bila cocok
 *   RAB Pengadaan    → purchase_requests (draft) + purchase_request_lines
 *
 * Kredensial superadmin ONT hanya disimpan terenkripsi (AES-256-GCM, kunci OMVI_ENCRYPTION_KEY) dan tidak
 * pernah masuk audit log maupun laporan. Idempoten: entitas dicari lewat kuncinya (nama model, SN, nama +
 * merk barang, penanda catatan mutasi, kode RAB); yang sudah ada dilewati kecuali dengan opsi update.
 */
import { parseAssetCode } from "@omvi/core";
import { and, eq, like, ne, sql, type DbOrTx } from "@omvi/db";
import { customers, items, onuDevices, ontModels, purchaseRequestLines, purchaseRequests, stockMovements, subscriptions } from "@omvi/db/schema";
import { DryRunRollback, emptyChanges, type EntityChanges } from "../db-helpers";
import { auditWriter, customerCandidates, staffCandidates } from "../finance-db";
import type { Issues } from "../issues";
import { isConfident, matchName } from "../name-match";
import { matchOntModel, modelKey } from "../ont-models";
import { CLI_WORDING, type Wording } from "../wording";
import { SHEET_ISSUE, type PlannedItem, type PlannedOnt, type StockPlan } from "./extract";

/** Kode purchase request hasil migrasi tab RAB Pengadaan. */
export const RAB_CODE = "MIG-RAB-PENGADAAN";
const OPENING_NOTE = "Saldo awal dari sheet Stock Barang";
const ISSUE_NOTE = `Form ${SHEET_ISSUE}`;

export interface StockApplyOptions {
  update?: boolean;
  dryRun?: boolean;
  /** Enkripsi kredensial superadmin ONT; null = kredensial tidak disimpan. */
  encryptSecret?: ((plain: string) => string) | null;
  /** Waktu saldo awal barang (default: hari ini 00:00 WIB). */
  openingAt?: Date;
  /** Teks pesan (bawaan CLI). */
  wording?: Wording;
}

export interface StockApplyResult {
  dryRun: boolean;
  blocked: boolean;
  models: EntityChanges;
  counters: { model: string; from: number; to: number }[];
  onts: EntityChanges;
  /** SN yang sudah ada di database (mis. dari migrasi pelanggan) dan digabung dengan data stok. */
  merged: string[];
  temporaryAssetCodes: number;
  /** ONT yang kredensial superadmin-nya disimpan (terenkripsi) pada migrasi ini. */
  credentialsStored: number;
  /** ONT dengan kredensial di sheet yang tidak disimpan (kunci enkripsi tidak ada). */
  credentialsSkipped: number;
  items: EntityChanges;
  openings: EntityChanges;
  issueMovements: EntityChanges;
  issueCustomerCode: string | null;
  issueStaffMatched: boolean;
  purchaseRequest: { code: string; status: "created" | "updated" | "skipped"; lines: number } | null;
  negativeBalances: string[];
}

export async function applyStock(db: DbOrTx, plan: StockPlan, issues: Issues, options: StockApplyOptions = {}): Promise<StockApplyResult> {
  const dryRun = options.dryRun ?? true;
  try {
    return await db.transaction(async (tx) => {
      const result = await applyStockTx(tx, plan, issues, { ...options, dryRun });
      if (dryRun || result.blocked) throw new DryRunRollback(result);
      return result;
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result as StockApplyResult;
    throw e;
  }
}

interface ModelRow {
  id: string;
  name: string;
  prefix: string;
  lastNumber: number;
  category: string | null;
}

export async function applyStockTx(tx: DbOrTx, plan: StockPlan, issues: Issues, options: StockApplyOptions & { dryRun: boolean }): Promise<StockApplyResult> {
  const update = options.update ?? false;
  const result: StockApplyResult = {
    dryRun: options.dryRun,
    blocked: false,
    models: emptyChanges(),
    counters: [],
    onts: emptyChanges(),
    merged: [],
    temporaryAssetCodes: 0,
    credentialsStored: 0,
    credentialsSkipped: 0,
    items: emptyChanges(),
    openings: emptyChanges(),
    issueMovements: emptyChanges(),
    issueCustomerCode: null,
    issueStaffMatched: false,
    purchaseRequest: null,
    negativeBalances: [],
  };
  const errorsBefore = issues.count("error");
  const audit = auditWriter(tx);

  const models = await applyModels(tx, plan, issues, result, audit);
  await applyOnts(tx, plan, models, issues, result, audit, { update, encrypt: options.encryptSecret ?? null, statusAdvice: (options.wording ?? CLI_WORDING).stockStatusAdvice });
  await applyItems(tx, plan, issues, result, audit, { update, openingAt: options.openingAt ?? startOfTodayWib() });
  await applyIssue(tx, plan, issues, result, audit);
  await applyRab(tx, plan, result, audit, update);

  const negative = await tx.execute<{ name: string; qty: number }>(
    sql`select i.name, b.qty from stock_balances b join items i on i.id = b.item_id where b.qty < 0 order by i.name`,
  );
  for (const n of negative.rows) {
    result.negativeBalances.push(n.name);
    issues.warn("", `Saldo stok "${n.name}" menjadi negatif (${n.qty}) setelah migrasi; periksa Jumlah di Stock Barang`);
  }
  result.blocked = issues.count("error") > errorsBefore;
  return result;
}

function startOfTodayWib(): Date {
  const wib = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  return new Date(`${wib}T00:00:00+07:00`);
}

// ---------------------------------------------------------------------------
// Model ONT & counter kode aset

async function applyModels(tx: DbOrTx, plan: StockPlan, issues: Issues, result: StockApplyResult, audit: ReturnType<typeof auditWriter>): Promise<ModelRow[]> {
  const rows: ModelRow[] = await tx
    .select({ id: ontModels.id, name: ontModels.name, prefix: ontModels.prefix, lastNumber: ontModels.lastNumber, category: ontModels.category })
    .from(ontModels);
  for (const m of plan.models) {
    const found = rows.find((r) => modelKey(r.name) === modelKey(m.name)) ?? rows.find((r) => r.prefix.toUpperCase() === m.prefix);
    if (!found) {
      const brand = m.name.split(/\s+/)[0]!.toUpperCase();
      const [created] = await tx
        .insert(ontModels)
        .values({ name: m.name, prefix: m.prefix, brand, category: m.category, lastNumber: m.lastNumber })
        .returning({ id: ontModels.id });
      await audit("ont_model.create", "ont_model", created!.id, { name: m.name, prefix: m.prefix, lastNumber: m.lastNumber });
      rows.push({ id: created!.id, name: m.name, prefix: m.prefix, lastNumber: m.lastNumber, category: m.category });
      result.models.created.push(m.name);
      continue;
    }
    if (found.prefix.toUpperCase() !== m.prefix) issues.warn(m.where, `Prefix ${m.prefix} berbeda dengan prefix model ${found.name} di database (${found.prefix}); dipakai yang di database`);
    if (modelKey(found.name) !== modelKey(m.name)) issues.warn(m.where, `Prefix ${m.prefix} di database milik model "${found.name}", bukan "${m.name}"`);
    const changed = await bumpCounter(tx, found, m.lastNumber, result, audit);
    if (!found.category && m.category) {
      await tx.update(ontModels).set({ category: m.category, updatedAt: new Date() }).where(eq(ontModels.id, found.id));
      found.category = m.category;
    }
    (changed ? result.models.updated : result.models.skipped).push(found.name);
  }
  return rows;
}

/** Counter kode aset hanya pernah dinaikkan (tidak boleh tertinggal dari kode yang sudah terpakai). */
async function bumpCounter(tx: DbOrTx, model: ModelRow, to: number, result: StockApplyResult, audit: ReturnType<typeof auditWriter>): Promise<boolean> {
  if (to <= model.lastNumber) return false;
  await tx.update(ontModels).set({ lastNumber: sql`greatest(${ontModels.lastNumber}, ${to})`, updatedAt: new Date() }).where(eq(ontModels.id, model.id));
  await audit("ont_model.update", "ont_model", model.id, { lastNumber: to }, { lastNumber: model.lastNumber });
  const existing = result.counters.find((c) => c.model === model.name);
  if (existing) existing.to = to;
  else result.counters.push({ model: model.name, from: model.lastNumber, to });
  model.lastNumber = to;
  return true;
}

// ---------------------------------------------------------------------------
// ONT

async function applyOnts(
  tx: DbOrTx,
  plan: StockPlan,
  models: ModelRow[],
  issues: Issues,
  result: StockApplyResult,
  audit: ReturnType<typeof auditWriter>,
  opts: { update: boolean; encrypt: ((plain: string) => string) | null; statusAdvice: string },
): Promise<void> {
  const usedCodes = new Set<string>();
  for (const o of plan.onts) {
    const parsed = o.assetCode ? parseAssetCode(o.assetCode) : null;
    const model =
      matchOntModel(o.modelText, models) ?? (parsed ? (models.find((m) => m.prefix.toUpperCase() === parsed.prefix) ?? null) : null);
    if (!model) {
      issues.warn(o.where, `Model "${o.modelText ?? "-"}" tidak dikenali di tabel model ONT; ONT ${o.sn} tidak dimigrasi`);
      continue;
    }
    if (parsed && parsed.prefix !== model.prefix.toUpperCase()) {
      issues.warn(o.where, `Kode aset ${o.assetCode} berprefix ${parsed.prefix}, padahal model ${model.name} berprefix ${model.prefix}`);
    }
    const hasCreds = Boolean(o.superadmin.user || o.superadmin.pass);
    const enc = (v: string | null) => (v && opts.encrypt ? opts.encrypt(v) : null);
    if (hasCreds && !opts.encrypt) result.credentialsSkipped++;

    const [existing] = await tx.select().from(onuDevices).where(eq(onuDevices.gponSn, o.sn));
    if (existing) {
      await mergeOnt(tx, o, existing, model, models, usedCodes, issues, result, audit, { ...opts, hasCreds, enc });
      continue;
    }

    // ----- ONT baru -----
    let assetCode = o.assetCode;
    if (assetCode && (usedCodes.has(assetCode) || (await assetTaken(tx, assetCode)))) {
      issues.warn(o.where, `Kode aset ${assetCode} sudah dipakai ONT lain di database; ONT ${o.sn} memakai kode sementara`);
      assetCode = null;
    }
    const temporary = !assetCode;
    const code = assetCode ?? `MIG-${o.sn}`;
    usedCodes.add(code);
    const credsNow = hasCreds && opts.encrypt !== null;
    const [created] = await tx
      .insert(onuDevices)
      .values({
        assetCode: code,
        modelId: model.id,
        gponSn: o.sn,
        superadminUserEnc: enc(o.superadmin.user),
        superadminPassEnc: enc(o.superadmin.pass),
        status: o.status,
        receivedAt: o.receivedAt,
        issuedAt: o.status === "installed" ? o.issuedAt : null,
        qcLabel: o.qcLabel,
        notes: ontNotes(o, temporary),
      })
      .returning({ id: onuDevices.id });
    if (credsNow) result.credentialsStored++;
    if (temporary) result.temporaryAssetCodes++;
    else await bumpForCode(tx, code, models, result, audit);
    await audit("onu.create", "onu_device", created!.id, { assetCode: code, gponSn: o.sn, model: model.name, status: o.status, hasSuperadmin: credsNow, source: o.where });
    result.onts.created.push(o.sn);
  }
}

async function mergeOnt(
  tx: DbOrTx,
  o: PlannedOnt,
  existing: typeof onuDevices.$inferSelect,
  model: ModelRow,
  models: ModelRow[],
  usedCodes: Set<string>,
  issues: Issues,
  result: StockApplyResult,
  audit: ReturnType<typeof auditWriter>,
  opts: { update: boolean; encrypt: ((plain: string) => string) | null; hasCreds: boolean; enc: (v: string | null) => string | null; statusAdvice: string },
): Promise<void> {
  const patch: Partial<typeof onuDevices.$inferInsert> = {};
  const fill = <K extends "receivedAt" | "issuedAt" | "qcLabel" | "notes">(key: K, value: (typeof onuDevices.$inferInsert)[K] | null) => {
    if (value !== null && value !== undefined && (existing[key] === null || (opts.update && existing[key] !== value))) patch[key] = value;
  };
  usedCodes.add(existing.assetCode);

  // Kode aset: kode sementara dari migrasi pelanggan diganti kode resmi MASTER DB ONT
  if (o.assetCode && existing.assetCode !== o.assetCode) {
    if (existing.assetCode.startsWith("MIG-")) {
      if (usedCodes.has(o.assetCode) || (await assetTaken(tx, o.assetCode))) {
        issues.warn(o.where, `Kode aset ${o.assetCode} sudah dipakai ONT lain; ONT ${o.sn} tetap memakai ${existing.assetCode}`);
      } else {
        patch.assetCode = o.assetCode;
        usedCodes.add(o.assetCode);
      }
    } else {
      issues.warn(o.where, `ONT ${o.sn} di database berkode aset ${existing.assetCode}, di sheet ${o.assetCode}; kode di database tidak diubah`);
    }
  }
  if (existing.modelId !== model.id) issues.warn(o.where, `Model ONT ${o.sn} di database berbeda dengan sheet ("${o.modelText}"); model tidak diubah`);

  // Kredensial: dilengkapi bila kosong, ditimpa hanya dengan --update
  let credsStored = false;
  if (opts.hasCreds && opts.encrypt) {
    const missing = existing.superadminUserEnc === null && existing.superadminPassEnc === null;
    if (missing || opts.update) {
      patch.superadminUserEnc = opts.enc(o.superadmin.user);
      patch.superadminPassEnc = opts.enc(o.superadmin.pass);
      credsStored = true;
    }
  }
  fill("receivedAt", o.receivedAt);
  if (o.status === "installed") fill("issuedAt", o.issuedAt);
  fill("qcLabel", o.qcLabel);
  fill("notes", o.notes);

  // Status: ONU yang terpasang di layanan aktif tetap terpasang
  const [user] = await tx
    .select({ code: customers.code })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .where(and(eq(subscriptions.onuDeviceId, existing.id), ne(subscriptions.status, "terminated")))
    .limit(1);
  if (user) {
    if (o.status !== "installed") {
      issues.warn(o.where, `ONT ${o.sn} terpasang di layanan pelanggan ${user.code}, tetapi status stok "${o.statusText ?? "-"}"; status tetap terpasang`, user.code);
    }
    if (existing.status !== "installed") patch.status = "installed";
  } else if (existing.status !== o.status) {
    if (opts.update) patch.status = o.status;
    else issues.info(o.where, `Status ONT ${o.sn} di database "${existing.status}", di sheet "${o.status}"; tidak diubah (${opts.statusAdvice})`);
  }

  if (!Object.keys(patch).length) {
    result.onts.skipped.push(o.sn);
    return;
  }
  await tx.update(onuDevices).set({ ...patch, updatedAt: new Date() }).where(eq(onuDevices.id, existing.id));
  if (patch.assetCode) await bumpForCode(tx, patch.assetCode, models, result, audit);
  if (credsStored) result.credentialsStored++;
  // Audit tanpa isi kredensial
  const { superadminUserEnc: _u, superadminPassEnc: _p, ...visible } = patch;
  await audit(
    "onu.update",
    "onu_device",
    existing.id,
    { gponSn: o.sn, ...visible, ...(credsStored ? { superadminUpdated: true } : {}), source: o.where },
    { assetCode: existing.assetCode, status: existing.status, hasSuperadmin: existing.superadminUserEnc !== null || existing.superadminPassEnc !== null },
  );
  result.onts.updated.push(o.sn);
  if (existing.assetCode.startsWith("MIG-") || user) result.merged.push(o.sn);
}

async function bumpForCode(tx: DbOrTx, code: string, models: ModelRow[], result: StockApplyResult, audit: ReturnType<typeof auditWriter>): Promise<void> {
  const parsed = parseAssetCode(code);
  const owner = parsed ? models.find((m) => m.prefix.toUpperCase() === parsed.prefix) : undefined;
  if (parsed && owner) await bumpCounter(tx, owner, parsed.sequence, result, audit);
}

async function assetTaken(tx: DbOrTx, code: string): Promise<boolean> {
  const [row] = await tx.select({ id: onuDevices.id }).from(onuDevices).where(eq(onuDevices.assetCode, code)).limit(1);
  return Boolean(row);
}

function ontNotes(o: PlannedOnt, temporary: boolean): string {
  return [
    o.notes,
    `Migrasi ${o.sheet} baris ${o.row}`,
    temporary ? "kode aset sementara (belum tercatat di MASTER DB ONT)" : null,
    o.snValid ? null : "SN tidak berbentuk GPON SN; periksa label perangkat",
  ]
    .filter(Boolean)
    .join("; ");
}

// ---------------------------------------------------------------------------
// Barang & saldo awal

async function applyItems(
  tx: DbOrTx,
  plan: StockPlan,
  issues: Issues,
  result: StockApplyResult,
  audit: ReturnType<typeof auditWriter>,
  opts: { update: boolean; openingAt: Date },
): Promise<void> {
  const all = await tx.select().from(items);
  for (const p of plan.items) {
    const found = all.find((i) => i.name.toLowerCase() === p.name.toLowerCase() && (i.brand ?? "").toLowerCase() === (p.brand ?? "").toLowerCase());
    let itemId: string;
    const sku = p.sku && !all.some((i) => i.sku === p.sku && i.id !== found?.id) ? p.sku : null;
    if (p.sku && !sku) issues.warn(p.where, `Kode barang ${p.sku} sudah dipakai barang lain; tidak diisi`);
    const values = { name: p.name, brand: p.brand, sku, category: p.category, unit: p.unit, notes: p.notes };
    if (found) {
      itemId = found.id;
      if (opts.update) {
        await tx.update(items).set({ ...values, updatedAt: new Date() }).where(eq(items.id, itemId));
        await audit("item.update", "item", itemId, { ...values, source: p.where }, { category: found.category, unit: found.unit, notes: found.notes });
        result.items.updated.push(label(p));
      } else {
        result.items.skipped.push(label(p));
      }
    } else {
      const [created] = await tx.insert(items).values(values).returning();
      itemId = created!.id;
      all.push(created!);
      await audit("item.create", "item", itemId, { ...values, source: p.where });
      result.items.created.push(label(p));
    }

    if (p.qty === null) continue;
    const [opening] = await tx
      .select({ id: stockMovements.id, qty: stockMovements.qty })
      .from(stockMovements)
      .where(and(eq(stockMovements.itemId, itemId), eq(stockMovements.refType, "migration"), eq(stockMovements.type, "in"), like(stockMovements.notes, `${OPENING_NOTE}%`)))
      .limit(1);
    if (opening) {
      if (opts.update && opening.qty !== p.qty) {
        await tx.update(stockMovements).set({ qty: p.qty }).where(eq(stockMovements.id, opening.id));
        await audit("stock_movement.update", "stock_movement", opening.id, { qty: p.qty, source: p.where }, { qty: opening.qty });
        result.openings.updated.push(label(p));
      } else {
        result.openings.skipped.push(label(p));
      }
      continue;
    }
    const [mv] = await tx
      .insert(stockMovements)
      .values({ itemId, type: "in", qty: p.qty, refType: "migration", movedAt: opts.openingAt, notes: `${OPENING_NOTE} baris ${p.row}` })
      .returning({ id: stockMovements.id });
    await audit("stock_movement.create", "stock_movement", mv!.id, { item: label(p), type: "in", qty: p.qty, source: p.where });
    result.openings.created.push(label(p));
  }
}

const label = (p: Pick<PlannedItem, "name" | "brand">) => (p.brand ? `${p.name} (${p.brand})` : p.name);

/** Barang berdasarkan nama saja; null bila tidak ada atau ambigu (nama sama, merk berbeda). */
async function itemByName(tx: DbOrTx, name: string): Promise<{ id: string } | "ambiguous" | null> {
  const rows = await tx.select({ id: items.id }).from(items).where(sql`lower(${items.name}) = ${name.toLowerCase()}`);
  if (rows.length > 1) return "ambiguous";
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Form barang keluar

async function applyIssue(
  tx: DbOrTx,
  plan: StockPlan,
  issues: Issues,
  result: StockApplyResult,
  audit: ReturnType<typeof auditWriter>,
): Promise<void> {
  const form = plan.issue;
  if (!form) return;
  const movedAt = form.movedAt ?? new Date();

  // Pelanggan: ID di form, atau nama yang cocok dengan yakin
  const candidates = await customerCandidates(tx);
  const m = matchName(form.customerName, candidates, form.customerCode ? [form.customerCode] : []);
  let customerId: string | null = null;
  if (isConfident(m)) {
    customerId = m.candidate.id;
    result.issueCustomerCode = m.candidate.code;
  } else if (form.customerName || form.customerCode) {
    issues.warn(form.customerWhere, "Pelanggan di form barang keluar tidak bisa dipastikan; mutasi dicatat tanpa pelanggan");
  }
  const staff = await staffCandidates(tx);
  const s = matchName(form.technician, staff);
  const staffId = isConfident(s) ? s.candidate.id : null;
  result.issueStaffMatched = staffId !== null;
  if (form.technician && !staffId) issues.info(form.dateWhere, `Teknisi "${form.technician}" tidak cocok dengan pegawai; mutasi dicatat tanpa pegawai`);

  for (const line of form.lines) {
    const item = await itemByName(tx, line.itemName);
    if (item === "ambiguous") {
      issues.warn(line.where, `Barang "${line.itemName}" ada beberapa (merk berbeda); stok keluar tidak dicatat`);
      result.issueMovements.skipped.push(line.where);
      continue;
    }
    if (!item) {
      issues.warn(line.where, `Barang "${line.itemName}" tidak ada di Stock Barang; stok keluar tidak dicatat`);
      result.issueMovements.skipped.push(line.where);
      continue;
    }
    const note = `${ISSUE_NOTE} ${line.where}`;
    // Kunci idempotensi = alamat sel (tanpa barang): form ini input aktif, isi sel yang sama bisa berganti barang/jumlah
    const [dup] = await tx
      .select({ id: stockMovements.id, itemId: stockMovements.itemId, qty: stockMovements.qty })
      .from(stockMovements)
      .where(and(eq(stockMovements.type, "out"), eq(stockMovements.refType, "migration"), eq(stockMovements.notes, note)))
      .limit(1);
    if (dup) {
      if (dup.itemId !== item.id || dup.qty !== line.qty) {
        issues.warn(
          line.where,
          `Stok keluar dari sel ini sudah tercatat dengan isi berbeda (jumlah ${dup.qty} di database vs ${line.qty} di sheet${dup.itemId !== item.id ? ", barang juga berbeda" : ""}); tidak diubah. Koreksi lewat penyesuaian stok bila sheet yang benar`,
        );
      }
      result.issueMovements.skipped.push(line.where);
      continue;
    }
    const [mv] = await tx
      .insert(stockMovements)
      .values({ itemId: item.id, type: "out", qty: line.qty, refType: "migration", customerId, staffId, movedAt, notes: note })
      .returning({ id: stockMovements.id });
    await audit("stock_movement.create", "stock_movement", mv!.id, { item: line.itemName, type: "out", qty: line.qty, customer: result.issueCustomerCode, source: line.where });
    result.issueMovements.created.push(line.where);
  }

  // ONT di form: statusnya mengikuti MASTER DB ONT, hanya dicek
  for (const o of form.onts) {
    if (!o.assetCode) continue;
    const [device] = await tx.select({ status: onuDevices.status }).from(onuDevices).where(eq(onuDevices.assetCode, o.assetCode));
    if (!device) issues.warn(o.where, `ONT ${o.assetCode} di form barang keluar tidak ada di database`);
    else if (device.status === "stock") {
      issues.warn(o.where, `ONT ${o.assetCode} di form barang keluar masih berstatus stok (MASTER DB ONT); status tidak diubah. Form belum di-submit?`);
    }
  }
  if (form.lines.length) {
    issues.warn(form.dateWhere, `Isian form ${SHEET_ISSUE} dicatat sebagai stok keluar; pastikan barangnya memang sudah keluar dan belum mengurangi kolom Jumlah`);
  }
}

// ---------------------------------------------------------------------------
// RAB Pengadaan

async function applyRab(tx: DbOrTx, plan: StockPlan, result: StockApplyResult, audit: ReturnType<typeof auditWriter>, update: boolean): Promise<void> {
  const rab = plan.rab;
  if (!rab || !rab.lines.length) return;
  const total = rab.lines.reduce((s, l) => s + Math.round(l.qty * l.unitPrice), 0);
  const notes = `Migrasi tab RAB Pengadaan (${rab.lines.length} baris, total ${total}${rab.sheetTotal !== null ? `, total sheet ${rab.sheetTotal}` : ""})`;
  const [existing] = await tx.select({ id: purchaseRequests.id }).from(purchaseRequests).where(eq(purchaseRequests.code, RAB_CODE));
  if (existing && !update) {
    result.purchaseRequest = { code: RAB_CODE, status: "skipped", lines: rab.lines.length };
    return;
  }
  let prId: string;
  if (existing) {
    prId = existing.id;
    await tx.update(purchaseRequests).set({ notes, updatedAt: new Date() }).where(eq(purchaseRequests.id, prId));
    await tx.delete(purchaseRequestLines).where(eq(purchaseRequestLines.purchaseRequestId, prId));
  } else {
    const [created] = await tx
      .insert(purchaseRequests)
      .values({ code: RAB_CODE, title: "RAB Pengadaan (migrasi spreadsheet)", status: "draft", notes })
      .returning({ id: purchaseRequests.id });
    prId = created!.id;
  }
  const values = [];
  for (const l of rab.lines) {
    const item = await itemByName(tx, l.name);
    values.push({
      purchaseRequestId: prId,
      itemId: item && item !== "ambiguous" ? item.id : null,
      itemName: l.name,
      category: l.category,
      qty: l.qty,
      unit: l.unit,
      unitPrice: l.unitPrice,
      link: l.link,
      notes: [l.brand ? `Merk: ${l.brand}` : null, l.notes, l.linkText && !l.link ? `Produk: ${l.linkText}` : null].filter(Boolean).join("; ") || null,
    });
  }
  await tx.insert(purchaseRequestLines).values(values);
  await audit(existing ? "purchase_request.update" : "purchase_request.create", "purchase_request", prId, {
    code: RAB_CODE,
    status: "draft",
    lines: values.length,
    total,
  });
  result.purchaseRequest = { code: RAB_CODE, status: existing ? "updated" : "created", lines: values.length };
}

