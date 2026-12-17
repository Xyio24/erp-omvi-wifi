/**
 * Validasi work order oleh super admin + semua efek sampingnya (pengganti Apps Script
 * validasiWoRKKeDbRK, validasiWoODPKeDbODP & validasiWorkOrderPSB).
 *
 * Alur: submitted --validate--> validated --(otomatis, setelah semua efek samping berhasil)--> closed.
 * Event "validated" tetap tampil di timeline; WO langsung ditutup supaya tidak menggantung.
 *
 * Semua efek samping database berjalan di SATU transaksi bersama perubahan status (semua atau tidak sama
 * sekali): baris WO dikunci (validasi ganda mustahil), layanan/ONT/stok dikunci oleh layanan masing-masing,
 * dan setiap perubahan tercatat di audit log. Bila ada yang gagal, seluruhnya dibatalkan, WO tetap
 * "Menunggu validasi" dan satu event "Validasi gagal: ..." dicatat di timeline. Percobaan ulang aman:
 * pembayaran memakai idempotency key dari ID WO dan komisi dikunci per WO.
 *
 * Efek per jenis:
 *   psb          layanan Menunggu pasang -> Aktif (tanggal PSB = tanggal pasang), ONT didaftarkan/dipasang,
 *                PON & nomor ONU, redaman, pembayaran pertama (source "psb"), stok material, fee teknisi/AE, foto.
 *   build_rk     RK + 8 port + redaman + foto + stok material.   build_odp  ODP di port RK (atau terusan) + 8 port.
 *   gangguan     redaman setelah perbaikan + stok.               dismantle   layanan Berhenti, ONT ditarik/ditandai, material kembali.
 *   relocate     pindah ke port ODP baru + lokasi baru.          device_swap ONT lama dilepas, ONT baru dipasang.
 *   open_area    hanya stok material (area dibuat manual di menu Topologi).
 * Setelah commit (tidak pernah di dalam transaksi): aksi router lewat enqueueNetworkAction (sync_secret untuk
 * aktivasi/pindah, disable_secret untuk cabut), afterPaymentCommitted, dan pesan AKTIVASI ke pelanggan
 * (mode manual -> teks + link wa.me di hasil).
 *
 * Stok kurang (data stok mungkin belum dimigrasi): pratinjau menampilkan kekurangannya dan validasi ditolak,
 * kecuali validator memilih "Validasi tanpa potong stok" (skipStock + alasan): stok tidak disentuh dan baris
 * materialnya dicatat di event WO untuk dikoreksi kemudian. Stok tidak pernah menjadi minus.
 *
 * ===== Titik perluasan untuk modul lain (mis. tiket helpdesk) =====
 *   registerValidatedHook("gangguan", {
 *     inTransaction: async ({ tx, workOrder, actor, effects }) => { ... },   // di transaksi yang sama; gagal = semua batal
 *     afterCommit:   async ({ workOrder, actor, effects }) => { ... },       // setelah commit; error hanya dicatat
 *   });
 * Kunci jenis WO ("psb", "gangguan", ...) atau "*" untuk semua jenis. Mengembalikan fungsi untuk mencabut hook.
 * Hook inTransaction berjalan setelah semua efek bawaan berhasil dan status menjadi "validated", sebelum WO ditutup.
 */
import {
  DEFAULT_WORK_ORDER_SETTINGS,
  canValidateWorkOrder,
  describeShortages,
  dismantleOnuOutcome,
  firstPaymentTime,
  formatDateId,
  formatRupiah,
  mergeMaterialLines,
  networkActionFor,
  PAYMENT_METHOD_LABELS,
  planFirstPayment,
  planStatusChange,
  resolveInstallDate,
  skippedStockNote,
  stockShortages,
  swapReleaseStatus,
  todayLocal,
  unpaidFirstDueDate,
  validationBlockers,
  WO_SUBMISSION_SCHEMAS,
  WO_TYPE_LABELS,
  woChecklist,
  type LocalDate,
  type PaymentMethod,
  type StockShortage,
  type WoChecklistItem,
  type WoStatus,
  type WoSubmission,
  type WoType,
} from "@omvi/core";
import { and, eq, inArray, sql, type DbOrTx } from "@omvi/db";
import {
  attachments,
  cashAccounts,
  customers,
  items,
  leads,
  odpPorts,
  odps,
  onuDevices,
  packages,
  ponPorts,
  powerReadings,
  rkPorts,
  rks,
  staff,
  subscriptions,
  workOrders,
} from "@omvi/db/schema";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { UPLOAD_FILE_TYPES, isUploadMimeType } from "@omvi/core";
import { db } from "../db";
import { deleteStoredFiles, storage } from "../lib/attachments";
import { auditActor, writeAudit, type AuditActor, type AuditEntry } from "../lib/audit";
import { describeError } from "../lib/errors";
import { billingCycleDays, requireFreePort } from "../routes/customers";
import { getSetting, getSettingOrDefault } from "../routes/settings";
import type { AuthedEnv } from "../types";
import { accrueCommissions } from "./commissions";
import { consumeMaterials, installOnu, registerOnuDevices, releaseOnu, returnMaterials, stockBalances } from "./inventory";
import { enqueueTemplateMessage } from "./messages";
import { enqueueNetworkAction } from "./network-actions";
import { afterPaymentCommitted, recordPayment, type PaymentActor, type RecordPaymentResult } from "./payments";
import { passwordColumnsForActivation } from "./pppoe-shared";
import { createOdpNode, createRkNode } from "./topology";
import { listAssignees, lockWorkOrder, recordWoEvent, woRule, type WorkOrderRow } from "./work-orders";

// ---------------------------------------------------------------------------
// Tipe
// ---------------------------------------------------------------------------

export interface ValidationInput {
  /** Tanggal pemasangan (YYYY-MM-DD) bila berbeda dari hasil kerja teknisi / hari ini. Hanya PSB, pindah alamat & bangun RK/ODP. */
  installDate?: string | null;
  /** "Validasi tanpa potong stok": stok tidak disentuh, baris material dicatat di event WO. Alasan wajib. */
  skipStock?: { reason: string } | null;
}

export interface StockEffectLine {
  itemId: string;
  name: string;
  unit: string | null;
  qty: number;
  /** Saldo gudang saat pratinjau (barang keluar). */
  balance: number | null;
  shortage: number;
}

export interface ValidationEffects {
  installDate: LocalDate | null;
  customer: { id: string; code: string; name: string } | null;
  activation: { psbDate: LocalDate; nextDueDate: LocalDate | null; isFasum: boolean; packageName: string | null } | null;
  payment: {
    amount: number;
    normalAmount: number;
    overridden: boolean;
    method: PaymentMethod;
    accountName: string;
    periodStart: LocalDate | null;
    periodEnd: LocalDate | null;
    code: string | null;
  } | null;
  /** Alasan tidak ada pembayaran yang dicatat (fasum / nominal 0). */
  paymentNote: string | null;
  onu: string[];
  topology: string[];
  powerReadings: number;
  stock: {
    mode: "consume" | "return";
    lines: StockEffectLine[];
    shortages: StockShortage[];
    skipped: boolean;
    reason: string | null;
  } | null;
  fees: { type: string; staffName: string | null; amount: number }[];
  photos: number;
  network: { action: "sync_secret" | "disable_secret"; mode: "dry_run" | "live"; description: string } | null;
  /** Hal yang perlu ditinjau manusia (mis. SN ONT yang dikembalikan tidak cocok). */
  review: string[];
  /** Catatan yang dicatat sebagai event WO (mis. material yang tidak dipotong dari stok). */
  notes: string[];
}

export interface ValidationPreview {
  workOrderId: string;
  code: string;
  type: WoType;
  status: WoStatus;
  checklist: WoChecklistItem[];
  /** true = tombol Validasi boleh ditekan. */
  ready: boolean;
  blockers: string[];
  effects: ValidationEffects | null;
}

