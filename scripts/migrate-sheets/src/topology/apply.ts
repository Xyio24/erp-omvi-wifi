/**
 * Tulis rencana topologi ke database dalam SATU transaksi.
 * Dry-run menjalankan semua perintah (constraint DB ikut teruji), lalu di-rollback.
 *
 * Idempoten: entitas dicari lewat kodenya. Yang sudah ada dilewati,
 * kecuali dengan opsi update (nilai dari sheet menimpa nilai di database).
 */
import { and, eq, inArray, sql, type Db, type DbOrTx } from "@omvi/db";
import {
  areas,
  attachments,
  auditLogs,
  odpPorts,
  odps,
  olts,
  ponPorts,
  powerReadings,
  rkPorts,
  rks,
  staff,
  staffRoles,
} from "@omvi/db/schema";
import { parsePonCode } from "@omvi/core";
import type { PlannedOdp, PlannedPhoto, PlannedRk, TopologyPlan } from "./extract";

export const MIGRATION_ACTOR = "migrasi-spreadsheet";

export interface ApplyOptions {
  /** Nama OLT tujuan. Kosong: pakai satu-satunya OLT yang ada, atau buat "OLT Utama". */
  oltName?: string | null;
  /** Timpa data yang sudah ada dengan nilai dari sheet. */
  update?: boolean;
  /** Jalankan lalu rollback (default true). */
  dryRun?: boolean;
}

export interface EntityChanges {
  created: string[];
  updated: string[];
  skipped: string[];
}

export interface ApplyResult {
  dryRun: boolean;
  olt: { name: string; created: boolean };
  ponPorts: EntityChanges;
  areas: EntityChanges;
  rks: EntityChanges;
  odps: EntityChanges;
  staffCreated: string[];
  photos: number;
  powerReadings: number;
}

class DryRunRollback extends Error {
  constructor(readonly result: ApplyResult) {
    super("dry-run");
  }
}

const emptyChanges = (): EntityChanges => ({ created: [], updated: [], skipped: [] });

