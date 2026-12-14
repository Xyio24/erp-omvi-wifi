/**
 * Layanan work order yang dipakai route /api/work-orders & konversi lead -> PSB:
 * nomor WO (tabel counters), event timeline, penugasan teknisi, cek kapasitas topologi,
 * dispatch ke grup WhatsApp teknisi, dan efek samping pembatalan.
 *
 * Semua fungsi menerima transaksi pemanggil supaya WO, event, audit, layanan pelanggan dan
 * pesan WhatsApp ikut batal bila salah satu langkah gagal.
 */
import {
  assertLeadTransition,
  assertWoTransition,
  buildAreaPortCode,
  buildOdpCode,
  buildRkCode,
  DEFAULT_WORK_ORDER_SETTINGS,
  fillDispatchVariables,
  formatDateId,
  formatWoCode,
  isLiveSubscription,
  isLocalDate,
  LeadTransitionError,
  locationVariables,
  outboxActionStatuses,
  planStatusChange,
  todayLocal,
  WO_OPEN_STATUSES,
  WO_TYPE_LABELS,
  woCounterKey,
  woDispatchTemplateKey,
  WoTransitionError,
  woYymm,
  type LatLng,
  type SubscriptionStatus,
  type WoPayload,
  type WoStatus,
  type WoType,
} from "@omvi/core";
import { and, asc, eq, inArray, ne, sql, type DbOrTx } from "@omvi/db";
import {
  attachments,
  counters,
  leads,
  messageOutbox,
  staff,
  staffRoles,
  subscriptions,
  workOrderAssignees,
  workOrderEvents,
  workOrders,
} from "@omvi/db/schema";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { webOrigins } from "../env";
import { audit } from "../lib/audit";
import { LATLNG } from "../lib/geo-sql";
import { requireFreePort } from "../routes/customers";
import { getSettingOrDefault } from "../routes/settings";
import type { AuthedEnv } from "../types";
import { enqueueTemplateMessage, type PublicMessage } from "./messages";

export type WorkOrderRow = typeof workOrders.$inferSelect;

/** Ubah error aturan core (transisi WO/lead) menjadi 400/409 yang ramah. */
export function woRule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof WoTransitionError || e instanceof LeadTransitionError) throw new HTTPException(409, { message: e.message });
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

// ---------------------------------------------------------------------------
// Nomor WO & event
// ---------------------------------------------------------------------------