export interface AfterCommitReport {
  network: { action: "sync_secret" | "disable_secret"; subscriptionId: string; mode: "dry_run" | "live"; queued: boolean }[];
  activationMessage:
    | { ok: true; mode: "auto" | "manual"; status: string; text: string; waMeLink: string | null; messageId: string }
    | { ok: false; error: string }
    | null;
  hooks: { ok: boolean; error?: string }[];
  /** Pesan WhatsApp lain yang dibuat hook setelah commit (mis. TIKET_SELESAI); ditampilkan seperti pesan aktivasi. */
  messages: ValidationMessageReport[];
}

/** Satu pesan WhatsApp untuk pelanggan yang dibuat hook validasi: teks + wa.me bila harus dikirim manual. */
export type ValidationMessageReport =
  | { ok: true; templateKey: string; label: string; mode: "auto" | "manual"; status: string; text: string; waMeLink: string | null; messageId: string }
  | { ok: false; templateKey: string; label: string; error: string };

/** Hasil opsional hook setelah commit. */
export interface ValidatedHookAfterCommitResult {
  messages?: ValidationMessageReport[];
}

export interface ValidationResult {
  workOrderId: string;
  effects: ValidationEffects;
  afterCommit: AfterCommitReport;
}

export interface ValidatedHookContext {
  tx: DbOrTx;
  workOrder: WorkOrderRow;
  actor: PaymentActor;
  c: Context<AuthedEnv>;
  effects: ValidationEffects;
}

export interface ValidatedHook {
  inTransaction?: (ctx: ValidatedHookContext) => Promise<void>;
  afterCommit?: (ctx: Omit<ValidatedHookContext, "tx">) => Promise<ValidatedHookAfterCommitResult | void>;
}

// ---------------------------------------------------------------------------
// Registri hook
// ---------------------------------------------------------------------------

const hooks: { type: WoType | "*"; hook: ValidatedHook }[] = [];

/** Daftarkan hook untuk WO yang divalidasi. Mengembalikan fungsi pencabut. */
export function registerValidatedHook(type: WoType | "*", hook: ValidatedHook): () => void {
  const entry = { type, hook };
  hooks.push(entry);
  return () => {
    const i = hooks.indexOf(entry);
    if (i >= 0) hooks.splice(i, 1);
  };
}

function hooksFor(type: WoType): ValidatedHook[] {
  return hooks.filter((h) => h.type === "*" || h.type === type).map((h) => h.hook);
}

/** Hanya untuk tes: cabut semua hook. */
export function clearValidatedHooks(): void {
  hooks.length = 0;
}

// ---------------------------------------------------------------------------
// Konteks eksekusi
// ---------------------------------------------------------------------------

interface AfterCommitPlan {
  network: { action: "sync_secret" | "disable_secret"; subscriptionId: string }[];
  payment: RecordPaymentResult | null;
  activation: { customerId: string; packageName: string | null; nextDueDate: LocalDate | null } | null;
}

interface Ctx {
  c: Context<AuthedEnv>;
  tx: DbOrTx;
  wo: WorkOrderRow;
  input: ValidationInput;
  /** Pratinjau: dijalankan di transaksi yang selalu dibatalkan; tanpa efek ke berkas & hook. */
  preview: boolean;
  now: Date;
  today: LocalDate;
  actor: PaymentActor;
  technicians: { staffId: string; name: string; isLead: boolean }[];
  effects: ValidationEffects;
  blockers: string[];
  after: AfterCommitPlan;
  /** Berkas hasil salinan foto: dihapus bila transaksi gagal. */
  copiedKeys: string[];
}

function emptyEffects(): ValidationEffects {
  return {
    installDate: null,
    customer: null,
    activation: null,
    payment: null,
    paymentNote: null,
    onu: [],
    topology: [],
    powerReadings: 0,
    stock: null,
    fees: [],
    photos: 0,
    network: null,
    review: [],
    notes: [],
  };
}

const log = (ctx: Ctx, e: AuditEntry) => writeAudit(ctx.tx, ctx.actor, e);

type Sub = typeof subscriptions.$inferSelect;

async function lockSubscription(ctx: Ctx, id: string | null): Promise<Sub> {
  if (!id) throw new HTTPException(409, { message: "Work order ini tidak terhubung ke layanan pelanggan" });
  const [sub] = await ctx.tx.select().from(subscriptions).where(eq(subscriptions.id, id)).for("update");
  if (!sub) throw new HTTPException(404, { message: "Layanan pelanggan tidak ditemukan" });
  return sub;
}

async function loadCustomer(ctx: Ctx, id: string) {
  const [cu] = await ctx.tx.select({ id: customers.id, code: customers.code, name: customers.name }).from(customers).where(eq(customers.id, id));
  if (!cu) throw new HTTPException(404, { message: "Pelanggan tidak ditemukan" });
  ctx.effects.customer = cu;
  return cu;
}

// ---------------------------------------------------------------------------
// Bagian bersama
// ---------------------------------------------------------------------------

type PowerKind = "input" | "output" | "onu_rx" | "onu_tx";

async function addPowerReading(
  ctx: Ctx,
  r: { nodeType: "rk" | "odp" | "subscription"; nodeId: string; portNo?: number | null; kind: PowerKind; value: number; source: "install" | "technician" },
) {
  await ctx.tx.insert(powerReadings).values({
    nodeType: r.nodeType,
    nodeId: r.nodeId,
    portNo: r.portNo ?? null,
    kind: r.kind,
    valueDbm: r.value,
    source: r.source,
    workOrderId: ctx.wo.id,
    measuredAt: ctx.now,
  });
  ctx.effects.powerReadings++;
}

/** Salin foto WO ke pemilik lain (berkas disalin supaya menghapus salah satu tidak merusak yang lain). */
async function copyPhotos(ctx: Ctx, ids: readonly string[] | null | undefined, target: { ownerType: string; ownerId: string; kind: string }) {
  const list = [...new Set(ids ?? [])];
  if (!list.length) return;
  const rows = await ctx.tx
    .select()
    .from(attachments)
    .where(and(inArray(attachments.id, list), eq(attachments.ownerType, "work_order"), eq(attachments.ownerId, ctx.wo.id)));
  for (const row of rows) {
    ctx.effects.photos++;
    if (ctx.preview) continue;
    let storageKey: string | null = null;
    if (row.storageKey) {
      const file = await storage.stream(row.storageKey);
      if (!file) throw new HTTPException(409, { message: "File foto work order tidak ditemukan di penyimpanan; unggah ulang fotonya" });
      const data = new Uint8Array(await new Response(file.body).arrayBuffer());
      const ext = isUploadMimeType(row.mimeType) ? UPLOAD_FILE_TYPES[row.mimeType].ext : "jpg";
      const stored = await storage.put(data, { ext, contentType: row.mimeType ?? "application/octet-stream" });
      storageKey = stored.key;
      ctx.copiedKeys.push(stored.key);
    }
    const [created] = await ctx.tx
      .insert(attachments)
      .values({
        ownerType: target.ownerType,
        ownerId: target.ownerId,
        kind: target.kind,
        storageKey,
        externalUrl: row.externalUrl,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        uploadedBy: row.uploadedBy,
      })
      .returning();
    await log(ctx, {
      action: "attachment.link_from_work_order",
      entityType: "attachment",
      entityId: created!.id,
      after: { ownerType: target.ownerType, ownerId: target.ownerId, kind: target.kind, workOrderId: ctx.wo.id, sourceAttachmentId: row.id },
    });
  }
}

