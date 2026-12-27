/**
 * Tulis rencana pelanggan ke database dalam SATU transaksi (pola sama dengan migrasi topologi).
 * Dry-run menjalankan semua perintah (constraint DB ikut teruji), lalu di-rollback.
 *
 * Sebelum menulis, setiap pelanggan dicocokkan dengan isi database: ODP & port harus sudah ada
 * (hasil migrasi topologi), paket harus ada, dan port ODP / slot ONU / username PPPoE / SN ONU
 * tidak boleh dipakai layanan pelanggan lain. Pelanggaran dicatat sebagai error; bila ada error,
 * transaksi di-rollback walaupun dengan --apply (tidak ada yang disimpan).
 *
 * Idempoten: pelanggan dicari lewat ID lamanya. Yang sudah ada dilewati, kecuali dengan opsi
 * update (nilai dari sheet menimpa nilai di database). Password PPPoE tidak pernah dicatat
 * di log maupun audit; yang disimpan hanya bentuk terenkripsinya.
 */
import { parseAssetCode } from "@omvi/core";
import { and, eq, isNull, ne, sql, type DbOrTx } from "@omvi/db";
import { areas, auditLogs, customers, odpPorts, odps, onuDevices, ontModels, packages, ponPorts, powerReadings, staff, subscriptions } from "@omvi/db/schema";
import { DryRunRollback, emptyChanges, MIGRATION_ACTOR, savePhotos, type EntityChanges } from "../db-helpers";
import type { Issues } from "../issues";
import { isUnusedBrand, looksLikeSerialNumber, matchOntModel, modelKey } from "../ont-models";
import { CLI_WORDING, type Wording } from "../wording";
import { cellOf, type CustomerPlan, type PlannedCustomer } from "./extract";

export interface CustomerApplyOptions {
  /** Timpa data pelanggan yang sudah ada dengan nilai dari sheet. */
  update?: boolean;
  /** Jalankan lalu rollback (default true). */
  dryRun?: boolean;
  /**
   * Menghasilkan password PPPoE lama dalam bentuk terenkripsi (dipanggil per layanan supaya IV
   * berbeda). null = password dikosongkan untuk layanan baru, dan tidak diubah saat --update.
   */
  encryptPppoePassword?: (() => string) | null;
  /** Teks pesan (bawaan CLI). */
  wording?: Wording;
}

export interface CustomerApplyResult {
  dryRun: boolean;
  /** true bila ada error terhadap isi database: semuanya di-rollback. */
  blocked: boolean;
  customers: EntityChanges;
  subscriptions: EntityChanges;
  /** created = ONU baru, updated = ONU lama yang dipasangkan / diubah statusnya, skipped = dipakai apa adanya. */
  onus: EntityChanges;
  /** Jumlah layanan per status setelah migrasi (hanya yang ditulis). */
  statuses: Record<"active" | "isolated" | "fasum" | "pending_install", number>;
  /** ONU yang dibuat dengan kode aset sementara MIG-<SN>. */
  temporaryAssetCodes: number;
  /** Jumlah layanan yang kredensial PPPoE-nya terisi (hitungan saja, bukan nilainya). */
  pppoeFilled: number;
  photos: number;
  powerReadings: number;
  /** Redaman hasil migrasi lama berlabel "install" yang dilabeli ulang "migration" (hanya --update). */
  relabeledReadings: number;
}

interface PackageRow {
  id: string;
  name: string;
  price: number;
}
interface ModelRow {
  id: string;
  name: string;
  prefix: string;
}
interface Topology {
  odpPortId: string;
  ponPortId: string | null;
}
interface OnuChoice {
  /** ONU yang sudah ada di database. */
  existing: { id: string; status: string; issuedAt: string | null } | null;
  /** ONU baru yang akan dibuat. */
  create: { model: ModelRow; assetCode: string; temporary: boolean } | null;
}