/** Nomor WO berikutnya. Baris counter terkunci sampai transaksi selesai, jadi tidak ada nomor ganda. */
export async function nextWorkOrderCode(tx: DbOrTx, type: WoType, now = new Date()): Promise<string> {
  const yymm = woYymm(now);
  const [row] = await tx
    .insert(counters)
    .values({ key: woCounterKey(type, yymm), value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return formatWoCode(type, yymm, row!.value);
}

/** Catat event timeline. Event tanpa perubahan status memakai fromStatus = toStatus (mis. ganti teknisi). */
export async function recordWoEvent(
  c: Context<AuthedEnv>,
  tx: DbOrTx,
  e: { workOrderId: string; fromStatus: WoStatus | null; toStatus: WoStatus; note?: string | null },
): Promise<void> {
  await tx.insert(workOrderEvents).values({ ...e, note: e.note ?? null, actorUserId: c.get("user").id });
}

/** Kunci baris WO untuk perubahan status (FOR UPDATE). */
export async function lockWorkOrder(tx: DbOrTx, id: string): Promise<WorkOrderRow> {
  const [row] = await tx.select().from(workOrders).where(eq(workOrders.id, id)).for("update");
  if (!row) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
  return row;
}

// ---------------------------------------------------------------------------
// Teknisi
// ---------------------------------------------------------------------------

export interface Technician {
  id: string;
  name: string;
}

/** Pegawai aktif ber-role teknisi, dalam urutan permintaan. */
export async function requireTechnicians(tx: DbOrTx, staffIds: readonly string[]): Promise<Technician[]> {
  const unique = [...new Set(staffIds)];
  if (!unique.length) return [];
  const rows = await tx
    .selectDistinct({ id: staff.id, name: staff.name, active: staff.active })
    .from(staff)
    .innerJoin(staffRoles, and(eq(staffRoles.staffId, staff.id), eq(staffRoles.role, "teknisi")))
    .where(inArray(staff.id, unique));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const missing = unique.filter((id) => !byId.has(id));
  if (missing.length) throw new HTTPException(400, { message: "Teknisi tidak ditemukan atau pegawai tersebut bukan ber-role Teknisi" });
  const inactive = rows.filter((r) => !r.active);
  if (inactive.length) throw new HTTPException(400, { message: `Teknisi ${inactive.map((r) => r.name).join(", ")} sudah nonaktif` });
  return unique.map((id) => ({ id, name: byId.get(id)!.name }));
}

export async function listAssignees(tx: DbOrTx, workOrderId: string) {
  return tx
    .select({ staffId: workOrderAssignees.staffId, name: staff.name, isLead: workOrderAssignees.isLead })
    .from(workOrderAssignees)
    .innerJoin(staff, eq(staff.id, workOrderAssignees.staffId))
    .where(eq(workOrderAssignees.workOrderId, workOrderId))
    .orderBy(sql`${workOrderAssignees.isLead} desc`, asc(staff.name));
}

/** Ganti daftar teknisi. Ketua tim = leadStaffId bila ada di daftar, selain itu teknisi pertama. */
export async function replaceAssignees(tx: DbOrTx, workOrderId: string, techs: readonly Technician[], leadStaffId?: string | null) {
  await tx.delete(workOrderAssignees).where(eq(workOrderAssignees.workOrderId, workOrderId));
  if (!techs.length) return;
  const lead = techs.some((t) => t.id === leadStaffId) ? leadStaffId : techs[0]!.id;
  await tx.insert(workOrderAssignees).values(techs.map((t) => ({ workOrderId, staffId: t.id, isLead: t.id === lead })));
}

// ---------------------------------------------------------------------------
// Rujukan layanan pelanggan & cek kapasitas per jenis WO
// ---------------------------------------------------------------------------

export interface SubscriptionRef extends Record<string, unknown> {
  id: string;
  status: SubscriptionStatus;
  customerId: string;
  customerCode: string;
  customerName: string;
  packageId: string;
  odpPortId: string | null;
  odpId: string | null;
  rkId: string | null;
  areaId: string | null;
  onuSn: string | null;
}

export async function loadSubscriptionRef(tx: DbOrTx, id: string): Promise<SubscriptionRef> {
  const { rows } = await tx.execute<SubscriptionRef>(sql`
    select s.id, s.status, s.customer_id as "customerId", cu.code as "customerCode", cu.name as "customerName",
           s.package_id as "packageId", s.odp_port_id as "odpPortId", d.id as "odpId", r.id as "rkId", r.area_id as "areaId",
           od.gpon_sn as "onuSn"
    from subscriptions s
    join customers cu on cu.id = s.customer_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps d on d.id = op.odp_id
    left join rk_ports rp on rp.id = d.rk_port_id
    left join rks r on r.id = rp.rk_id
    left join onu_devices od on od.id = s.onu_device_id
    where s.id = ${id}`);
  const row = rows[0];
  if (!row) throw new HTTPException(404, { message: "Layanan pelanggan tidak ditemukan" });
  return row;
}

/** WO jenis tertentu yang masih berjalan dan memenuhi kondisi SQL tambahan. */
async function openWorkOrderWhere(tx: DbOrTx, type: WoType, cond: ReturnType<typeof sql>, exceptId?: string) {
  const [row] = await tx
    .select({ code: workOrders.code })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.type, type),
        inArray(workOrders.status, [...WO_OPEN_STATUSES]),
        cond,
        exceptId ? ne(workOrders.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  return row ?? null;
}

export interface ResolvedWorkOrder {
  /** Payload yang disimpan (input + data turunan server, mis. kode rencana & rujukan pelanggan). */
  payload: Record<string, unknown>;
  links: {
    areaId: string | null;
    rkId: string | null;
    odpId: string | null;
    customerId: string | null;
    subscriptionId: string | null;
  };
  defaultTitle: string;
}

const NO_LINKS = { areaId: null, rkId: null, odpId: null, customerId: null, subscriptionId: null };

function subscriptionLinks(s: SubscriptionRef) {
  return { areaId: s.areaId, rkId: s.rkId, odpId: s.odpId, customerId: s.customerId, subscriptionId: s.id };
}

/**
 * Cek rujukan & kapasitas payload lalu hitung data turunan. Dipakai saat membuat WO dan saat payload
 * diubah (exceptId = WO itu sendiri). Aturan kapasitas sama dengan modul topologi: maks. 2 RK per area,
 * satu ODP per port RK; WO pembangunan lain yang masih berjalan dihitung sebagai rencana.
 */
export async function resolveWorkOrder(tx: DbOrTx, type: WoType, input: Record<string, unknown>, exceptId?: string): Promise<ResolvedWorkOrder> {
  switch (type) {
    case "open_area": {
      const p = input as WoPayload<"open_area">;
      let areaId: string | null = null;
      if (p.areaId) {
        const { rows } = await tx.execute<{ id: string }>(sql`select id from areas where id = ${p.areaId}`);
        if (!rows[0]) throw new HTTPException(400, { message: "Area tidak ditemukan" });
        areaId = p.areaId;
      }
      return { payload: { ...p }, links: { ...NO_LINKS, areaId }, defaultTitle: `Buka area ${p.proposedName}` };
    }

    case "build_rk": {
      const p = input as WoPayload<"build_rk">;
      // Kunci area supaya dua WO RK yang dibuat bersamaan tidak sama-sama lolos cek kapasitas
      await tx.execute(sql`select id from areas where id = ${p.areaId} for update`);
      const { rows } = await tx.execute<{ shortCode: string; ponCode: string | null; rkNos: number[] }>(sql`
        select a.short_code as "shortCode", p.code as "ponCode",
               coalesce((select array_agg(r.rk_no order by r.rk_no) from rks r where r.area_id = a.id), '{}') as "rkNos"
        from areas a left join pon_ports p on p.id = a.pon_port_id
        where a.id = ${p.areaId}`);
      const area = rows[0];
      if (!area) throw new HTTPException(400, { message: "Area tidak ditemukan" });
      if (!area.ponCode) throw new HTTPException(400, { message: "Area belum dihubungkan ke PON port OLT" });
      const rkNos = area.rkNos.map(Number);
      if (rkNos.includes(p.rkNo)) throw new HTTPException(409, { message: `RK ${p.rkNo} sudah ada di area ini` });
      if (rkNos.length >= 2) throw new HTTPException(409, { message: "Area ini sudah punya 2 RK (splitter 1:2 penuh)" });
      const dup = await openWorkOrderWhere(
        tx,
        "build_rk",
        sql`${workOrders.areaId} = ${p.areaId} and ${workOrders.payload}->>'rkNo' = ${String(p.rkNo)}`,
        exceptId,
      );
      if (dup) throw new HTTPException(409, { message: `RK ${p.rkNo} di area ini sudah direncanakan di ${dup.code}` });
      const plannedCode = woRule(() => buildRkCode(area.shortCode, area.ponCode!, p.rkNo));
      return {
        payload: { ...p, plannedCode, areaPortCode: buildAreaPortCode(area.shortCode, area.ponCode) },
        links: { ...NO_LINKS, areaId: p.areaId },
        defaultTitle: `Bangun RK ${plannedCode}`,
      };
    }

    case "build_odp": {
      const p = input as WoPayload<"build_odp">;
      await tx.execute(sql`select id from rks where id = ${p.rkId} for update`);
      const { rows } = await tx.execute<{ rkCode: string; areaId: string; rkPortId: string | null; odpCode: string | null }>(sql`
        select r.code as "rkCode", r.area_id as "areaId", rp.id as "rkPortId",
               (select d.code from odps d where d.rk_port_id = rp.id limit 1) as "odpCode"
        from rks r left join rk_ports rp on rp.rk_id = r.id and rp.port_no = ${p.rkPort}
        where r.id = ${p.rkId}`);
      const rk = rows[0];
      if (!rk) throw new HTTPException(400, { message: "RK tidak ditemukan" });
      if (!rk.rkPortId) throw new HTTPException(400, { message: `Port RK ${p.rkPort} tidak ada` });
      if (rk.odpCode) throw new HTTPException(409, { message: `Port RK ${p.rkPort} sudah mencatu ODP ${rk.odpCode}` });
      const dup = await openWorkOrderWhere(
        tx,
        "build_odp",
        sql`${workOrders.rkId} = ${p.rkId} and ${workOrders.payload}->>'rkPort' = ${String(p.rkPort)}`,
        exceptId,
      );
      if (dup) throw new HTTPException(409, { message: `Port RK ${p.rkPort} sudah direncanakan untuk ODP di ${dup.code}` });
      if (p.parentOdpId) {
        const { rows: parent } = await tx.execute<{ id: string }>(sql`select id from odps where id = ${p.parentOdpId}`);
        if (!parent[0]) throw new HTTPException(400, { message: "ODP induk tidak ditemukan" });
      }
      const plannedCode = woRule(() => buildOdpCode(rk.rkCode, p.rkPort));
      return {
        payload: { ...p, plannedCode, rkCode: rk.rkCode },
        links: { ...NO_LINKS, areaId: rk.areaId, rkId: p.rkId },
        defaultTitle: `Bangun ODP ${plannedCode}`,
      };
    }

    case "psb": {
      const p = input as WoPayload<"psb">;
      // Kunci layanan supaya dua WO PSB yang dibuat bersamaan tidak sama-sama lolos cek duplikat
      await tx.execute(sql`select id from subscriptions where id = ${p.subscriptionId} for update`);
      const s = await loadSubscriptionRef(tx, p.subscriptionId);
      if (s.status !== "pending_install") throw new HTTPException(409, { message: "WO PSB hanya untuk layanan berstatus Menunggu pasang" });
      const dup = await openWorkOrderWhere(tx, "psb", sql`${workOrders.subscriptionId} = ${s.id}`, exceptId);
      if (dup) throw new HTTPException(409, { message: `Layanan ini sudah punya WO PSB ${dup.code}` });
      if (p.closingByStaffId) {
        const [st] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, p.closingByStaffId));
        if (!st) throw new HTTPException(400, { message: "Pegawai closing tidak ditemukan" });
      }
      return {
        payload: { ...p, customerId: s.customerId, odpPortId: s.odpPortId, packageId: s.packageId },
        links: subscriptionLinks(s),
        defaultTitle: `PSB ${s.customerCode} ${s.customerName}`,
      };
    }

    case "gangguan":
    case "dismantle":
    case "device_swap":
    case "relocate": {
      const p = input as WoPayload<"gangguan" | "dismantle" | "device_swap" | "relocate">;
      const s = await loadSubscriptionRef(tx, p.subscriptionId);
      if (!isLiveSubscription(s.status)) throw new HTTPException(409, { message: "Layanan ini sudah berhenti" });
      if (type !== "dismantle" && s.status === "pending_install") {
        throw new HTTPException(409, { message: "Layanan masih menunggu pasang; selesaikan WO PSB-nya dulu" });
      }
      const payload: Record<string, unknown> = { ...p, customerId: s.customerId };
      if (type === "relocate") {
        const r = p as WoPayload<"relocate">;
        if (r.newOdpPortId === s.odpPortId) throw new HTTPException(400, { message: "Port ODP baru sama dengan port saat ini" });
        const port = await requireFreePort(tx, r.newOdpPortId);
        const dup = await openWorkOrderWhere(tx, "relocate", sql`${workOrders.payload}->>'newOdpPortId' = ${r.newOdpPortId}`, exceptId);
        if (dup) throw new HTTPException(409, { message: `Port ODP baru sudah direncanakan di ${dup.code}` });
        payload.newOdpCode = port.odpCode;
        payload.newPortNo = port.portNo;
      }
      if (type === "device_swap" && !(p as WoPayload<"device_swap">).oldOnuSn && s.onuSn) payload.oldOnuSn = s.onuSn;
      const verb = { gangguan: "Gangguan", dismantle: "Cabut", device_swap: "Ganti perangkat", relocate: "Pindah alamat" }[type];
      return { payload, links: subscriptionLinks(s), defaultTitle: `${verb} ${s.customerCode} ${s.customerName}` };
    }
  }
}