/** Material WO: barang keluar (stok dipotong) atau kembali (dismantle). */
async function applyMaterials(ctx: Ctx, mode: "consume" | "return") {
  const raw = ((ctx.wo.submission as { materials?: { itemId: string; qty: number }[] } | null)?.materials ?? []) as { itemId: string; qty: number }[];
  const lines = mergeMaterialLines(raw);
  if (!lines.length) return;
  const ids = lines.map((l) => l.itemId);
  const rows = await ctx.tx.select({ id: items.id, name: items.name, unit: items.unit }).from(items).where(inArray(items.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const balances = mode === "consume" ? await stockBalances(ctx.tx, ids) : new Map<string, number>();
  const checks = lines.map((l) => ({
    itemId: l.itemId,
    name: byId.get(l.itemId)?.name ?? "Barang tidak dikenal",
    unit: byId.get(l.itemId)?.unit ?? null,
    qty: l.qty,
    balance: balances.get(l.itemId) ?? 0,
  }));
  const shortages = mode === "consume" ? stockShortages(checks) : [];
  const skip = ctx.input.skipStock;
  ctx.effects.stock = {
    mode,
    lines: checks.map((l) => ({
      itemId: l.itemId,
      name: l.name,
      unit: l.unit,
      qty: l.qty,
      balance: mode === "consume" ? l.balance : null,
      shortage: shortages.find((s) => s.itemId === l.itemId)?.shortage ?? 0,
    })),
    shortages,
    skipped: Boolean(skip),
    reason: skip?.reason ?? null,
  };

  if (skip) {
    ctx.effects.notes.push(skippedStockNote(checks, skip.reason, mode === "consume" ? "keluar" : "kembali"));
    return;
  }
  if (shortages.length) {
    const message = `Stok tidak cukup: ${describeShortages(shortages)}. Lengkapi stok, atau pilih "Validasi tanpa potong stok" bila data stok belum dimigrasi.`;
    if (ctx.preview) {
      ctx.blockers.push(message);
      return;
    }
    throw new HTTPException(409, { message });
  }
  const input = { workOrderId: ctx.wo.id, lines, staffId: ctx.technicians[0]?.staffId ?? null, customerId: ctx.wo.customerId, movedAt: ctx.now };
  try {
    if (mode === "consume") await consumeMaterials(ctx.tx, input, { c: ctx.c });
    else await returnMaterials(ctx.tx, input, { c: ctx.c });
  } catch (e) {
    if (mode === "return" && e instanceof HTTPException) {
      throw new HTTPException(409, { message: `${e.message}. Pilih "Validasi tanpa potong stok" bila material kembali belum tercatat keluar.` });
    }
    throw e;
  }
}

/** PON port yang melayani sebuah port ODP (PON area), dan kecocokannya dengan kode PON dari teknisi. */
async function resolvePonForOdpPort(ctx: Ctx, odpPortId: string, code: string | null | undefined) {
  const { rows } = await ctx.tx.execute<{ id: string; code: string }>(sql`
    select pp.id, pp.code
    from odp_ports op
    join odps d on d.id = op.odp_id
    join rk_ports rp on rp.id = d.rk_port_id
    join rks r on r.id = rp.rk_id
    join areas a on a.id = r.area_id
    join pon_ports pp on pp.id = a.pon_port_id
    where op.id = ${odpPortId}`);
  const pon = rows[0];
  if (!pon) throw new HTTPException(409, { message: "Area ODP tujuan belum dihubungkan ke PON port OLT" });
  if (code && code !== pon.code) {
    throw new HTTPException(409, { message: `Kode PON dari teknisi (${code}) tidak sama dengan PON area ODP ini (${pon.code}); kembalikan untuk revisi` });
  }
  return pon;
}

/** Nomor ONU di PON harus belum dipakai layanan lain. */
async function assertOnuSlotFree(ctx: Ctx, ponPortId: string, onuIndex: number, subscriptionId: string, ponCode: string) {
  const { rows } = await ctx.tx.execute<{ code: string; name: string }>(sql`
    select cu.code, cu.name from subscriptions s join customers cu on cu.id = s.customer_id
    where s.pon_port_id = ${ponPortId} and s.onu_index = ${onuIndex} and s.status <> 'terminated' and s.id <> ${subscriptionId}
    limit 1`);
  if (rows[0]) throw new HTTPException(409, { message: `Nomor ONU ${onuIndex} di PON ${ponCode} sudah dipakai ${rows[0].code} ${rows[0].name}` });
}

/** Pasang ONT ber-SN tertentu ke layanan; daftarkan dulu bila SN belum ada di ERP. */
async function ensureOnuInstalled(ctx: Ctx, input: { subscriptionId: string; sn: string; modelId: string | null | undefined; installDate: LocalDate }) {
  const [existing] = await ctx.tx.select().from(onuDevices).where(eq(onuDevices.gponSn, input.sn));
  let device = existing;
  if (!device) {
    if (!input.modelId) throw new HTTPException(400, { message: `SN ONT ${input.sn} belum terdaftar di inventaris dan model ONT tidak diisi` });
    [device] = await registerOnuDevices(ctx.tx, { modelId: input.modelId, devices: [{ gponSn: input.sn, notes: `Didaftarkan saat validasi ${ctx.wo.code}` }] }, { c: ctx.c });
    ctx.effects.onu.push(`ONT ${input.sn} didaftarkan ke inventaris (${device!.assetCode})`);
  }
  await installOnu(ctx.tx, { onuDeviceId: device!.id, subscriptionId: input.subscriptionId, issuedAt: input.installDate, note: `WO ${ctx.wo.code}` }, { c: ctx.c });
  ctx.effects.onu.push(`ONT ${input.sn} (${device!.assetCode}) dipasang ke layanan`);
  return device!;
}

async function leadClosingStaff(ctx: Ctx): Promise<string | null> {
  if (ctx.wo.leadId) {
    const [lead] = await ctx.tx.select({ closingByStaffId: leads.closingByStaffId }).from(leads).where(eq(leads.id, ctx.wo.leadId));
    if (lead?.closingByStaffId) return lead.closingByStaffId;
  }
  const fromPayload = (ctx.wo.payload as { closingByStaffId?: string | null }).closingByStaffId;
  return fromPayload ?? null;
}

function installDateFor(ctx: Ctx, submitted: string | null | undefined): LocalDate {
  // #74: tanggal kosong -> tanggal hasil kerja diterima server (WIB), bukan tanggal validasi
  const submittedAtDate = ctx.wo.submittedAt ? todayLocal(ctx.wo.submittedAt) : null;
  const date = woRule(() => resolveInstallDate({ override: ctx.input.installDate, submitted, submittedAtDate, today: ctx.today }));
  ctx.effects.installDate = date;
  return date;
}

// ---------------------------------------------------------------------------
// Penangan per jenis
// ---------------------------------------------------------------------------

async function validatePsb(ctx: Ctx) {
  const s = ctx.wo.submission as WoSubmission<"psb">;
  const sub = await lockSubscription(ctx, ctx.wo.subscriptionId);
  if (sub.status !== "pending_install") {
    throw new HTTPException(409, { message: "WO PSB hanya bisa divalidasi untuk layanan berstatus Menunggu pasang" });
  }
  const customer = await loadCustomer(ctx, sub.customerId);
  const [pkg] = await ctx.tx.select().from(packages).where(eq(packages.id, sub.packageId));
  if (!pkg) throw new HTTPException(404, { message: "Paket layanan tidak ditemukan" });
  const installDate = installDateFor(ctx, s.final?.installDate);
  const cycleDays = await billingCycleDays();
  if (!sub.odpPortId) throw new HTTPException(409, { message: "Layanan belum punya port ODP" });

  // 1. Registrasi ONT: PON + nomor ONU, lalu ONT
  const pon = await resolvePonForOdpPort(ctx, sub.odpPortId, s.stage1?.oltPonCode);
  const onuIndex = s.stage1?.onuIndex ?? null;
  if (onuIndex) await assertOnuSlotFree(ctx, pon.id, onuIndex, sub.id, pon.code);
  const sn = s.stage1?.ontSn;
  if (sn) await ensureOnuInstalled(ctx, { subscriptionId: sub.id, sn, modelId: s.stage1?.ontModelId, installDate });

  // 2. Pembayaran pertama (kecuali fasum / nominal 0)
  const planPay = planFirstPayment({ isFasum: sub.isFasum, submittedAmount: s.final?.firstPayment?.amount, packagePrice: pkg.price });
  let dueDate: LocalDate | null = null;
  if (!sub.isFasum) dueDate = unpaidFirstDueDate(installDate, cycleDays);
  if (planPay.pay) {
    const fp = s.final!.firstPayment!;
    const method = fp.method as PaymentMethod;
    const result = await recordPayment(ctx.tx, {
      subscriptionId: sub.id,
      periods: 1,
      method,
      cashAccountId: fp.cashAccountId,
      source: "psb",
      idempotencyKey: `wo-validate:${ctx.wo.id}:first-payment`,
      actor: ctx.actor,
      paidAt: firstPaymentTime(installDate, ctx.now),
      cycleDays,
      notes: `Pembayaran pertama PSB ${ctx.wo.code}`,
      amountOverride: planPay.override ? { amount: planPay.amount, reason: `Nominal pembayaran pertama dari teknisi (${ctx.wo.code}) berbeda dari harga paket` } : null,
    });
    ctx.after.payment = result;
    dueDate = result.plan?.periodEnd ?? result.subscription.nextDueDate;
    const [account] = result.payment.cashAccountId
      ? await ctx.tx.select({ name: cashAccounts.name }).from(cashAccounts).where(eq(cashAccounts.id, result.payment.cashAccountId))
      : [];
    ctx.effects.payment = {
      amount: result.payment.amount,
      normalAmount: pkg.price,
      overridden: planPay.override,
      method,
      accountName: account?.name ?? "-",
      periodStart: result.payment.periodStart,
      periodEnd: result.payment.periodEnd,
      code: result.payment.code,
    };
  } else {
    ctx.effects.paymentNote =
      planPay.reason === "fasum" ? "Layanan fasum: tidak ditagih, tanpa pembayaran dan tanpa jatuh tempo" : "Nominal pembayaran pertama 0: tidak ada pembayaran yang dicatat";
  }

  // 3. Aktivasi layanan
  const [current] = await ctx.tx.select().from(subscriptions).where(eq(subscriptions.id, sub.id));
  const plan = woRule(() =>
    planStatusChange({
      from: "pending_install",
      to: "active",
      today: ctx.today,
      now: ctx.now,
      isFasum: current!.isFasum,
      nextDueDate: current!.nextDueDate,
      activation: { psbDate: installDate, nextDueDate: dueDate, cycleDays },
    }),
  );
  // Mode password bersama (#40a): password bersama wajib terisi (409 menunjuk Pengaturan) dan menjadi password layanan
  const passwordColumns = await passwordColumnsForActivation(ctx.tx, sub);
  const [activated] = await ctx.tx
    .update(subscriptions)
    .set({ status: plan.status, ...plan.changes, ponPortId: pon.id, onuIndex, ...passwordColumns })
    .where(eq(subscriptions.id, sub.id))
    .returning();
  await log(ctx, {
    action: "subscription.status",
    entityType: "subscription",
    entityId: sub.id,
    before: current,
    after: { ...activated, reason: `Aktivasi dari validasi ${ctx.wo.code}` },
  });
  ctx.effects.activation = { psbDate: activated!.psbDate!, nextDueDate: activated!.nextDueDate, isFasum: activated!.isFasum, packageName: pkg.name };
  ctx.after.activation = { customerId: customer.id, packageName: pkg.name, nextDueDate: activated!.nextDueDate };
  ctx.after.network.push({ action: "sync_secret", subscriptionId: sub.id });

  // 4. Redaman
  if (s.stage2?.onuTxDbm != null) await addPowerReading(ctx, { nodeType: "subscription", nodeId: sub.id, kind: "onu_tx", value: s.stage2.onuTxDbm, source: "install" });
  if (s.stage2?.onuRxDbm != null) await addPowerReading(ctx, { nodeType: "subscription", nodeId: sub.id, kind: "onu_rx", value: s.stage2.onuRxDbm, source: "install" });
  await recordOdpPortPower(ctx, sub.odpPortId, s.final?.odpPortPowerDbm);

  // 5. Material, fee, foto
  await applyMaterials(ctx, "consume");
  await accrueFees(ctx, customer.id);
  await copyPhotos(ctx, s.final?.photoHouseIds, { ownerType: "customer", ownerId: customer.id, kind: "house" });
  await copyPhotos(ctx, s.final?.photoModemIds, { ownerType: "customer", ownerId: customer.id, kind: "ont" });
  await copyPhotos(ctx, s.final?.photoSpeedtestIds, { ownerType: "subscription", ownerId: sub.id, kind: "speedtest" });
}

/** Redaman port ODP pelanggan: tercatat sebagai pengukuran instalasi dan menjadi baseline port. */
async function recordOdpPortPower(ctx: Ctx, odpPortId: string, value: number | null | undefined) {
  if (value == null) return;
  const [port] = await ctx.tx.select({ odpId: odpPorts.odpId, portNo: odpPorts.portNo }).from(odpPorts).where(eq(odpPorts.id, odpPortId));
  if (!port) return;
  await ctx.tx.update(odpPorts).set({ outputPowerDbm: value }).where(eq(odpPorts.id, odpPortId));
  await addPowerReading(ctx, { nodeType: "odp", nodeId: port.odpId, portNo: port.portNo, kind: "output", value, source: "install" });
}

async function accrueFees(ctx: Ctx, customerId: string) {
  const closing = await leadClosingStaff(ctx);
  const rows = await accrueCommissions(
    ctx.tx,
    { workOrderId: ctx.wo.id, customerId, technicianStaffIds: ctx.technicians.map((t) => t.staffId), closingByStaffId: closing },
    { c: ctx.c },
  );
  if (!rows.length) return;
  const staffIds = [...new Set(rows.flatMap((r) => (r.staffId ? [r.staffId] : [])))];
  const names = staffIds.length ? await ctx.tx.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, staffIds)) : [];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  ctx.effects.fees = rows.map((r) => ({ type: r.type, staffName: r.staffId ? (nameOf.get(r.staffId) ?? null) : null, amount: r.amount }));
}

