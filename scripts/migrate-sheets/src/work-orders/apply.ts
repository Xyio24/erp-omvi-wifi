/**
 * Tulis work order RK/ODP yang masih terbuka ke database dalam SATU transaksi. Dry-run menjalankan semua
 * perintah lalu di-rollback.
 *
 * Aturan per baris:
 *   - RK/ODP yang sudah ada di topologi database = sudah dibangun: dilewati dengan info (tidak ada WO).
 *   - Area / PON harus sudah ada (migrasi topologi dulu); ODP butuh RK induknya sudah ada. Pelanggaran = error
 *     (area) atau peringatan + dilewati (RK induk belum dibangun).
 *   - Payload dipetakan lewat skema zod @omvi/core (WO_PAYLOAD_SCHEMAS), kode WO lewat counter yang sama dengan API
 *     (counters "wo:<JENIS>:<YYMM>").
 *   - Status "assigned" bila minimal satu PJ teknisi dikenal (pegawai aktif ber-role Teknisi, nama persis), selain
 *     itu "draft". Nama yang tidak dikenal dicatat di catatan WO.
 *   - Tidak ada pesan dispatch WhatsApp yang dikirim/diantrekan oleh migrasi; kirim lewat tombol Dispatch di aplikasi.
 *
 * Idempoten: WO dikenali dari jenis + kode RK/ODP rencana (payload.plannedCode) pada WO berstatus apa pun, jadi
 * WO yang dibatalkan di aplikasi tidak dibuat ulang. WO yang sudah ada tidak diubah (juga dengan --update).
 */
import {
  assertWoTransition,
  buildAreaPortCode,
  buildOdpCode,
  buildRkCode,
  formatWoCode,
  WO_PAYLOAD_SCHEMAS,
  woCounterKey,
  woYymm,
  type WoStatus,
} from "@omvi/core";
import { and, eq, inArray, sql, type DbOrTx } from "@omvi/db";
import { areas, counters, odps, ponPorts, rkPorts, rks, staff, staffRoles, workOrderAssignees, workOrderEvents, workOrders } from "@omvi/db/schema";
import { DryRunRollback, emptyChanges, savePhotos, type EntityChanges } from "../db-helpers";
import { auditWriter, staffByExactName } from "../finance-db";
import type { Issues } from "../issues";
import type { NodeWoPlan, PlannedNodeWo } from "./extract";

export interface NodeWoApplyOptions {
  /** Jalankan lalu rollback (default true). */
  dryRun?: boolean;
}

export type NodeWoAction = "created" | "exists" | "built" | "waiting_parent" | "failed";

export interface NodeWoOutcome {
  at: string;
  type: PlannedNodeWo["type"];
  plannedCode: string;
  action: NodeWoAction;
  woCode: string | null;
  status: WoStatus | null;
  assignees: number;
  /** Jumlah nama teknisi di sheet yang tidak dikenal. */
  unknownTechnicians: number;
  photos: number;
}

export interface NodeWoApplyResult {
  dryRun: boolean;
  blocked: boolean;
  /** created = WO baru, skipped = WO sudah ada atau RK/ODP sudah dibangun / menunggu RK induk. */
  workOrders: EntityChanges;
  statuses: Record<"draft" | "assigned", number>;
  rows: NodeWoOutcome[];
  photos: number;
}