// ---------------------------------------------------------------------------
// Buat WO
// ---------------------------------------------------------------------------

export interface CreateWorkOrderInput {
  type: WoType;
  title?: string | null;
  priority?: "low" | "normal" | "high" | "urgent";
  scheduledDate?: string | null;
  notes?: string | null;
  resolved: ResolvedWorkOrder;
  technicians: readonly Technician[];
  leadTechnicianId?: string | null;
  leadId?: string | null;
  /** Catatan event pertama, mis. "Dibuat dari lead ...". */
  createdNote?: string | null;
}

export interface DispatchResult {
  ok: boolean;
  /** true = tidak dikirim karena pengaturan (bukan error). */
  skipped?: boolean;
  error?: string;
  message?: PublicMessage;
  text?: string;
}

/**
 * Simpan WO baru (status draft), lalu langsung "assigned" + dispatch ke grup teknisi bila
 * teknisi sudah dipilih. Semua di transaksi pemanggil.
 */
export async function insertWorkOrder(c: Context<AuthedEnv>, tx: DbOrTx, input: CreateWorkOrderInput) {
  const code = await nextWorkOrderCode(tx, input.type);
  const [created] = await tx
    .insert(workOrders)
    .values({
      code,
      type: input.type,
      status: "draft",
      priority: input.priority ?? "normal",
      title: input.title?.trim() || input.resolved.defaultTitle,
      ...input.resolved.links,
      leadId: input.leadId ?? null,
      scheduledDate: input.scheduledDate ?? null,
      payload: input.resolved.payload,
      notes: input.notes ?? null,
      createdBy: c.get("user").id,
    })
    .returning();
  let wo = created!;
  await recordWoEvent(c, tx, { workOrderId: wo.id, fromStatus: null, toStatus: "draft", note: input.createdNote ?? null });

  let dispatch: DispatchResult | null = null;
  if (input.technicians.length) {
    woRule(() => assertWoTransition("draft", "assigned", { assigneeCount: input.technicians.length }));
    await replaceAssignees(tx, wo.id, input.technicians, input.leadTechnicianId);
    [wo] = (await tx.update(workOrders).set({ status: "assigned" }).where(eq(workOrders.id, wo.id)).returning()) as [WorkOrderRow];
    await recordWoEvent(c, tx, {
      workOrderId: wo.id,
      fromStatus: "draft",
      toStatus: "assigned",
      note: `Ditugaskan ke ${input.technicians.map((t) => t.name).join(", ")}`,
    });
  }
  await audit(c, tx, {
    action: "work_order.create",
    entityType: "work_order",
    entityId: wo.id,
    after: { ...wo, assignees: input.technicians.map((t) => t.name) },
  });
  if (wo.status === "assigned") dispatch = await dispatchOnAssign(c, tx, wo);
  return { workOrder: wo, dispatch };
}