async function validateBuildRk(ctx: Ctx) {
  const p = ctx.wo.payload as { areaId: string; rkNo: number; placement?: string | null; cableType?: string | null; distanceM?: number | null; plannedLocation?: { lat: number; lng: number } | null };
  const s = ctx.wo.submission as WoSubmission<"build_rk">;
  const installDate = installDateFor(ctx, null);
  // Kunci area, lalu periksa kapasitas (maks. 2 RK per area, nomor RK belum dipakai)
  await ctx.tx.execute(sql`select id from areas where id = ${p.areaId} for update`);
  const { rows } = await ctx.tx.execute<{ rkNo: number; code: string }>(sql`select rk_no as "rkNo", code from rks where area_id = ${p.areaId}`);
  if (rows.some((r) => Number(r.rkNo) === p.rkNo)) throw new HTTPException(409, { message: `RK ${p.rkNo} sudah ada di area ini` });
  if (rows.length >= 2) throw new HTTPException(409, { message: "Area ini sudah punya 2 RK (splitter 1:2 penuh)" });

  const { rk } = await createRkNode(ctx.c, ctx.tx, {
    areaId: p.areaId,
    rkNo: p.rkNo,
    status: "active",
    location: s.installLocation ?? p.plannedLocation ?? null,
    placement: p.placement ?? null,
    distanceM: p.distanceM ?? null,
    cableType: s.cableType ?? p.cableType ?? null,
    cableUsedM: s.cableLengthM ?? null,
    inputPowerDbm: s.inputPowerDbm ?? null,
    builtAt: installDate,
    picStaffId: s.personInChargeStaffId ?? null,
    notes: s.notes ?? null,
    outputPowerDbm: s.outputPowerDbm,
  });
  ctx.effects.topology.push(`RK ${rk.code} dibuat dengan 8 port`);
  await ctx.tx.update(workOrders).set({ rkId: rk.id }).where(eq(workOrders.id, ctx.wo.id));
  if (s.inputPowerDbm != null) await addPowerReading(ctx, { nodeType: "rk", nodeId: rk.id, portNo: 0, kind: "input", value: s.inputPowerDbm, source: "install" });
  for (const [i, v] of (s.outputPowerDbm ?? []).entries()) {
    if (v != null) await addPowerReading(ctx, { nodeType: "rk", nodeId: rk.id, portNo: i + 1, kind: "output", value: v, source: "install" });
  }
  await copyPhotos(ctx, s.photoInsideIds, { ownerType: "rk", ownerId: rk.id, kind: "install_inside" });
  await copyPhotos(ctx, s.photoFarIds, { ownerType: "rk", ownerId: rk.id, kind: "install_far" });
  await applyMaterials(ctx, "consume");
}