export async function applyTopology(db: Db, plan: TopologyPlan, options: ApplyOptions = {}): Promise<ApplyResult> {
  const dryRun = options.dryRun ?? true;
  try {
    return await db.transaction(async (tx) => {
      const result = await applyTopologyTx(tx, plan, { ...options, dryRun });
      if (dryRun) throw new DryRunRollback(result);
      return result;
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result;
    throw e;
  }
}

/** Isi migrasi di dalam transaksi yang sudah ada (dipakai tes untuk menjalankan beberapa kali lalu rollback). */
export async function applyTopologyTx(tx: DbOrTx, plan: TopologyPlan, options: ApplyOptions & { dryRun: boolean }): Promise<ApplyResult> {
  const update = options.update ?? false;
  const result: ApplyResult = {
    dryRun: options.dryRun,
    olt: { name: "", created: false },
    ponPorts: emptyChanges(),
    areas: emptyChanges(),
    rks: emptyChanges(),
    odps: emptyChanges(),
    staffCreated: [],
    photos: 0,
    powerReadings: 0,
  };
  const audit = (action: string, entityType: string, entityId: string, after: unknown) =>
    tx.insert(auditLogs).values({ actorLabel: MIGRATION_ACTOR, action, entityType, entityId, after });

  // ----- OLT -----
  const olt = await resolveOlt(tx, options.oltName ?? null);
  result.olt = { name: olt.name, created: olt.created };
  if (olt.created) await audit("olt.create", "olt", olt.id, { name: olt.name });

  // ----- Pegawai (PJ teknisi) -----
  const staffIds = new Map<string, string>();
  async function staffId(name: string | null): Promise<string | null> {
    if (!name) return null;
    const key = name.toLowerCase();
    const cached = staffIds.get(key);
    if (cached) return cached;
    const [found] = await tx.select({ id: staff.id }).from(staff).where(sql`lower(${staff.name}) = ${key}`).limit(1);
    let id = found?.id;
    if (!id) {
      const [created] = await tx.insert(staff).values({ name, notes: "Dibuat otomatis oleh migrasi spreadsheet (PJ teknisi)" }).returning({ id: staff.id });
      id = created!.id;
      await tx.insert(staffRoles).values({ staffId: id, role: "teknisi" });
      await audit("staff.create", "staff", id, { name, roles: ["teknisi"] });
      result.staffCreated.push(name);
    }
    staffIds.set(key, id);
    return id;
  }

  // ----- PON port & area -----
  const areaIds = new Map<string, string>();
  for (const a of plan.areas) {
    const pon = parsePonCode(a.ponCode);
    let [port] = await tx.select().from(ponPorts).where(and(eq(ponPorts.oltId, olt.id), eq(ponPorts.code, a.ponCode)));
    if (!port) {
      [port] = await tx.insert(ponPorts).values({ oltId: olt.id, ...pon, code: a.ponCode }).returning();
      await audit("pon_port.create", "pon_port", port!.id, { code: a.ponCode });
      result.ponPorts.created.push(a.ponCode);
    } else {
      result.ponPorts.skipped.push(a.ponCode);
    }

    const [existing] = await tx.select().from(areas).where(eq(areas.shortCode, a.shortCode));
    const values = { name: a.name, shortCode: a.shortCode, ponPortId: port!.id, openedAt: a.openedAt };
    if (!existing) {
      const [created] = await tx.insert(areas).values(values).returning({ id: areas.id });
      areaIds.set(a.shortCode, created!.id);
      await audit("area.create", "area", created!.id, values);
      result.areas.created.push(a.shortCode);
      continue;
    }
    areaIds.set(a.shortCode, existing.id);
    if (existing.ponPortId && existing.ponPortId !== port!.id) {
      throw new Error(`Area ${a.shortCode} di database sudah terhubung ke PON lain; periksa OLT/kode PON sebelum migrasi`);
    }
    if (update) {
      await tx.update(areas).set(values).where(eq(areas.id, existing.id));
      await audit("area.update", "area", existing.id, values);
      result.areas.updated.push(a.shortCode);
    } else {
      result.areas.skipped.push(a.shortCode);
    }
  }

  // ----- RK -----
  const rkIds = new Map<string, string>();
  for (const rk of plan.rks) {
    const areaId = areaIds.get(rk.areaShortCode)!;
    const values = { ...nodeValues(rk), picStaffId: await staffId(rk.picName), areaId, rkNo: rk.rkNo, code: rk.code };
    const [existing] = await tx.select({ id: rks.id }).from(rks).where(eq(rks.code, rk.code));
    let id: string;
    if (!existing) {
      const [created] = await tx.insert(rks).values({ ...values, status: "active" }).returning({ id: rks.id });
      id = created!.id;
      await tx.insert(rkPorts).values(rk.portPowerDbm.map((p, i) => ({ rkId: id, portNo: i + 1, outputPowerDbm: p })));
      await audit("rk.create", "rk", id, summary(rk));
      result.rks.created.push(rk.code);
    } else {
      id = existing.id;
      rkIds.set(rk.code, id);
      if (!update) {
        result.rks.skipped.push(rk.code);
        continue;
      }
      await tx.update(rks).set(values).where(eq(rks.id, id));
      for (const [i, p] of rk.portPowerDbm.entries()) {
        await tx.update(rkPorts).set({ outputPowerDbm: p }).where(and(eq(rkPorts.rkId, id), eq(rkPorts.portNo, i + 1)));
      }
      await audit("rk.update", "rk", id, summary(rk));
      result.rks.updated.push(rk.code);
    }
    rkIds.set(rk.code, id);
    result.photos += await savePhotos(tx, "rk", id, rk.photos);
    result.powerReadings += await saveReadings(tx, "rk", id, rk);
  }

  // ----- ODP (induk diisi setelah semua ODP ada) -----
  const odpIds = new Map<string, string>();
  const touchedOdps: PlannedOdp[] = [];
  for (const odp of plan.odps) {
    const rkId = rkIds.get(odp.rkCode)!;
    const [rkPort] = await tx.select({ id: rkPorts.id }).from(rkPorts).where(and(eq(rkPorts.rkId, rkId), eq(rkPorts.portNo, odp.rkPort)));
    if (!rkPort) throw new Error(`Port ${odp.rkPort} RK ${odp.rkCode} tidak ada di database`);
    const values = { ...nodeValues(odp), cableNote: odp.cableNote, picStaffId: await staffId(odp.picName), rkPortId: rkPort.id, code: odp.code };
    const [existing] = await tx.select({ id: odps.id }).from(odps).where(eq(odps.code, odp.code));
    let id: string;
    if (!existing) {
      const [created] = await tx.insert(odps).values({ ...values, status: "active" }).returning({ id: odps.id });
      id = created!.id;
      await tx.insert(odpPorts).values(odp.portPowerDbm.map((p, i) => ({ odpId: id, portNo: i + 1, outputPowerDbm: p })));
      await audit("odp.create", "odp", id, summary(odp));
      result.odps.created.push(odp.code);
    } else {
      id = existing.id;
      odpIds.set(odp.code, id);
      if (!update) {
        result.odps.skipped.push(odp.code);
        continue;
      }
      await tx.update(odps).set(values).where(eq(odps.id, id));
      for (const [i, p] of odp.portPowerDbm.entries()) {
        await tx.update(odpPorts).set({ outputPowerDbm: p }).where(and(eq(odpPorts.odpId, id), eq(odpPorts.portNo, i + 1)));
      }
      await audit("odp.update", "odp", id, summary(odp));
      result.odps.updated.push(odp.code);
    }
    odpIds.set(odp.code, id);
    touchedOdps.push(odp);
    result.photos += await savePhotos(tx, "odp", id, odp.photos);
    result.powerReadings += await saveReadings(tx, "odp", id, odp);
  }
  for (const odp of touchedOdps) {
    const parentId = odp.parentCode ? (odpIds.get(odp.parentCode) ?? null) : null;
    await tx.update(odps).set({ parentOdpId: parentId }).where(eq(odps.id, odpIds.get(odp.code)!));
  }

  return result;
}

async function resolveOlt(tx: DbOrTx, name: string | null): Promise<{ id: string; name: string; created: boolean }> {
  if (name) {
    const [found] = await tx.select({ id: olts.id, name: olts.name }).from(olts).where(eq(olts.name, name));
    if (found) return { ...found, created: false };
  } else {
    const all = await tx.select({ id: olts.id, name: olts.name }).from(olts).limit(2);
    if (all.length === 1) return { ...all[0]!, created: false };
    if (all.length > 1) throw new Error("Ada lebih dari satu OLT di database. Pilih tujuan dengan --olt \"Nama OLT\".");
  }
  const oltName = name ?? "OLT Utama";
  const [created] = await tx
    .insert(olts)
    .values({ name: oltName, vendor: "ZTE", model: "C320", notes: "Dibuat oleh migrasi spreadsheet; lengkapi IP & kredensial di menu Topologi." })
    .returning({ id: olts.id, name: olts.name });
  return { ...created!, created: true };
}

function nodeValues(n: PlannedRk | PlannedOdp) {
  return {
    location: n.location,
    locationRaw: n.locationRaw,
    placement: n.placement,
    distanceM: n.distanceM,
    cableType: n.cableType,
    cableUsedM: n.cableUsedM,
    inputPowerDbm: n.inputPowerDbm,
    builtAt: n.builtAt,
    notes: n.notes,
  };
}

/** Ringkasan untuk audit log (tanpa foto & detail besar). */
function summary(n: PlannedRk | PlannedOdp) {
  return { code: n.code, location: n.location, inputPowerDbm: n.inputPowerDbm, source: `${n.source.sheet} baris ${n.source.row}` };
}

/** Link foto Google Drive disimpan sebagai lampiran eksternal (tanpa duplikat). */
async function savePhotos(tx: DbOrTx, ownerType: "rk" | "odp", ownerId: string, photos: PlannedPhoto[]): Promise<number> {
  if (!photos.length) return 0;
  const existing = await tx
    .select({ url: attachments.externalUrl })
    .from(attachments)
    .where(and(eq(attachments.ownerType, ownerType), eq(attachments.ownerId, ownerId), inArray(attachments.externalUrl, photos.map((p) => p.url))));
  const have = new Set(existing.map((e) => e.url));
  const fresh = photos.filter((p) => !have.has(p.url));
  if (fresh.length) {
    await tx.insert(attachments).values(fresh.map((p) => ({ ownerType, ownerId, kind: p.kind, externalUrl: p.url })));
  }
  return fresh.length;
}

/** Redaman instalasi sebagai baseline (port 0 = input). Diganti bila migrasi diulang. */
async function saveReadings(tx: DbOrTx, nodeType: "rk" | "odp", nodeId: string, n: PlannedRk | PlannedOdp): Promise<number> {
  const measuredAt = n.installedAt ?? (n.builtAt ? new Date(`${n.builtAt}T00:00:00+07:00`) : null);
  if (!measuredAt) return 0;
  const rows = [
    ...(n.inputPowerDbm !== null ? [{ portNo: 0, kind: "input" as const, valueDbm: n.inputPowerDbm }] : []),
    ...n.portPowerDbm.flatMap((v, i) => (v !== null ? [{ portNo: i + 1, kind: "output" as const, valueDbm: v }] : [])),
  ];
  await tx
    .delete(powerReadings)
    .where(and(eq(powerReadings.nodeType, nodeType), eq(powerReadings.nodeId, nodeId), eq(powerReadings.source, "install"), eq(powerReadings.measuredAt, measuredAt)));
  if (!rows.length) return 0;
  await tx.insert(powerReadings).values(rows.map((r) => ({ ...r, nodeType, nodeId, source: "install" as const, measuredAt })));
  return rows.length;
}