// ---------------------------------------------------------------------------
// Dispatch ke grup WhatsApp teknisi
// ---------------------------------------------------------------------------

const fmtDate = (d: string | null | undefined) => (d && isLocalDate(d) ? formatDateId(d) : null);

/** Link halaman WO di ERP (foto lokasi/rumah dilihat dari sana; butuh login). */
function woPageLink(woId: string): string {
  return `${webOrigins[0] ?? ""}/work-orders/${woId}`;
}

/** Variabel template dispatch untuk satu WO (nilai kosong = "-"). */
export async function dispatchVariables(tx: DbOrTx, wo: WorkOrderRow): Promise<Record<string, string>> {
  const techs = await listAssignees(tx, wo.id);
  const teknisi = techs.map((t) => t.name).join(", ");
  const p = wo.payload as Record<string, unknown>;
  const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : null);
  const num = (k: string) => (typeof p[k] === "number" ? (p[k] as number) : null);
  const point = (k: string) => (p[k] && typeof p[k] === "object" ? (p[k] as LatLng) : null);

  const kinds = await tx
    .selectDistinct({ kind: attachments.kind })
    .from(attachments)
    .where(and(eq(attachments.ownerType, "work_order"), eq(attachments.ownerId, wo.id)));
  const hasPhoto = (kind: string) => (kinds.some((k) => k.kind === kind) ? woPageLink(wo.id) : null);

  const base = { no_wo: wo.code, teknisi, catatan: wo.notes };

  if (wo.type === "build_rk") {
    return fillDispatchVariables({
      ...base,
      kode_rk: str("plannedCode"),
      kode_area_port: str("areaPortCode"),
      ...locationVariables(point("plannedLocation")),
      penempatan: str("placement"),
      jarak: num("distanceM"),
      tipe_kabel: str("cableType"),
      foto_lokasi: hasPhoto("wo_location"),
    });
  }
  if (wo.type === "build_odp") {
    const { rows } = await tx.execute<{ areaName: string | null }>(sql`select name as "areaName" from areas where id = ${wo.areaId}`);
    return fillDispatchVariables({
      ...base,
      kode_odp: str("plannedCode"),
      kode_rk: str("rkCode"),
      area: rows[0]?.areaName ?? null,
      port_rk: num("rkPort"),
      ...locationVariables(point("plannedLocation")),
      penempatan: str("placement"),
      jarak: num("distanceM"),
      tipe_kabel: str("cableType"),
      foto_lokasi: hasPhoto("wo_location"),
    });
  }

  // Jenis berbasis pelanggan
  const { rows } = await tx.execute<{
    name: string | null;
    code: string | null;
    phone: string | null;
    address: string | null;
    location: LatLng | null;
    packageName: string | null;
    odpCode: string | null;
    portNo: number | null;
    closingName: string | null;
  }>(sql`
    select cu.name, cu.code, cu.phone, cu.address, ${LATLNG("cu.location")} as location,
           pk.name as "packageName", d.code as "odpCode", op.port_no as "portNo",
           (select st.name from staff st where st.id = ${str("closingByStaffId")}::uuid) as "closingName"
    from (select 1) x
    left join customers cu on cu.id = ${wo.customerId}
    left join subscriptions s on s.id = ${wo.subscriptionId}
    left join packages pk on pk.id = s.package_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps d on d.id = op.odp_id`);
  const cu = rows[0];

  if (wo.type === "psb") {
    return fillDispatchVariables({
      ...base,
      closing_by: cu?.closingName ?? str("closingByLabel"),
      nama: cu?.name,
      id_pelanggan: cu?.code,
      alamat: cu?.address,
      no_wa: cu?.phone,
      ...locationVariables(cu?.location),
      foto_rumah: hasPhoto("house"),
      foto_jalur: hasPhoto("wo_location"),
      paket: cu?.packageName,
      kode_odp: cu?.odpCode,
      port_odp: cu?.portNo,
      tanggal_psb: fmtDate(wo.scheduledDate),
    });
  }

  const notes = [
    str("complaint") && `Keluhan: ${str("complaint")}`,
    str("reason") && `Alasan: ${str("reason")}`,
    wo.type === "relocate" && str("newOdpCode") && `Pindah ke ${str("newOdpCode")} port ${num("newPortNo") ?? "-"}`,
    str("newAddress") && `Alamat baru: ${str("newAddress")}`,
    wo.notes,
  ].filter(Boolean);
  const where = wo.type === "relocate" ? point("newLocation") : wo.type === "open_area" ? point("location") : cu?.location;
  return fillDispatchVariables({
    jenis_wo: WO_TYPE_LABELS[wo.type].toUpperCase(),
    no_wo: wo.code,
    judul_wo: wo.title,
    teknisi,
    jadwal: fmtDate(wo.scheduledDate),
    nama: cu?.name,
    id_pelanggan: cu?.code,
    alamat: wo.type === "open_area" ? str("description") : cu?.address,
    no_wa: cu?.phone,
    link_maps: locationVariables(where).link_maps,
    catatan: notes.join(" | "),
  });
}