function parentCableNote(parentCode: string, portNo: number | null) {
  return `ODP terusan dari ${parentCode}${portNo ? ` port ${portNo}` : ""}`;
}

/** RK tempat sebuah ODP berada; ODP terusan ditelusuri lewat induknya (rantai dibatasi supaya tidak berputar). */
async function rkOfOdp(ctx: Ctx, odp: { rkPortId: string | null; parentOdpId: string | null }): Promise<string | null> {
  let cur = odp;
  for (let depth = 0; depth < 16; depth++) {
    if (cur.rkPortId) {
      const [port] = await ctx.tx.select({ rkId: rkPorts.rkId }).from(rkPorts).where(eq(rkPorts.id, cur.rkPortId));
      return port?.rkId ?? null;
    }
    if (!cur.parentOdpId) return null;
    const [next] = await ctx.tx.select({ rkPortId: odps.rkPortId, parentOdpId: odps.parentOdpId }).from(odps).where(eq(odps.id, cur.parentOdpId));
    if (!next) return null;
    cur = next;
  }
  return null;
}

async function validateBuildOdp(ctx: Ctx) {
  const p = ctx.wo.payload as { rkId: string; rkPort: number; parentOdpId?: string | null; placement?: string | null; cableType?: string | null; distanceM?: number | null; plannedLocation?: { lat: number; lng: number } | null };
  const s = ctx.wo.submission as WoSubmission<"build_odp">;
  const installDate = installDateFor(ctx, null);
  await ctx.tx.execute(sql`select id from rks where id = ${p.rkId} for update`);
  const [taken] = await ctx.tx
    .select({ code: odps.code })
    .from(odps)
    .innerJoin(rkPorts, eq(rkPorts.id, odps.rkPortId))
    .where(and(eq(rkPorts.rkId, p.rkId), eq(rkPorts.portNo, p.rkPort)));
  if (taken) throw new HTTPException(409, { message: `Port RK ${p.rkPort} sudah mencatu ODP ${taken.code}` });

  const parentId = p.parentOdpId ?? s.parentOdpId ?? null;
  let cableNote: string | null = null;
  if (parentId) {
    // Kunci ODP induk supaya dua ODP terusan tidak berebut port induk yang sama
    const [parent] = await ctx.tx
      .select({ code: odps.code, status: odps.status, rkPortId: odps.rkPortId, parentOdpId: odps.parentOdpId })
      .from(odps)
      .where(eq(odps.id, parentId))
      .for("update");
    if (!parent) throw new HTTPException(400, { message: "ODP induk tidak ditemukan" });
    if (parent.status !== "active") throw new HTTPException(409, { message: `ODP induk ${parent.code} tidak aktif` });
    const parentRkId = await rkOfOdp(ctx, parent);
    if (parentRkId && parentRkId !== p.rkId) throw new HTTPException(409, { message: `ODP induk ${parent.code} berada di RK lain` });
    const parentPortNo = s.parentOdpPortNo ?? null;
    if (parentPortNo != null) {
      const [used] = await ctx.tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .innerJoin(odpPorts, eq(odpPorts.id, subscriptions.odpPortId))
        .where(and(eq(odpPorts.odpId, parentId), eq(odpPorts.portNo, parentPortNo), sql`${subscriptions.status} <> 'terminated'`))
        .limit(1);
      if (used) throw new HTTPException(409, { message: `Port ${parentPortNo} pada ODP induk ${parent.code} sudah dipakai pelanggan` });
      const [feeds] = await ctx.tx
        .select({ code: odps.code })
        .from(odps)
        .where(and(eq(odps.parentOdpId, parentId), eq(odps.cableNote, parentCableNote(parent.code, parentPortNo))))
        .limit(1);
      if (feeds) throw new HTTPException(409, { message: `Port ${parentPortNo} pada ODP induk ${parent.code} sudah mencatu ODP ${feeds.code}` });
    }
    cableNote = parentCableNote(parent.code, parentPortNo);
  }
  const { odp } = await createOdpNode(ctx.c, ctx.tx, {
    rkId: p.rkId,
    rkPort: p.rkPort,
    parentOdpId: parentId,
    cableNote,
    status: "active",
    location: s.installLocation ?? p.plannedLocation ?? null,
    placement: p.placement ?? null,
    distanceM: p.distanceM ?? null,
    cableType: s.cableType ?? p.cableType ?? null,
    cableUsedM: s.cableLengthM ?? null,
    inputPowerDbm: s.inputPowerDbm ?? null,
    builtAt: installDate,
    picStaffId: s.personInChargeStaffId ?? null,
    notes: s.notes ?? null,
    outputPowerDbm: s.outputPowerDbm,
  });
  ctx.effects.topology.push(`ODP ${odp.code} dibuat dengan 8 port${parentId ? " (ODP terusan)" : ""}`);
  await ctx.tx.update(workOrders).set({ odpId: odp.id }).where(eq(workOrders.id, ctx.wo.id));
  if (s.inputPowerDbm != null) await addPowerReading(ctx, { nodeType: "odp", nodeId: odp.id, portNo: 0, kind: "input", value: s.inputPowerDbm, source: "install" });
  for (const [i, v] of (s.outputPowerDbm ?? []).entries()) {
    if (v != null) await addPowerReading(ctx, { nodeType: "odp", nodeId: odp.id, portNo: i + 1, kind: "output", value: v, source: "install" });
  }
  await copyPhotos(ctx, s.photoInsideIds, { ownerType: "odp", ownerId: odp.id, kind: "install_inside" });
  await copyPhotos(ctx, s.photoFarIds, { ownerType: "odp", ownerId: odp.id, kind: "install_far" });
  await applyMaterials(ctx, "consume");
}

async function validateGangguan(ctx: Ctx) {
  const s = ctx.wo.submission as WoSubmission<"gangguan">;
  const sub = await lockSubscription(ctx, ctx.wo.subscriptionId);
  await loadCustomer(ctx, sub.customerId);
  if (s.powerAfterDbm != null) await addPowerReading(ctx, { nodeType: "subscription", nodeId: sub.id, kind: "onu_rx", value: s.powerAfterDbm, source: "technician" });
  await applyMaterials(ctx, "consume");
}