export async function applyCustomers(db: DbOrTx, plan: CustomerPlan, issues: Issues, options: CustomerApplyOptions = {}): Promise<CustomerApplyResult> {
  const dryRun = options.dryRun ?? true;
  try {
    return await db.transaction(async (tx) => {
      const result = await applyCustomersTx(tx, plan, issues, { ...options, dryRun });
      if (dryRun || result.blocked) throw new DryRunRollback(result);
      return result;
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result as CustomerApplyResult;
    throw e;
  }
}

/**
 * Isi migrasi di dalam transaksi yang sudah ada. Bila hasilnya blocked, pemanggil WAJIB
 * me-rollback transaksi (applyCustomers melakukannya otomatis).
 */
export async function applyCustomersTx(
  tx: DbOrTx,
  plan: CustomerPlan,
  issues: Issues,
  options: CustomerApplyOptions & { dryRun: boolean },
): Promise<CustomerApplyResult> {
  const update = options.update ?? false;
  const encrypt = options.encryptPppoePassword ?? null;
  const result: CustomerApplyResult = {
    dryRun: options.dryRun,
    blocked: false,
    customers: emptyChanges(),
    subscriptions: emptyChanges(),
    onus: emptyChanges(),
    statuses: { active: 0, isolated: 0, fasum: 0, pending_install: 0 },
    temporaryAssetCodes: 0,
    pppoeFilled: 0,
    photos: 0,
    powerReadings: 0,
    relabeledReadings: 0,
  };
  const errorsBefore = issues.count("error");
  const audit = (action: string, entityType: string, entityId: string, after: unknown, before?: unknown) =>
    tx.insert(auditLogs).values({ actorLabel: MIGRATION_ACTOR, action, entityType, entityId, after, ...(before === undefined ? {} : { before }) });

  // ----- Data acuan -----
  const packageRows: PackageRow[] = await tx.select({ id: packages.id, name: packages.name, price: packages.price }).from(packages);
  const packageByKey = new Map(packageRows.map((p) => [modelKey(p.name), p]));
  const models: ModelRow[] = await tx.select({ id: ontModels.id, name: ontModels.name, prefix: ontModels.prefix }).from(ontModels);
  const staffRows = await tx.select({ id: staff.id, name: staff.name }).from(staff);
  const staffByName = new Map<string, string | null>();
  for (const s of staffRows) {
    const key = s.name.trim().toLowerCase();
    staffByName.set(key, staffByName.has(key) ? null : s.id); // nama ganda: tidak dipilih
  }
  checkPackageList(plan, packageByKey, issues);
  checkModemOptions(plan, models, issues);

  const topologyCache = new Map<string, Topology | null>();
  const usedAssetCodes = new Set<string>();

  for (const c of plan.customers) {
    const errors = issues.count("error");
    const [existing] = await tx.select().from(customers).where(eq(customers.code, c.code));
    if (existing && !update) {
      result.customers.skipped.push(c.code);
      continue;
    }

    // ----- Pemeriksaan terhadap isi database -----
    const pkg = packageByKey.get(modelKey(c.packageName)) ?? null;
    if (!pkg) {
      issues.error(cellOf(c, "package"), `Paket "${c.packageName}" tidak ada di tabel paket. Tambahkan di Pengaturan > Paket layanan (menu Pengaturan, kartu "Paket layanan"), lalu jalankan ulang`, c.code);
    } else if (!c.isFasum && c.sheetPrice !== null && c.sheetPrice !== pkg.price) {
      issues.warn(cellOf(c, "price"), `Harga di sheet ${c.sheetPrice} berbeda dengan harga paket ${pkg.name} (${pkg.price}); tagihan memakai harga paket`, c.code);
    }
    const topo = await resolveTopology(tx, c, issues, topologyCache);
    if (topo) await checkLiveConflicts(tx, c, topo, issues);
    const onu = c.onu ? await chooseOnu(tx, c, models, usedAssetCodes, issues, (options.wording ?? CLI_WORDING).missingModelAdvice) : { existing: null, create: null };
    if (c.phone) {
      const [samePhone] = await tx
        .select({ code: customers.code })
        .from(customers)
        .where(and(eq(customers.phone, c.phone), ne(customers.code, c.code)))
        .limit(1);
      if (samePhone) issues.warn(cellOf(c, "phone"), `Nomor telepon sama dengan pelanggan ${samePhone.code} yang sudah ada di database`, c.code);
    }
    if (issues.count("error") > errors || !pkg || !topo) continue; // pelanggan bermasalah tidak ditulis

    // ----- Pelanggan -----
    const customerValues = {
      code: c.code,
      idStrategy: "legacy-odp-port",
      name: c.name,
      phone: c.phone,
      address: c.address,
      location: c.location,
      locationRaw: c.locationRaw,
      closingByStaffId: c.closingByLabel ? (staffByName.get(c.closingByLabel.toLowerCase()) ?? null) : null,
      closingByLabel: c.closingByLabel,
      cashbackProgram: c.cashbackProgram,
      notes: c.notes,
    };
    let customerId: string;
    if (existing) {
      customerId = existing.id;
      await tx.update(customers).set({ ...customerValues, updatedAt: new Date() }).where(eq(customers.id, customerId));
      await audit("customer.update", "customer", customerId, customerSummary(c), customerSummaryOf(existing));
      result.customers.updated.push(c.code);
    } else {
      const [created] = await tx.insert(customers).values(customerValues).returning({ id: customers.id });
      customerId = created!.id;
      await audit("customer.create", "customer", customerId, customerSummary(c));
      result.customers.created.push(c.code);
    }

    // ----- ONU -----
    let onuDeviceId: string | null = null;
    if (onu.existing) {
      onuDeviceId = onu.existing.id;
      if (onu.existing.status !== "installed") {
        const issuedAt = onu.existing.issuedAt ?? c.onu!.issuedAt ?? c.psbDate;
        await tx.update(onuDevices).set({ status: "installed", issuedAt, updatedAt: new Date() }).where(eq(onuDevices.id, onuDeviceId));
        await audit("onu.update", "onu_device", onuDeviceId, { gponSn: c.onu!.sn, status: "installed", customer: c.code }, { status: onu.existing.status });
        result.onus.updated.push(c.onu!.sn);
      } else {
        result.onus.skipped.push(c.onu!.sn);
      }
    } else if (onu.create) {
      const { model, assetCode, temporary } = onu.create;
      const [created] = await tx
        .insert(onuDevices)
        .values({
          assetCode,
          modelId: model.id,
          gponSn: c.onu!.sn,
          status: "installed",
          receivedAt: c.onu!.receivedAt,
          issuedAt: c.onu!.issuedAt ?? c.psbDate,
          notes: temporary
            ? `Dibuat oleh migrasi spreadsheet (pelanggan ${c.code}); kode aset sementara, belum tercatat di MASTER DB ONT`
            : `Dibuat oleh migrasi spreadsheet (pelanggan ${c.code})`,
        })
        .returning({ id: onuDevices.id });
      onuDeviceId = created!.id;
      // Counter kode aset per model tidak boleh tertinggal dari kode aset yang sudah terpakai. Yang
      // dinaikkan counter model pemilik PREFIX kode aset (dari MASTER DB ONT), yang bisa berbeda
      // dengan model ONU dari Versi Modem.
      const parsed = temporary ? null : parseAssetCode(assetCode);
      const counterModel = parsed ? models.find((m) => m.prefix.toUpperCase() === parsed.prefix) : undefined;
      if (parsed && counterModel) {
        await tx
          .update(ontModels)
          .set({ lastNumber: sql`greatest(${ontModels.lastNumber}, ${parsed.sequence})` })
          .where(eq(ontModels.id, counterModel.id));
      }
      await audit("onu.create", "onu_device", onuDeviceId, { assetCode, gponSn: c.onu!.sn, model: model.name, status: "installed", customer: c.code });
      result.onus.created.push(c.onu!.sn);
      if (temporary) result.temporaryAssetCodes++;
    }

    // ----- Layanan -----
    const subscriptionValues = {
      customerId,
      packageId: pkg.id,
      status: c.status,
      isFasum: c.isFasum,
      odpPortId: topo.odpPortId,
      ponPortId: topo.ponPortId,
      onuIndex: c.onuIndex,
      onuDeviceId,
      pppoeUsername: c.code,
      psbDate: c.psbDate,
      activatedAt: c.activatedAt,
      nextDueDate: c.nextDueDate,
      isolatedSince: c.isolatedSince,
    };
    const passwordEnc = encrypt ? encrypt() : null;
    const [existingSub] = existing
      ? await tx
          .select({ id: subscriptions.id, status: subscriptions.status, packageId: subscriptions.packageId, nextDueDate: subscriptions.nextDueDate })
          .from(subscriptions)
          .where(and(eq(subscriptions.customerId, customerId), eq(subscriptions.pppoeUsername, c.code), ne(subscriptions.status, "terminated")))
          .limit(1)
      : [];
    let subscriptionId: string;
    if (existingSub) {
      subscriptionId = existingSub.id;
      await tx
        .update(subscriptions)
        .set({ ...subscriptionValues, ...(passwordEnc ? { pppoePasswordEnc: passwordEnc } : {}), updatedAt: new Date() })
        .where(eq(subscriptions.id, subscriptionId));
      await audit("subscription.update", "subscription", subscriptionId, subscriptionSummary(c, pkg, passwordEnc !== null), {
        status: existingSub.status,
        packageId: existingSub.packageId,
        nextDueDate: existingSub.nextDueDate,
      });
      result.subscriptions.updated.push(c.code);
    } else {
      const [created] = await tx
        .insert(subscriptions)
        .values({ ...subscriptionValues, pppoePasswordEnc: passwordEnc })
        .returning({ id: subscriptions.id });
      subscriptionId = created!.id;
      await audit("subscription.create", "subscription", subscriptionId, subscriptionSummary(c, pkg, passwordEnc !== null));
      result.subscriptions.created.push(c.code);
    }
    if (passwordEnc) result.pppoeFilled++;
    result.statuses[c.isFasum ? "fasum" : c.status]++;

    // ----- Foto & redaman instalasi -----
    const photosOf = (owner: "customer" | "subscription") => c.attachments.filter((a) => a.owner === owner).map(({ kind, url }) => ({ kind, url }));
    result.photos += await savePhotos(tx, "customer", customerId, photosOf("customer"));
    result.photos += await savePhotos(tx, "subscription", subscriptionId, photosOf("subscription"));
    // Migrasi lama menyimpan redaman sheet sebagai "install": labeli ulang dulu supaya tidak jadi baseline
    result.relabeledReadings += await relabelMigratedReadings(tx, subscriptionId, c.measuredAt);
    result.powerReadings += await saveOnuReadings(tx, subscriptionId, c);
  }

  result.blocked = issues.count("error") > errorsBefore;
  return result;
}

// ---------------------------------------------------------------------------
// Pemeriksaan

/** Port ODP & PON port layanan dari topologi yang sudah dimigrasi. */
async function resolveTopology(tx: DbOrTx, c: PlannedCustomer, issues: Issues, cache: Map<string, Topology | null>): Promise<Topology | null> {
  const key = `${c.odpCode}#${c.odpPort}`;
  if (cache.has(key)) {
    const cached = cache.get(key)!;
    if (!cached) issues.error(cellOf(c, "port"), `Port ${c.odpCode}/${c.odpPort} tidak bisa dipakai (lihat error sebelumnya)`, c.code);
    return cached;
  }
  const [odp] = await tx.select({ id: odps.id }).from(odps).where(eq(odps.code, c.odpCode));
  if (!odp) {
    issues.error(cellOf(c, "odp"), `ODP ${c.odpCode} belum ada di database; jalankan migrasi topologi dulu`, c.code);
    cache.set(key, null);
    return null;
  }
  const [port] = await tx
    .select({ id: odpPorts.id })
    .from(odpPorts)
    .where(and(eq(odpPorts.odpId, odp.id), eq(odpPorts.portNo, c.odpPort)));
  if (!port) {
    issues.error(cellOf(c, "port"), `Port ${c.odpPort} ODP ${c.odpCode} tidak ada di database`, c.code);
    cache.set(key, null);
    return null;
  }
  const [area] = await tx
    .select({ id: areas.id, ponPortId: areas.ponPortId, ponCode: ponPorts.code })
    .from(areas)
    .leftJoin(ponPorts, eq(ponPorts.id, areas.ponPortId))
    .where(eq(areas.shortCode, c.areaShortCode));
  let ponPortId: string | null = null;
  if (!area) {
    issues.error(cellOf(c, "odp"), `Area ${c.areaShortCode} (dari kode ODP) tidak ada di database`, c.code);
    cache.set(key, null);
    return null;
  }
  if (!area.ponPortId) {
    issues.warn(cellOf(c, "odp"), `Area ${c.areaShortCode} belum terhubung ke PON port; PON layanan dikosongkan`, c.code);
  } else if (area.ponCode !== c.ponCode) {
    issues.error(cellOf(c, "odp"), `Kode ODP menunjuk PON ${c.ponCode}, tetapi area ${c.areaShortCode} di database memakai PON ${area.ponCode}`, c.code);
    cache.set(key, null);
    return null;
  } else {
    ponPortId = area.ponPortId;
  }
  const topo = { odpPortId: port.id, ponPortId };
  cache.set(key, topo);
  return topo;
}

/** Port ODP, slot ONU & username PPPoE tidak boleh dipakai layanan aktif milik pelanggan lain. */
async function checkLiveConflicts(tx: DbOrTx, c: PlannedCustomer, topo: Topology, issues: Issues): Promise<void> {
  const live = and(ne(subscriptions.status, "terminated"), ne(customers.code, c.code));
  const owner = (where: ReturnType<typeof and>) =>
    tx
      .select({ code: customers.code })
      .from(subscriptions)
      .innerJoin(customers, eq(customers.id, subscriptions.customerId))
      .where(and(live, where))
      .limit(1)
      .then((r) => r[0]?.code ?? null);

  const portOwner = await owner(eq(subscriptions.odpPortId, topo.odpPortId));
  if (portOwner) issues.error(cellOf(c, "port"), `Port ${c.odpCode}/${c.odpPort} di database sudah dipakai layanan pelanggan ${portOwner}`, c.code);
  if (topo.ponPortId && c.onuIndex !== null) {
    const slotOwner = await owner(and(eq(subscriptions.ponPortId, topo.ponPortId), eq(subscriptions.onuIndex, c.onuIndex)));
    if (slotOwner) issues.error(cellOf(c, "onu"), `Nomor ONU ${c.onuIndex} di PON ${c.ponCode} sudah dipakai layanan pelanggan ${slotOwner}`, c.code);
  }
  const pppoeOwner = await owner(eq(subscriptions.pppoeUsername, c.code));
  if (pppoeOwner) issues.error(cellOf(c, "code"), `Username PPPoE ${c.code} sudah dipakai layanan pelanggan ${pppoeOwner}`, c.code);
}

/** ONU yang dipakai: yang sudah ada (cari lewat SN) atau dibuat baru dengan model dari Versi Modem. */
async function chooseOnu(
  tx: DbOrTx,
  c: PlannedCustomer,
  models: ModelRow[],
  usedAssetCodes: Set<string>,
  issues: Issues,
  missingModelAdvice: string,
): Promise<OnuChoice> {
  const planned = c.onu!;
  const [device] = await tx
    .select({ id: onuDevices.id, status: onuDevices.status, issuedAt: onuDevices.issuedAt, modelId: onuDevices.modelId })
    .from(onuDevices)
    .where(eq(onuDevices.gponSn, planned.sn));
  if (device) {
    const [user] = await tx
      .select({ code: customers.code })
      .from(subscriptions)
      .innerJoin(customers, eq(customers.id, subscriptions.customerId))
      .where(and(eq(subscriptions.onuDeviceId, device.id), ne(subscriptions.status, "terminated"), ne(customers.code, c.code)))
      .limit(1);
    if (user) {
      issues.error(cellOf(c, "sn"), `ONU ${planned.sn} di database sudah terpasang di layanan pelanggan ${user.code}`, c.code);
      return { existing: null, create: null };
    }
    if (device.status === "faulty" || device.status === "lost") {
      issues.warn(cellOf(c, "sn"), `ONU ${planned.sn} berstatus "${device.status}" di database; diubah menjadi terpasang`, c.code);
    }
    const sheetModel = matchOntModel(planned.modelText, models);
    if (sheetModel && sheetModel.id !== device.modelId) {
      issues.warn(cellOf(c, "model"), `Versi Modem "${planned.modelText}" berbeda dengan model ONU ${planned.sn} di database; data ONU tidak diubah`, c.code);
    }
    return { existing: device, create: null };
  }

  const model = matchOntModel(planned.modelText, models) ?? matchOntModel(planned.stockModel, models);
  if (!model) {
    const label = planned.modelText ?? planned.stockModel;
    issues.warn(
      cellOf(c, "model"),
      label
        ? `Versi Modem "${label}" tidak dikenali di tabel model ONT; ONU ${planned.sn} tidak dibuat (${missingModelAdvice})`
        : `Model ONU ${planned.sn} tidak diketahui; ONU tidak dibuat`,
      c.code,
    );
    return { existing: null, create: null };
  }
  let assetCode = planned.assetCode;
  if (assetCode) {
    const [taken] = await tx.select({ sn: onuDevices.gponSn }).from(onuDevices).where(eq(onuDevices.assetCode, assetCode));
    if (taken || usedAssetCodes.has(assetCode.toUpperCase())) {
      issues.warn(cellOf(c, "sn"), `Kode aset ${assetCode} sudah dipakai ONU lain di database; ONU ${planned.sn} memakai kode sementara`, c.code);
      assetCode = null;
    }
  }
  const temporary = !assetCode;
  const code = assetCode ?? `MIG-${planned.sn}`;
  usedAssetCodes.add(code.toUpperCase());
  return { existing: null, create: { model, assetCode: code, temporary } };
}

/** Isi tab "Daftar paket" dibandingkan dengan tabel paket. */
function checkPackageList(plan: CustomerPlan, packageByKey: Map<string, PackageRow>, issues: Issues): void {
  for (const p of plan.sheetPackages) {
    const db = packageByKey.get(modelKey(p.name));
    if (!db) issues.warn(p.where, `Paket "${p.name}" di sheet tidak ada di tabel paket`);
    else if (p.price !== null && p.price !== db.price) issues.warn(p.where, `Harga paket "${p.name}" di sheet ${p.price}, di database ${db.price}`);
  }
}

/** Pilihan Versi Modem (Bank Name) yang belum punya pasangan di tabel model ONT. */
function checkModemOptions(plan: CustomerPlan, models: ModelRow[], issues: Issues): void {
  for (const o of plan.modemOptions) {
    // Fiberhome tidak dipakai (tidak perlu dilaporkan); isian mirip serial number sudah diperingatkan saat ekstraksi
    if (isUnusedBrand(o.value) || looksLikeSerialNumber(o.value)) continue;
    if (!matchOntModel(o.value, models)) issues.info(o.where, `Pilihan Versi Modem "${o.value}" belum ada di tabel model ONT`);
  }
}

// ---------------------------------------------------------------------------
// Penulisan

/**
 * Redaman sheet BUKAN baseline (keputusan owner #102): disimpan dengan sumber "migration" yang diabaikan semua
 * query baseline NOC. Migrasi versi lama menyimpannya sebagai "install"; baris itu dikenali dari ketiadaan
 * work order DAN waktu ukur yang sama dengan waktu ukur di sheet. Syarat waktu ukur wajib: provisioning OLT
 * tanpa WO juga menyimpan "install" dengan work_order_id null, tetapi waktu ukurnya bukan waktu dari sheet.
 */
async function relabelMigratedReadings(tx: DbOrTx, subscriptionId: string, sheetMeasuredAt: Date | null): Promise<number> {
  if (!sheetMeasuredAt) return 0;
  const rows = await tx
    .update(powerReadings)
    .set({ source: "migration" })
    .where(
      and(
        eq(powerReadings.nodeType, "subscription"),
        eq(powerReadings.nodeId, subscriptionId),
        eq(powerReadings.source, "install"),
        isNull(powerReadings.workOrderId),
        eq(powerReadings.measuredAt, sheetMeasuredAt),
      ),
    )
    .returning({ id: powerReadings.id });
  return rows.length;
}

/** Redaman ONU dari sheet (TX/RX) dengan sumber "migration". Diganti bila migrasi diulang. */
async function saveOnuReadings(tx: DbOrTx, subscriptionId: string, c: PlannedCustomer): Promise<number> {
  if (!c.measuredAt) return 0;
  const rows = [
    ...(c.txDbm !== null ? [{ kind: "onu_tx" as const, valueDbm: c.txDbm }] : []),
    ...(c.rxDbm !== null ? [{ kind: "onu_rx" as const, valueDbm: c.rxDbm }] : []),
  ];
  await tx
    .delete(powerReadings)
    .where(
      and(
        eq(powerReadings.nodeType, "subscription"),
        eq(powerReadings.nodeId, subscriptionId),
        eq(powerReadings.source, "migration"),
        eq(powerReadings.measuredAt, c.measuredAt),
      ),
    );
  if (!rows.length) return 0;
  await tx
    .insert(powerReadings)
    .values(rows.map((r) => ({ ...r, nodeType: "subscription" as const, nodeId: subscriptionId, portNo: null, source: "migration" as const, measuredAt: c.measuredAt! })));
  return rows.length;
}

/** Ringkasan untuk audit log. */
function customerSummary(c: PlannedCustomer) {
  return {
    code: c.code,
    name: c.name,
    phone: c.phone,
    closingByLabel: c.closingByLabel,
    source: `${c.source.sheet} baris ${c.source.row}`,
  };
}

function customerSummaryOf(row: typeof customers.$inferSelect) {
  return { code: row.code, name: row.name, phone: row.phone, closingByLabel: row.closingByLabel };
}

function subscriptionSummary(c: PlannedCustomer, pkg: PackageRow, hasPppoePassword: boolean) {
  return {
    code: c.code,
    package: pkg.name,
    status: c.status,
    isFasum: c.isFasum,
    odp: c.odpCode,
    odpPort: c.odpPort,
    onuIndex: c.onuIndex,
    onuSn: c.onu?.sn ?? null,
    psbDate: c.psbDate,
    nextDueDate: c.nextDueDate,
    isolatedSince: c.isolatedSince,
    hasPppoePassword,
    source: `${c.source.sheet} baris ${c.source.row}`,
  };
}