/** Antrekan pesan WO ke grup teknisi (template per jenis, mode manual/otomatis sesuai template). */
export async function enqueueDispatch(c: Context<AuthedEnv>, tx: DbOrTx, wo: WorkOrderRow, dedupeKey: string | null) {
  const settings = await getSettingOrDefault("work_orders", DEFAULT_WORK_ORDER_SETTINGS);
  return enqueueTemplateMessage(
    {
      templateKey: woDispatchTemplateKey(wo.type),
      to: { type: "group", targetKey: settings.technicianGroupKey },
      variables: await dispatchVariables(tx, wo),
      ref: { type: "work_order", id: wo.id },
      dedupeKey,
    },
    { tx, c },
  );
}

/**
 * Dispatch otomatis saat WO menjadi "Ditugaskan". Kegagalan (grup belum diatur, template nonaktif)
 * TIDAK membatalkan transaksi: dicatat di timeline dan dikembalikan ke UI sebagai peringatan.
 */
export async function dispatchOnAssign(c: Context<AuthedEnv>, tx: DbOrTx, wo: WorkOrderRow): Promise<DispatchResult> {
  const settings = await getSettingOrDefault("work_orders", DEFAULT_WORK_ORDER_SETTINGS);
  if (!settings.dispatchOnAssign) {
    return { ok: false, skipped: true, error: "Kirim otomatis ke grup teknisi dimatikan di Pengaturan › Work order" };
  }
  try {
    // Savepoint: kegagalan render/insert pesan tidak merusak transaksi utama
    const r = await tx.transaction((sp) => enqueueDispatch(c, sp, wo, `wo:${wo.id}:assigned`));
    return { ok: true, message: r.message, text: r.text };
  } catch (e) {
    if (!(e instanceof HTTPException)) throw e;
    await recordWoEvent(c, tx, { workOrderId: wo.id, fromStatus: wo.status, toStatus: wo.status, note: `Gagal kirim ke grup teknisi: ${e.message}` });
    return { ok: false, error: e.message };
  }
}