async function validateDismantle(ctx: Ctx) {
  const s = ctx.wo.submission as WoSubmission<"dismantle">;
  const p = ctx.wo.payload as { reason?: string | null };
  const sub = await lockSubscription(ctx, ctx.wo.subscriptionId);
  if (sub.status === "terminated") throw new HTTPException(409, { message: "Layanan ini sudah berhenti" });
  await loadCustomer(ctx, sub.customerId);

  const plan = woRule(() =>
    planStatusChange({
      from: sub.status,
      to: "terminated",
      today: ctx.today,
      now: ctx.now,
      isFasum: sub.isFasum,
      nextDueDate: sub.nextDueDate,
      reason: p.reason?.trim() || `Cabut layanan (${ctx.wo.code})`,
    }),
  );
  const [after] = await ctx.tx.update(subscriptions).set({ status: plan.status, ...plan.changes }).where(eq(subscriptions.id, sub.id)).returning();
  await log(ctx, { action: "subscription.status", entityType: "subscription", entityId: sub.id, before: sub, after: { ...after, reason: plan.changes.terminationReason } });
  ctx.effects.topology.push("Port ODP layanan ini bebas lagi");
  ctx.after.network.push({ action: "disable_secret", subscriptionId: sub.id });

  let installedSn: string | null = null;
  if (sub.onuDeviceId) {
    const [device] = await ctx.tx.select({ gponSn: onuDevices.gponSn }).from(onuDevices).where(eq(onuDevices.id, sub.onuDeviceId));
    installedSn = device?.gponSn ?? null;
  }
  const outcome = dismantleOnuOutcome({ ontReturned: s.ontReturned, returnedSn: s.ontSn, installedSn });
  if (outcome.action === "release" && sub.onuDeviceId) {
    await releaseOnu(ctx.tx, { onuDeviceId: sub.onuDeviceId, status: outcome.status, note: `Cabut layanan ${ctx.wo.code}` }, { c: ctx.c });
    ctx.effects.onu.push(outcome.status === "returned" ? `ONT ${installedSn} ditarik (status Ditarik)` : `ONT ${installedSn} ditandai hilang`);
  }
  if (outcome.review) ctx.effects.review.push(outcome.review);
  await applyMaterials(ctx, "return");
}

async function validateRelocate(ctx: Ctx) {
  const s = ctx.wo.submission as WoSubmission<"relocate">;
  const p = ctx.wo.payload as { newLocation: { lat: number; lng: number }; newAddress?: string | null; newOdpPortId: string };
  const sub = await lockSubscription(ctx, ctx.wo.subscriptionId);
  if (sub.status === "terminated" || sub.status === "pending_install") throw new HTTPException(409, { message: "Layanan ini tidak bisa dipindahkan (sudah berhenti atau belum aktif)" });
  const customer = await loadCustomer(ctx, sub.customerId);
  const installDate = installDateFor(ctx, s.final?.installDate);
  if (p.newOdpPortId === sub.odpPortId) throw new HTTPException(409, { message: "Port ODP baru sama dengan port saat ini" });
  const port = await requireFreePort(ctx.tx, p.newOdpPortId);
  const pon = await resolvePonForOdpPort(ctx, p.newOdpPortId, s.stage1?.oltPonCode);
  const onuIndex = s.stage1?.onuIndex ?? sub.onuIndex ?? null;
  if (onuIndex) await assertOnuSlotFree(ctx, pon.id, onuIndex, sub.id, pon.code);

  // ONT: bila SN baru berbeda dari yang terpasang, ONT lama ditarik dan yang baru dipasang
  const sn = s.stage1?.ontSn;
  if (sn) {
    let currentSn: string | null = null;
    if (sub.onuDeviceId) {
      const [d] = await ctx.tx.select({ gponSn: onuDevices.gponSn }).from(onuDevices).where(eq(onuDevices.id, sub.onuDeviceId));
      currentSn = d?.gponSn ?? null;
    }
    if (currentSn !== sn) {
      if (sub.onuDeviceId) {
        await releaseOnu(ctx.tx, { onuDeviceId: sub.onuDeviceId, status: "returned", note: `Pindah alamat ${ctx.wo.code}` }, { c: ctx.c });
        ctx.effects.onu.push(`ONT lama ${currentSn} ditarik`);
      }
      await ensureOnuInstalled(ctx, { subscriptionId: sub.id, sn, modelId: s.stage1?.ontModelId, installDate });
    }
  }

  const [moved] = await ctx.tx.update(subscriptions).set({ odpPortId: p.newOdpPortId, ponPortId: pon.id, onuIndex }).where(eq(subscriptions.id, sub.id)).returning();
  await log(ctx, {
    action: "subscription.relocate",
    entityType: "subscription",
    entityId: sub.id,
    before: { odpPortId: sub.odpPortId, ponPortId: sub.ponPortId, onuIndex: sub.onuIndex },
    after: { odpPortId: moved!.odpPortId, ponPortId: moved!.ponPortId, onuIndex: moved!.onuIndex, workOrderCode: ctx.wo.code },
  });
  const [beforeCustomer] = await ctx.tx.select().from(customers).where(eq(customers.id, customer.id));
  const [afterCustomer] = await ctx.tx
    .update(customers)
    .set({ location: p.newLocation, ...(p.newAddress ? { address: p.newAddress } : {}) })
    .where(eq(customers.id, customer.id))
    .returning();
  await log(ctx, { action: "customer.relocate", entityType: "customer", entityId: customer.id, before: beforeCustomer, after: afterCustomer });
  ctx.effects.topology.push(`Layanan pindah ke ${port.odpCode} port ${port.portNo}; port lama bebas lagi`);
  ctx.after.network.push({ action: "sync_secret", subscriptionId: sub.id });

  if (s.stage2?.onuTxDbm != null) await addPowerReading(ctx, { nodeType: "subscription", nodeId: sub.id, kind: "onu_tx", value: s.stage2.onuTxDbm, source: "install" });
  if (s.stage2?.onuRxDbm != null) await addPowerReading(ctx, { nodeType: "subscription", nodeId: sub.id, kind: "onu_rx", value: s.stage2.onuRxDbm, source: "install" });
  await recordOdpPortPower(ctx, p.newOdpPortId, s.final?.odpPortPowerDbm);
  await applyMaterials(ctx, "consume");
  await copyPhotos(ctx, s.final?.photoHouseIds, { ownerType: "customer", ownerId: customer.id, kind: "house" });
  await copyPhotos(ctx, s.final?.photoModemIds, { ownerType: "customer", ownerId: customer.id, kind: "ont" });
  await copyPhotos(ctx, s.final?.photoSpeedtestIds, { ownerType: "subscription", ownerId: sub.id, kind: "speedtest" });
}

async function validateDeviceSwap(ctx: Ctx) {
  const s = ctx.wo.submission as WoSubmission<"device_swap">;
  const p = ctx.wo.payload as { oldOnuSn?: string | null };
  const sub = await lockSubscription(ctx, ctx.wo.subscriptionId);
  if (sub.status === "terminated") throw new HTTPException(409, { message: "Layanan ini sudah berhenti" });
  await loadCustomer(ctx, sub.customerId);
  const installDate = installDateFor(ctx, null);
  const newSn = s.newOntSn!;

  let oldId = sub.onuDeviceId;
  if (!oldId && p.oldOnuSn) {
    const [d] = await ctx.tx.select({ id: onuDevices.id, status: onuDevices.status }).from(onuDevices).where(eq(onuDevices.gponSn, p.oldOnuSn));
    if (d?.status === "installed") oldId = d.id;
  }
  if (oldId) {
    const [old] = await ctx.tx.select({ gponSn: onuDevices.gponSn }).from(onuDevices).where(eq(onuDevices.id, oldId));
    if (old?.gponSn === newSn) throw new HTTPException(409, { message: "SN ONT baru sama dengan ONT yang terpasang" });
    const status = swapReleaseStatus(s.oldDeviceCondition);
    await releaseOnu(ctx.tx, { onuDeviceId: oldId, status, note: `Ganti perangkat ${ctx.wo.code}` }, { c: ctx.c });
    ctx.effects.onu.push(`ONT lama ${old?.gponSn} dilepas (status ${status === "returned" ? "Ditarik" : status === "faulty" ? "Rusak" : "Hilang"})`);
  } else {
    ctx.effects.review.push("Layanan ini tidak punya ONT terdaftar di ERP; hanya ONT baru yang dipasang");
  }
  await ensureOnuInstalled(ctx, { subscriptionId: sub.id, sn: newSn, modelId: s.newOntModelId, installDate });
  if (s.onuRxDbm != null) await addPowerReading(ctx, { nodeType: "subscription", nodeId: sub.id, kind: "onu_rx", value: s.onuRxDbm, source: "technician" });
  await applyMaterials(ctx, "consume");
}

async function validateOpenArea(ctx: Ctx) {
  ctx.effects.topology.push("Area baru dibuat manual di menu Topologi setelah survei ini");
  await applyMaterials(ctx, "consume");
}