export async function applyNodeWorkOrders(db: DbOrTx, plan: NodeWoPlan, issues: Issues, options: NodeWoApplyOptions = {}): Promise<NodeWoApplyResult> {
  const dryRun = options.dryRun ?? true;
  try {
    return await db.transaction(async (tx) => {
      const result = await applyNodeWorkOrdersTx(tx, plan, issues, { ...options, dryRun });
      if (dryRun || result.blocked) throw new DryRunRollback(result);
      return result;
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result as NodeWoApplyResult;
    throw e;
  }
}

interface AreaRef {
  id: string;
  name: string;
  ponCode: string | null;
}

/** Nomor WO berikutnya dari tabel counters (sama dengan nextWorkOrderCode di API). */
async function nextWorkOrderCode(tx: DbOrTx, type: PlannedNodeWo["type"], now = new Date()): Promise<string> {
  const yymm = woYymm(now);
  const [row] = await tx
    .insert(counters)
    .values({ key: woCounterKey(type, yymm), value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return formatWoCode(type, yymm, row!.value);
}

export async function applyNodeWorkOrdersTx(tx: DbOrTx, plan: NodeWoPlan, issues: Issues, options: NodeWoApplyOptions & { dryRun: boolean }): Promise<NodeWoApplyResult> {
  const result: NodeWoApplyResult = {
    dryRun: options.dryRun,
    blocked: false,
    workOrders: emptyChanges(),
    statuses: { draft: 0, assigned: 0 },
    rows: [],
    photos: 0,
  };
  const errorsBefore = issues.count("error");
  const audit = auditWriter(tx);

  // ----- Data acuan -----
  const areaRows = await tx
    .select({ id: areas.id, name: areas.name, shortCode: areas.shortCode, ponCode: ponPorts.code })
    .from(areas)
    .leftJoin(ponPorts, eq(ponPorts.id, areas.ponPortId));
  const areaByShort = new Map<string, AreaRef>(areaRows.map((a) => [a.shortCode.toUpperCase(), { id: a.id, name: a.name, ponCode: a.ponCode }]));
  const rkRows = await tx.select({ id: rks.id, code: rks.code, areaId: rks.areaId }).from(rks);
  const rkByCode = new Map(rkRows.map((r) => [r.code, r]));
  const odpCodes = new Set((await tx.select({ code: odps.code }).from(odps)).map((o) => o.code));
  const feedRows = await tx
    .select({ rkId: rkPorts.rkId, portNo: rkPorts.portNo, portId: rkPorts.id, odpCode: odps.code })
    .from(rkPorts)
    .leftJoin(odps, eq(odps.rkPortId, rkPorts.id));
  const feedByPort = new Map(feedRows.map((f) => [`${f.rkId}#${f.portNo}`, f]));
  const existingWos = await tx
    .select({ code: workOrders.code, type: workOrders.type, status: workOrders.status, plannedCode: sql<string | null>`${workOrders.payload}->>'plannedCode'` })
    .from(workOrders)
    .where(inArray(workOrders.type, ["build_rk", "build_odp"]));
  const existingByPlanned = new Map(existingWos.filter((w) => w.plannedCode).map((w) => [`${w.type}|${w.plannedCode}`, w]));

  const technicianRows = await tx
    .selectDistinct({ id: staff.id, name: staff.name })
    .from(staff)
    .innerJoin(staffRoles, and(eq(staffRoles.staffId, staff.id), eq(staffRoles.role, "teknisi")))
    .where(eq(staff.active, true));

  for (const w of plan.workOrders) {
    const outcome: NodeWoOutcome = {
      at: w.at,
      type: w.type,
      plannedCode: w.plannedCode,
      action: "failed",
      woCode: null,
      status: null,
      assignees: 0,
      unknownTechnicians: 0,
      photos: 0,
    };
    result.rows.push(outcome);
    const skip = (action: NodeWoAction) => {
      outcome.action = action;
      result.workOrders.skipped.push(w.at);
    };

    // Sudah dibangun di topologi?
    const built = w.type === "build_rk" ? rkByCode.has(w.plannedCode) : odpCodes.has(w.plannedCode);
    if (built) {
      issues.info(w.at, `${w.type === "build_rk" ? "RK" : "ODP"} ${w.plannedCode} sudah ada di topologi (sudah dibangun); WO tidak dibuat`, w.plannedCode);
      skip("built");
      continue;
    }
    // WO sudah pernah dibuat (migrasi sebelumnya atau dari aplikasi)?
    const already = existingByPlanned.get(`${w.type}|${w.plannedCode}`);
    if (already) {
      issues.info(w.at, `Sudah ada work order ${already.code} (${already.status}) untuk ${w.plannedCode}; dilewati`, w.plannedCode);
      outcome.woCode = already.code;
      outcome.status = already.status;
      skip("exists");
      continue;
    }

    // ----- Area & induk di topologi -----
    const area = areaByShort.get(w.areaShortCode);
    if (!area) {
      issues.error(w.at, `Area ${w.areaShortCode} belum ada di database; jalankan migrasi topologi dulu`, w.plannedCode);
      continue;
    }
    if (area.ponCode !== w.ponCode) {
      issues.error(w.at, `PON area ${w.areaShortCode} di database ${area.ponCode ?? "(belum ada)"}, kode di sheet ${w.ponCode}`, w.plannedCode);
      continue;
    }

    let rkId: string | null = null;
    let payloadInput: Record<string, unknown>;
    const common = { plannedLocation: w.location, placement: w.placement, cableType: w.cableType, distanceM: w.distanceM };
    if (w.type === "build_rk") {
      payloadInput = { areaId: area.id, rkNo: w.rkNo, ...common };
    } else {
      const rk = rkByCode.get(w.rkCode);
      if (!rk) {
        issues.warn(w.at, `RK induk ${w.rkCode} belum ada di topologi (belum dibangun); WO ODP dilewati sampai RK-nya ada`, w.plannedCode);
        skip("waiting_parent");
        continue;
      }
      const feed = feedByPort.get(`${rk.id}#${w.rkPort}`);
      if (!feed) {
        issues.error(w.at, `Port RK ${w.rkPort} tidak ada di ${w.rkCode}`, w.plannedCode);
        continue;
      }
      if (feed.odpCode) {
        issues.warn(w.at, `Port RK ${w.rkPort} sudah mencatu ODP ${feed.odpCode}, bukan ${w.plannedCode}; baris tidak diimpor`, w.plannedCode);
        skip("failed");
        continue;
      }
      rkId = rk.id;
      payloadInput = { rkId: rk.id, rkPort: w.rkPort, ...common };
    }
    const parsed = WO_PAYLOAD_SCHEMAS[w.type].safeParse(payloadInput);
    if (!parsed.success) {
      issues.warn(w.at, `Data WO tidak lolos skema: ${parsed.error.issues.map((i) => `${i.path.join(".") || "payload"}: ${i.message}`).join("; ")}; baris tidak diimpor`, w.plannedCode);
      skip("failed");
      continue;
    }
    const payload: Record<string, unknown> =
      w.type === "build_rk"
        ? { ...parsed.data, plannedCode: buildRkCode(w.areaShortCode, w.ponCode, w.rkNo), areaPortCode: buildAreaPortCode(w.areaShortCode, w.ponCode) }
        : { ...parsed.data, plannedCode: buildOdpCode(w.rkCode, w.rkPort!), rkCode: w.rkCode };

    // ----- Teknisi -----
    const matched: { id: string; name: string }[] = [];
    let unknown = 0;
    for (const name of w.technicianNames) {
      const id = staffByExactName(technicianRows, name);
      const tech = id ? technicianRows.find((t) => t.id === id) : undefined;
      if (tech && !matched.some((m) => m.id === tech.id)) matched.push(tech);
      else if (!tech) unknown++;
    }
    if (unknown) {
      issues.warn(w.at, `${unknown} nama PJ teknisi tidak dikenal (bukan pegawai aktif ber-role Teknisi atau namanya ganda); dicatat di catatan WO`, w.plannedCode);
    }
    outcome.unknownTechnicians = unknown;
    const noteParts = ["Dibuat oleh migrasi spreadsheet.", w.notes];
    if (unknown) noteParts.push(`PJ teknisi di sheet: ${w.technicianNames.join(", ")}`);
    const notes = noteParts.filter(Boolean).join("\n");

    // ----- WO, event, penugasan -----
    const status: "draft" | "assigned" = matched.length ? "assigned" : "draft";
    if (status === "assigned") assertWoTransition("draft", "assigned", { assigneeCount: matched.length });
    const code = await nextWorkOrderCode(tx, w.type);
    const createdAt = w.inputDate ? new Date(`${w.inputDate}T00:00:00+07:00`) : new Date();
    const [created] = await tx
      .insert(workOrders)
      .values({
        code,
        type: w.type,
        status,
        priority: "normal",
        title: `${w.type === "build_rk" ? "Bangun RK" : "Bangun ODP"} ${w.plannedCode}`,
        areaId: area.id,
        rkId,
        payload,
        notes,
        createdAt,
      })
      .returning({ id: workOrders.id });
    const id = created!.id;
    await tx.insert(workOrderEvents).values({ workOrderId: id, fromStatus: null, toStatus: "draft", note: "Dibuat oleh migrasi spreadsheet", at: createdAt });
    if (matched.length) {
      await tx.insert(workOrderAssignees).values(matched.map((t, i) => ({ workOrderId: id, staffId: t.id, isLead: i === 0 })));
      await tx.insert(workOrderEvents).values({ workOrderId: id, fromStatus: "draft", toStatus: "assigned", note: `Ditugaskan ke ${matched.map((t) => t.name).join(", ")}` });
    }
    await audit("work_order.create", "work_order", id, { code, type: w.type, status, plannedCode: w.plannedCode, source: w.at, assignees: matched.length });
    const photos = await savePhotos(
      tx,
      "work_order",
      id,
      w.photoUrls.map((url) => ({ kind: "wo_location", url })),
    );
    result.photos += photos;

    // WO baru langsung dihitung supaya baris berikutnya dengan kode sama (tidak mungkin, sudah dedup) aman
    existingByPlanned.set(`${w.type}|${w.plannedCode}`, { code, type: w.type, status, plannedCode: w.plannedCode });
    result.workOrders.created.push(w.at);
    result.statuses[status]++;
    outcome.action = "created";
    outcome.woCode = code;
    outcome.status = status;
    outcome.assignees = matched.length;
    outcome.photos = w.photoUrls.length;
  }

  result.blocked = issues.count("error") > errorsBefore;
  return result;
}