// ---------------------------------------------------------------------------
// Pembatalan
// ---------------------------------------------------------------------------

/**
 * Efek samping pembatalan WO (di transaksi pembatalan):
 * - PSB: layanan "Menunggu pasang" dihentikan (port ODP bebas lagi; ID pelanggan tidak pernah
 *   diterbitkan ulang) dan lead asalnya kembali "Dijadwalkan" supaya bisa dijadwalkan ulang.
 * - Semua jenis: pesan dispatch yang belum terkirim dibatalkan.
 */
export async function cancelSideEffects(c: Context<AuthedEnv>, tx: DbOrTx, wo: WorkOrderRow, reason: string) {
  const effects: string[] = [];
  if (wo.type === "psb" && wo.subscriptionId) {
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, wo.subscriptionId)).for("update");
    if (sub && sub.status === "pending_install") {
      const plan = woRule(() =>
        planStatusChange({
          from: sub.status,
          to: "terminated",
          today: todayLocal(),
          now: new Date(),
          isFasum: sub.isFasum,
          nextDueDate: sub.nextDueDate,
          reason: `WO ${wo.code} dibatalkan: ${reason}`,
        }),
      );
      const [after] = await tx
        .update(subscriptions)
        .set({ status: plan.status, ...plan.changes })
        .where(eq(subscriptions.id, sub.id))
        .returning();
      await audit(c, tx, { action: "subscription.status", entityType: "subscription", entityId: sub.id, before: sub, after: { ...after, reason: plan.changes.terminationReason } });
      effects.push("Layanan menunggu pasang dihentikan, port ODP bebas lagi");
    }
  }
  if (wo.type === "psb" && wo.leadId) {
    const [lead] = await tx.select({ id: leads.id, status: leads.status }).from(leads).where(eq(leads.id, wo.leadId)).for("update");
    if (lead && lead.status === "converted") {
      woRule(() => assertLeadTransition("converted", "scheduled", "work_order"));
      await tx.update(leads).set({ status: "scheduled" }).where(eq(leads.id, lead.id));
      await audit(c, tx, {
        action: "lead.status",
        entityType: "lead",
        entityId: lead.id,
        before: { status: lead.status },
        after: { status: "scheduled", note: `WO ${wo.code} dibatalkan: ${reason}`, workOrderId: wo.id },
      });
      effects.push("Lead kembali berstatus Dijadwalkan");
    }
  }
  const cancelled = await tx
    .update(messageOutbox)
    .set({ status: "cancelled", holdReason: null })
    .where(
      and(
        eq(messageOutbox.refType, "work_order"),
        eq(messageOutbox.refId, wo.id),
        inArray(messageOutbox.status, outboxActionStatuses("cancel")),
      ),
    )
    .returning({ id: messageOutbox.id, status: messageOutbox.status });
  for (const m of cancelled) {
    await audit(c, tx, { action: "message.cancel", entityType: "message", entityId: m.id, after: { status: m.status, reason: `WO ${wo.code} dibatalkan` } });
  }
  if (cancelled.length) effects.push(`${cancelled.length} pesan grup yang belum terkirim dibatalkan`);
  return effects;
}