const HANDLERS: Record<WoType, (ctx: Ctx) => Promise<void>> = {
  open_area: validateOpenArea,
  build_rk: validateBuildRk,
  build_odp: validateBuildOdp,
  psb: validatePsb,
  gangguan: validateGangguan,
  dismantle: validateDismantle,
  relocate: validateRelocate,
  device_swap: validateDeviceSwap,
};

// ---------------------------------------------------------------------------
// Pelaksana
// ---------------------------------------------------------------------------

class PreviewRollback extends Error {
  constructor() {
    super("pratinjau dibatalkan");
  }
}

function actorFor(c: Context<AuthedEnv>): PaymentActor {
  return { ...auditActor(c), staffId: c.get("user").staffId };
}

/** Role yang boleh memvalidasi menurut pengaturan work_orders.validatorRoles. */
export async function loadValidatorRoles(): Promise<string[]> {
  const settings = await getSettingOrDefault("work_orders", DEFAULT_WORK_ORDER_SETTINGS);
  return settings.validatorRoles;
}

export async function userCanValidate(roles: readonly string[]): Promise<boolean> {
  return canValidateWorkOrder(roles, await loadValidatorRoles());
}

/** Pastikan pengguna boleh memvalidasi (403 bila tidak). */
export async function assertCanValidate(c: Context<AuthedEnv>): Promise<void> {
  if (!(await userCanValidate(c.get("user").roles))) {
    throw new HTTPException(403, { message: "Hanya owner dan super admin (atau role yang diizinkan di Pengaturan › Work order) yang bisa memvalidasi work order" });
  }
}

function parseSubmission(wo: WorkOrderRow): Record<string, unknown> {
  const parsed = WO_SUBMISSION_SCHEMAS[wo.type].safeParse(wo.submission ?? {});
  if (!parsed.success) throw new HTTPException(400, { message: "Data hasil kerja tidak valid; kembalikan untuk revisi" });
  return parsed.data as Record<string, unknown>;
}

async function networkEffect(ctx: Ctx, subscriptionId: string | null) {
  const action = networkActionFor(ctx.wo.type);
  if (!action || !subscriptionId) return;
  const dryRun = (await getSetting("mikrotik")).dryRun;
  ctx.effects.network = {
    action,
    mode: dryRun ? "dry_run" : "live",
    description:
      (action === "sync_secret" ? "Buat/sinkronkan secret PPPoE di MikroTik" : "Nonaktifkan secret PPPoE di MikroTik") +
      (dryRun ? " (dry-run: hanya dicatat, router tidak diubah)" : " (live: router diubah setelah diverifikasi)"),
  };
}

async function newCtx(
  c: Context<AuthedEnv>,
  tx: DbOrTx,
  wo: WorkOrderRow,
  input: ValidationInput,
  preview: boolean,
): Promise<Ctx> {
  const now = new Date();
  return {
    c,
    tx,
    wo,
    input,
    preview,
    now,
    today: todayLocal(now),
    actor: actorFor(c),
    technicians: await listAssignees(tx, wo.id),
    effects: emptyEffects(),
    blockers: [],
    after: { network: [], payment: null, activation: null },
    copiedKeys: [],
  };
}

function assertSkipReason(input: ValidationInput) {
  if (input.skipStock && !input.skipStock.reason.trim()) {
    throw new HTTPException(400, { message: "Alasan wajib diisi untuk validasi tanpa potong stok" });
  }
}

/**
 * Pratinjau: menjalankan seluruh efek samping di transaksi yang SELALU dibatalkan, sehingga yang ditampilkan
 * persis yang akan terjadi (kode pembayaran, jatuh tempo, fee, kekurangan stok, bentrok port) tanpa mengubah data.
 */
export async function previewValidation(c: Context<AuthedEnv>, workOrderId: string, input: ValidationInput = {}): Promise<ValidationPreview> {
  assertSkipReason(input);
  const [head] = await db.select().from(workOrders).where(eq(workOrders.id, workOrderId));
  if (!head) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
  const checklist = woChecklist(head.type, head.submission ?? {});
  const blockers: string[] = [];
  if (head.status !== "submitted") blockers.push(`Work order berstatus "${head.status}"; hanya yang menunggu validasi bisa divalidasi`);
  blockers.push(...validationBlockers(head.type, head.submission ?? {}));
  const base = { workOrderId: head.id, code: head.code, type: head.type, status: head.status, checklist };
  if (blockers.length) return { ...base, ready: false, blockers, effects: null };

  let effects: ValidationEffects | null = null;
  try {
    await db.transaction(async (tx) => {
      const wo = await lockWorkOrder(tx, workOrderId);
      if (wo.status !== "submitted") {
        blockers.push("Status work order berubah; muat ulang halaman");
        throw new PreviewRollback();
      }
      const ctx = await newCtx(c, tx, { ...wo, submission: parseSubmission(wo) }, input, true);
      effects = ctx.effects;
      try {
        await HANDLERS[wo.type](ctx);
        await networkEffect(ctx, wo.subscriptionId);
      } catch (e) {
        if (e instanceof PreviewRollback) throw e;
        blockers.push(describeError(e));
      }
      blockers.push(...ctx.blockers);
      throw new PreviewRollback();
    });
  } catch (e) {
    if (!(e instanceof PreviewRollback)) throw e;
  }
  return { ...base, ready: blockers.length === 0, blockers, effects };
}

/** Ringkasan efek untuk catatan event & audit. */
export function summarizeEffects(e: ValidationEffects): string[] {
  const lines: string[] = [];
  if (e.activation) lines.push(`Layanan aktif sejak ${formatDateId(e.activation.psbDate)}${e.activation.nextDueDate ? `, jatuh tempo ${formatDateId(e.activation.nextDueDate)}` : " (fasum)"}`);
  if (e.payment) lines.push(`Pembayaran ${formatRupiah(e.payment.amount)} (${PAYMENT_METHOD_LABELS[e.payment.method]}) ke ${e.payment.accountName}${e.payment.code ? ` · ${e.payment.code}` : ""}`);
  lines.push(...e.onu, ...e.topology);
  if (e.stock) lines.push(e.stock.skipped ? "Stok tidak dipotong (dicatat untuk dikoreksi)" : `Stok ${e.stock.mode === "consume" ? "dipotong" : "dikembalikan"}: ${e.stock.lines.length} barang`);
  if (e.fees.length) lines.push(`Fee dicatat: ${e.fees.map((f) => `${f.staffName ?? "-"} ${formatRupiah(f.amount)}`).join(", ")}`);
  if (e.powerReadings) lines.push(`${e.powerReadings} pengukuran redaman dicatat`);
  if (e.photos) lines.push(`${e.photos} foto ditautkan`);
  return lines;
}

/**
 * Validasi WO (submitted -> validated -> closed) beserta seluruh efek sampingnya. Pemanggil (route) wajib
 * memanggil assertCanValidate lebih dulu.
 */
export async function validateWorkOrder(c: Context<AuthedEnv>, workOrderId: string, input: ValidationInput = {}): Promise<ValidationResult> {
  assertSkipReason(input);
  const copiedKeys: string[] = [];
  let reachedApply = false;

  let out;
  try {
    out = await db.transaction(async (tx) => {
      const wo = await lockWorkOrder(tx, workOrderId);
      if (wo.status !== "submitted") {
        throw new HTTPException(409, {
          message: wo.status === "validated" || wo.status === "closed" ? "Work order ini sudah divalidasi" : `Work order berstatus "${wo.status}" tidak bisa divalidasi`,
        });
      }
      const missing = validationBlockers(wo.type, wo.submission ?? {});
      if (missing.length) throw new HTTPException(400, { message: `Data belum lengkap: ${missing.join(", ")}` });
      reachedApply = true;

      const ctx = await newCtx(c, tx, { ...wo, submission: parseSubmission(wo) }, input, false);
      ctx.copiedKeys = copiedKeys;
      await HANDLERS[wo.type](ctx);
      await networkEffect(ctx, wo.subscriptionId);

      for (const note of ctx.effects.notes) await recordWoEvent(c, tx, { workOrderId, fromStatus: "submitted", toStatus: "submitted", note });
      for (const review of ctx.effects.review) await recordWoEvent(c, tx, { workOrderId, fromStatus: "submitted", toStatus: "submitted", note: `Perlu ditinjau: ${review}` });

      const summary = summarizeEffects(ctx.effects);
      const user = c.get("user");
      const [validated] = await tx
        .update(workOrders)
        .set({ status: "validated", validatedBy: user.id, validatedAt: ctx.now })
        .where(eq(workOrders.id, workOrderId))
        .returning();
      await recordWoEvent(c, tx, { workOrderId, fromStatus: "submitted", toStatus: "validated", note: `Divalidasi oleh ${user.name}${summary.length ? `: ${summary.join("; ")}` : ""}`.slice(0, 2000) });

      const hookCtx: ValidatedHookContext = { tx, workOrder: validated!, actor: ctx.actor, c, effects: ctx.effects };
      const active = hooksFor(wo.type);
      for (const h of active) await h.inTransaction?.(hookCtx);

      const [closed] = await tx.update(workOrders).set({ status: "closed", closedAt: ctx.now }).where(eq(workOrders.id, workOrderId)).returning();
      await recordWoEvent(c, tx, { workOrderId, fromStatus: "validated", toStatus: "closed", note: "Ditutup otomatis setelah semua efek validasi berhasil" });
      await log(ctx, {
        action: "work_order.validate",
        entityType: "work_order",
        entityId: workOrderId,
        before: { status: "submitted" },
        after: { status: "closed", validatedBy: user.id, effects: ctx.effects },
      });

      return { plan: ctx.after, effects: ctx.effects, wo: closed!, actor: ctx.actor, active };
    });
  } catch (e) {
    if (copiedKeys.length) await deleteStoredFiles(copiedKeys);
    if (reachedApply) await recordValidationFailure(c, workOrderId, describeError(e));
    throw e;
  }

  const afterCommit = await runAfterCommit(c, out.wo, out.plan, out.active, { workOrder: out.wo, actor: out.actor, c, effects: out.effects });
  return { workOrderId, effects: out.effects, afterCommit };
}

/** Event "Validasi gagal" di timeline (di luar transaksi yang dibatalkan). Kegagalan mencatat tidak boleh menimpa error asli. */
async function recordValidationFailure(c: Context<AuthedEnv>, workOrderId: string, message: string) {
  try {
    await db.transaction(async (tx) => {
      await recordWoEvent(c, tx, { workOrderId, fromStatus: "submitted", toStatus: "submitted", note: `Validasi gagal: ${message}`.slice(0, 1000) });
      await writeAudit(tx, actorFor(c), { action: "work_order.validate_failed", entityType: "work_order", entityId: workOrderId, after: { message } });
    });
  } catch (e) {
    console.error("[validasi-wo] Gagal mencatat kegagalan validasi:", e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------------------
// Setelah commit
// ---------------------------------------------------------------------------

async function runAfterCommit(
  c: Context<AuthedEnv>,
  wo: WorkOrderRow,
  plan: AfterCommitPlan,
  active: ValidatedHook[],
  hookContext: Omit<ValidatedHookContext, "tx">,
): Promise<AfterCommitReport> {
  const report: AfterCommitReport = { network: [], activationMessage: null, hooks: [], messages: [] };
  const actorUserId = c.get("user").id;

  if (plan.payment) await afterPaymentCommitted(plan.payment, actorUserId);

  const mode = (await getSetting("mikrotik")).dryRun ? "dry_run" : "live";
  for (const n of plan.network) {
    let queued = true;
    try {
      await enqueueNetworkAction({ action: n.action, subscriptionId: n.subscriptionId, reason: "manual", actorUserId });
    } catch (e) {
      queued = false;
      console.error("[validasi-wo] Gagal mengantrekan aksi jaringan", n.action, e instanceof Error ? e.message : e);
    }
    report.network.push({ ...n, mode, queued });
  }

  if (plan.activation) {
    const a = plan.activation;
    try {
      const result = await db.transaction((tx) =>
        enqueueTemplateMessage(
          {
            templateKey: "AKTIVASI",
            to: { type: "customer", customerId: a.customerId },
            variables: { paket: a.packageName ?? "-", jatuh_tempo: a.nextDueDate ? formatDateId(a.nextDueDate, "dd/mmm/yy") : "-" },
            ref: { type: "work_order", id: wo.id },
            dedupeKey: `wo:${wo.id}:aktivasi`,
          },
          { tx, c },
        ),
      );
      report.activationMessage = {
        ok: true,
        // Pesan manual atau yang ditahan (kirim otomatis mati) harus dikirim manusia: tampilkan teks + wa.me.
        mode: result.message.channel === "manual" || result.message.status === "held" ? "manual" : "auto",
        status: result.message.status,
        text: result.text,
        waMeLink: result.waMeLink,
        messageId: result.message.id,
      };
    } catch (e) {
      report.activationMessage = { ok: false, error: e instanceof HTTPException ? e.message : "Pesan aktivasi gagal dibuat" };
    }
  }

  for (const h of active) {
    if (!h.afterCommit) continue;
    try {
      const hookResult = await h.afterCommit(hookContext);
      if (hookResult?.messages) report.messages.push(...hookResult.messages);
      report.hooks.push({ ok: true });
    } catch (e) {
      console.error("[validasi-wo] Hook setelah commit gagal:", e instanceof Error ? e.message : e);
      report.hooks.push({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// Antrean "Menunggu validasi"
// ---------------------------------------------------------------------------

export interface PendingValidationFilter {
  type?: WoType[];
  areaId?: string;
  technicianId?: string;
}

/** Status WO yang bisa dikembalikan/divalidasi: hanya submitted. */
export async function listPendingValidation(filter: PendingValidationFilter = {}) {
  const conds = [sql`${workOrders.status} = 'submitted'`];
  if (filter.type?.length) conds.push(inArray(workOrders.type, filter.type));
  if (filter.areaId) conds.push(eq(workOrders.areaId, filter.areaId));
  if (filter.technicianId) {
    conds.push(sql`exists (select 1 from work_order_assignees x where x.work_order_id = ${workOrders.id} and x.staff_id = ${filter.technicianId})`);
  }
  const rows = await db
    .select({
      id: workOrders.id,
      code: workOrders.code,
      type: workOrders.type,
      title: workOrders.title,
      priority: workOrders.priority,
      submittedAt: workOrders.submittedAt,
      scheduledDate: workOrders.scheduledDate,
      areaId: workOrders.areaId,
      areaName: sql<string | null>`(select a.name from areas a where a.id = ${workOrders.areaId})`,
      customerCode: sql<string | null>`(select cu.code from customers cu where cu.id = ${workOrders.customerId})`,
      customerName: sql<string | null>`(select cu.name from customers cu where cu.id = ${workOrders.customerId})`,
      assignees: sql<{ staffId: string; name: string }[]>`coalesce((
        select json_agg(json_build_object('staffId', a.staff_id, 'name', s.name) order by a.is_lead desc, s.name)
        from work_order_assignees a join staff s on s.id = a.staff_id where a.work_order_id = ${workOrders.id}), '[]'::json)`,
      submission: workOrders.submission,
    })
    .from(workOrders)
    .where(and(...conds))
    .orderBy(sql`${workOrders.submittedAt} asc nulls last`, workOrders.createdAt);
  return rows.map(({ submission, ...r }) => ({
    ...r,
    typeLabel: WO_TYPE_LABELS[r.type],
    missing: validationBlockers(r.type, submission ?? {}).length,
  }));
}

export async function countPendingValidation(): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(workOrders).where(eq(workOrders.status, "submitted"));
  return row?.n ?? 0;
}
