/**
 * Work order (WO): pengganti sheet "Shet Wo RK/ODP", "WO.Pasng Baru", "Jadwal New" dan Apps Script
 * woRK/woODP/submitFormPelanggan.
 *
 * Hak akses (aturan murni di @omvi/core work-orders/access):
 *  - admin (owner & super admin selalu lolos): semua WO; buat, ubah, tugaskan, batalkan, kirim ulang,
 *    kembalikan untuk revisi; boleh mengisi hasil atas nama teknisi.
 *  - noc: lihat semua; buat & kelola WO gangguan.
 *  - teknisi: hanya WO yang ditugaskan ke data pegawainya (WO lain = 404); mulai, simpan & kirim hasil.
 *  - sales: hanya WO yang terhubung ke lead miliknya (baca saja).
 * Setiap transisi menulis work_order_events + audit log di transaksi yang sama.
 * Validasi super admin (efek samping aktivasi, stok, kas, topologi): services/work-order-validation.ts.
 */
import {
  assertWoTransition,
  BUSINESS_TIMEZONE,
  canAccessAttachments,
  canUseWorkOrders,
  canViewWorkOrder,
  escapeLikePattern,
  isWoEditable,
  mergeWoSubmission,
  WO_PAYLOAD_IDENTITY_KEYS,
  WO_PAYLOAD_SCHEMAS,
  WO_PRIORITIES,
  WO_STATUS_LABELS,
  WO_STATUSES,
  WO_SUBMISSION_SCHEMAS,
  WO_TYPES,
  woAvailableActions,
  woChecklist,
  woMissingFields,
  woPermissions,
  woSubmissionRefs,
  type WoPermissions,
  type WoStatus,
} from "@omvi/core";
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql, type DbOrTx, type SQL } from "@omvi/db";
import {
  areas,
  attachments,
  cashAccounts,
  customers,
  items,
  leads,
  messageOutbox,
  odps,
  ontModels,
  staff,
  staffRoles,
  user as userTable,
  workOrderAssignees,
  workOrderEvents,
  workOrders,
} from "@omvi/db/schema";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { LATLNG } from "../lib/geo-sql";
import { uuidParam, v } from "../lib/validate";
import { idempotent } from "../middleware/idempotency";
import { toPublicMessage } from "../services/messages";
import {
  assertCanValidate,
  countPendingValidation,
  listPendingValidation,
  previewValidation,
  userCanValidate,
  validateWorkOrder,
  type ValidationResult,
} from "../services/work-order-validation";
import {
  cancelSideEffects,
  dispatchOnAssign,
  enqueueDispatch,
  insertWorkOrder,
  listAssignees,
  lockWorkOrder,
  recordWoEvent,
  replaceAssignees,
  requireTechnicians,
  resolveWorkOrder,
  woRule,
  type DispatchResult,
  type WorkOrderRow,
} from "../services/work-orders";
import type { AuthedEnv, CurrentUser } from "../types";

/** Jumlah kartu per kolom di papan kanban. */
export const WO_BOARD_LIMIT = 50;

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `maksimal ${max} karakter`)
    .transform((s) => (s === "" ? null : s))
    .nullish();

const isoDate = z.iso.date("Format tanggal YYYY-MM-DD");
const technicianIds = z.array(z.uuid("ID teknisi tidak valid")).max(10, "maksimal 10 teknisi");
const rawObject = z.record(z.string(), z.unknown(), "Harus berupa objek");

const CreateInput = z.object({
  type: z.enum(WO_TYPES, "Jenis work order tidak dikenal"),
  title: optText(160),
  priority: z.enum(WO_PRIORITIES).default("normal"),
  scheduledDate: isoDate.nullish(),
  notes: optText(2000),
  payload: rawObject,
  technicianIds: technicianIds.default([]),
  leadTechnicianId: z.uuid("ID teknisi tidak valid").nullish(),
});

const UpdateInput = z
  .object({
    title: z.string().trim().min(1, "Judul tidak boleh kosong").max(160).optional(),
    priority: z.enum(WO_PRIORITIES).optional(),
    scheduledDate: isoDate.nullish(),
    notes: optText(2000),
    payload: rawObject.optional(),
  })
  .refine((p) => Object.values(p).some((x) => x !== undefined), "Tidak ada perubahan");

const AssigneesInput = z.object({ technicianIds, leadTechnicianId: z.uuid("ID teknisi tidak valid").nullish() });
const SubmissionInput = z.object({ submission: rawObject });
const SubmitInput = z.object({ submission: rawObject.optional() });
const ReturnInput = z.object({ note: z.string().trim().min(1, "Catatan revisi wajib diisi").max(1000) });
const CancelInput = z.object({ reason: z.string().trim().min(1, "Alasan pembatalan wajib diisi").max(500) });
const ValidateInput = z.object({
  installDate: isoDate.nullish(),
  skipStock: z.object({ reason: z.string().trim().min(1, "Alasan wajib diisi untuk validasi tanpa potong stok").max(500) }).nullish(),
});

/** "psb,gangguan" -> ["psb", "gangguan"] */
const csvEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values)).min(1).optional());

const PendingQuery = z.object({
  type: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(WO_TYPES)).min(1).optional()),
  areaId: z.uuid("ID area tidak valid").optional(),
  technicianId: z.uuid("ID teknisi tidak valid").optional(),
});

const filterFields = {
  type: csvEnum(WO_TYPES),
  status: csvEnum(WO_STATUSES),
  assigneeId: z.uuid("ID teknisi tidak valid").optional(),
  areaId: z.uuid("ID area tidak valid").optional(),
  /** Rentang tanggal (YYYY-MM-DD, WIB) pada tanggal dibuat atau jadwal. */
  dateField: z.enum(["created", "scheduled"]).default("created"),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(100).optional(),
  /** 1 = hanya WO yang ditugaskan ke saya ("Tugas Saya"). */
  mine: z.enum(["0", "1"]).optional(),
};
const dateOrder = <T extends { from?: string; to?: string }>(f: T) => !f.from || !f.to || f.from <= f.to;
const dateOrderError = { message: "Tanggal awal harus sebelum atau sama dengan tanggal akhir", path: ["to"] };
const FilterQuery = z.object(filterFields).refine(dateOrder, dateOrderError);
const ListQuery = z
  .object({
    ...filterFields,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine(dateOrder, dateOrderError);
type WoFilter = z.infer<typeof FilterQuery>;

/** Validasi payload/submission per jenis; path error diberi awalan nama isian (payload.areaId, ...). */
function parseFor<S extends z.ZodType>(schema: S, raw: unknown, prefix: string): z.output<S> {
  const r = schema.safeParse(raw);
  // ZodRealError (turunan Error) supaya ditangkap onError Hono; ZodError biasa bukan Error
  if (!r.success) throw new z.ZodRealError(r.error.issues.map((i) => ({ ...i, path: [prefix, ...i.path] })));
  return r.data;
}

// ---------------------------------------------------------------------------
// Akses
// ---------------------------------------------------------------------------

interface WoActor {
  user: CurrentUser;
  perms: WoPermissions;
  staffId: string | null;
}

function actorOf(c: Context<AuthedEnv>): WoActor {
  const user = c.get("user");
  const perms = woPermissions(user.roles);
  if (!canUseWorkOrders(perms)) throw new HTTPException(403, { message: "Anda tidak punya akses ke menu Work Order" });
  if (!perms.viewAll && !user.staffId) throw new HTTPException(403, { message: "Akun ini belum terhubung ke data pegawai" });
  return { user, perms, staffId: user.staffId };
}

/** Pembatasan daftar: teknisi = WO yang ditugaskan; sales = WO dari lead miliknya. */
function scopeCondition(a: WoActor): SQL | undefined {
  if (a.perms.viewAll) return undefined;
  const conds: SQL[] = [];
  if (a.perms.viewAssigned) {
    conds.push(sql`exists (select 1 from work_order_assignees x where x.work_order_id = ${workOrders.id} and x.staff_id = ${a.staffId})`);
  }
  if (a.perms.viewOwnLeads) {
    conds.push(sql`exists (select 1 from leads l where l.id = ${workOrders.leadId} and l.closing_by_staff_id = ${a.staffId})`);
  }
  return conds.length ? or(...conds) : sql`false`;
}

interface VisibleWo {
  wo: WorkOrderRow;
  isAssignee: boolean;
  isOwnLead: boolean;
}

/** WO yang tidak boleh dilihat dijawab 404 supaya keberadaannya tidak bocor. */
async function loadVisible(tx: DbOrTx, id: string, a: WoActor, lock = false): Promise<VisibleWo> {
  const wo = lock ? await lockWorkOrder(tx, id) : (await tx.select().from(workOrders).where(eq(workOrders.id, id)))[0];
  if (!wo) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
  let isAssignee = false;
  let isOwnLead = false;
  if (a.staffId) {
    const [as] = await tx
      .select({ staffId: workOrderAssignees.staffId })
      .from(workOrderAssignees)
      .where(and(eq(workOrderAssignees.workOrderId, id), eq(workOrderAssignees.staffId, a.staffId)));
    isAssignee = Boolean(as);
    if (wo.leadId) {
      const [lead] = await tx.select({ closingByStaffId: leads.closingByStaffId }).from(leads).where(eq(leads.id, wo.leadId));
      isOwnLead = lead?.closingByStaffId === a.staffId;
    }
  }
  if (!canViewWorkOrder(a.perms, { isAssignee, isOwnLead })) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
  return { wo, isAssignee, isOwnLead };
}

function assertManage(a: WoActor, wo: WorkOrderRow) {
  if (!a.perms.manageTypes.includes(wo.type)) throw new HTTPException(403, { message: "Anda tidak punya akses untuk mengelola work order jenis ini" });
}

function assertWork(a: WoActor, v: VisibleWo) {
  if (!(a.perms.workAll || (a.perms.workAssigned && v.isAssignee))) {
    throw new HTTPException(403, { message: "Hanya teknisi yang ditugaskan (atau admin) yang bisa mengerjakan work order ini" });
  }
}

/** Antrean validasi: validator (owner/super admin/role di pengaturan) dan admin. */
async function assertQueueAccess(c: Context<AuthedEnv>, a: WoActor) {
  if (a.perms.workAll) return;
  await assertCanValidate(c);
}

const statusLabel = (s: WoStatus) => `"${WO_STATUS_LABELS[s]}"`;

// ---------------------------------------------------------------------------
// Daftar
// ---------------------------------------------------------------------------

const assigneesJson = sql<{ staffId: string; name: string; isLead: boolean }[]>`coalesce((
  select json_agg(json_build_object('staffId', a.staff_id, 'name', s.name, 'isLead', a.is_lead) order by a.is_lead desc, s.name)
  from work_order_assignees a join staff s on s.id = a.staff_id
  where a.work_order_id = ${workOrders.id}), '[]'::json)`;

const listColumns = {
  id: workOrders.id,
  code: workOrders.code,
  type: workOrders.type,
  status: workOrders.status,
  priority: workOrders.priority,
  title: workOrders.title,
  scheduledDate: workOrders.scheduledDate,
  submittedAt: workOrders.submittedAt,
  createdAt: workOrders.createdAt,
  updatedAt: workOrders.updatedAt,
  leadId: workOrders.leadId,
  customerId: workOrders.customerId,
  customerCode: customers.code,
  customerName: customers.name,
  areaId: workOrders.areaId,
  areaName: areas.name,
  customerPhone: customers.phone,
  /** Titik tujuan lapangan (tombol Navigasi di PWA): lokasi baru (pindah), rumah pelanggan, lalu rencana/lokasi di data WO. */
  targetLocation: sql<{ lat: number; lng: number } | null>`coalesce(
    case when ${workOrders.type} = 'relocate' then ${workOrders.payload}->'newLocation' end,
    (${LATLNG("customers.location")})::jsonb,
    ${workOrders.payload}->'plannedLocation',
    ${workOrders.payload}->'location')`,
  assignees: assigneesJson,
};

function selectList(tx: DbOrTx = db) {
  return tx
    .select(listColumns)
    .from(workOrders)
    .leftJoin(customers, eq(customers.id, workOrders.customerId))
    .leftJoin(areas, eq(areas.id, workOrders.areaId));
}

/** Kondisi filter (tanpa status) + pembatasan per role. */
function filterConditions(f: WoFilter, a: WoActor): SQL[] {
  const conds: SQL[] = [];
  const scope = scopeCondition(a);
  if (scope) conds.push(scope);
  if (f.mine === "1") {
    if (!a.staffId) throw new HTTPException(403, { message: "Akun ini belum terhubung ke data pegawai" });
    conds.push(sql`exists (select 1 from work_order_assignees x where x.work_order_id = ${workOrders.id} and x.staff_id = ${a.staffId})`);
  }
  if (f.type) conds.push(inArray(workOrders.type, f.type));
  if (f.assigneeId) {
    conds.push(sql`exists (select 1 from work_order_assignees x where x.work_order_id = ${workOrders.id} and x.staff_id = ${f.assigneeId})`);
  }
  if (f.areaId) conds.push(eq(workOrders.areaId, f.areaId));
  if (f.dateField === "scheduled") {
    if (f.from) conds.push(gte(workOrders.scheduledDate, f.from));
    if (f.to) conds.push(lte(workOrders.scheduledDate, f.to));
  } else {
    if (f.from) conds.push(sql`${workOrders.createdAt} >= (${f.from}::date)::timestamp at time zone ${BUSINESS_TIMEZONE}`);
    if (f.to) conds.push(sql`${workOrders.createdAt} < (${f.to}::date + 1)::timestamp at time zone ${BUSINESS_TIMEZONE}`);
  }
  if (f.q) {
    const p = `%${escapeLikePattern(f.q)}%`;
    conds.push(or(ilike(workOrders.code, p), ilike(workOrders.title, p), ilike(customers.name, p), ilike(customers.code, p))!);
  }
  return conds;
}

async function statusCounts(where: SQL | undefined): Promise<Record<WoStatus, number>> {
  const rows = await db
    .select({ status: workOrders.status, n: count() })
    .from(workOrders)
    .leftJoin(customers, eq(customers.id, workOrders.customerId))
    .where(where)
    .groupBy(workOrders.status);
  const counts = Object.fromEntries(WO_STATUSES.map((s) => [s, 0])) as Record<WoStatus, number>;
  for (const r of rows) counts[r.status] = r.n;
  return counts;
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

async function detail(c: Context<AuthedEnv>, a: WoActor, id: string) {
  const v = await loadVisible(db, id, a);
  const { wo } = v;

  const [assignees, events, related, messages, [creator]] = await Promise.all([
    listAssignees(db, id),
    db
      .select({
        id: workOrderEvents.id,
        fromStatus: workOrderEvents.fromStatus,
        toStatus: workOrderEvents.toStatus,
        note: workOrderEvents.note,
        actorName: userTable.name,
        at: workOrderEvents.at,
      })
      .from(workOrderEvents)
      .leftJoin(userTable, eq(userTable.id, workOrderEvents.actorUserId))
      .where(eq(workOrderEvents.workOrderId, id))
      .orderBy(asc(workOrderEvents.at), asc(workOrderEvents.id)),
    db.execute<{
      customer: { id: string; code: string; name: string; phone: string | null; address: string | null; location: unknown } | null;
      subscription: { id: string; status: string; pppoeUsername: string; packageName: string | null; odpCode: string | null; portNo: number | null } | null;
      lead: { id: string; name: string; status: string; closingByName: string | null } | null;
      topology: { areaId: string | null; areaName: string | null; areaShortCode: string | null; rkId: string | null; rkCode: string | null; odpId: string | null; odpCode: string | null };
    }>(sql`
      select
        case when cu.id is null then null else json_build_object(
          'id', cu.id, 'code', cu.code, 'name', cu.name, 'phone', cu.phone, 'address', cu.address,
          'location', ${LATLNG("cu.location")}) end as customer,
        case when s.id is null then null else json_build_object(
          'id', s.id, 'status', s.status, 'pppoeUsername', s.pppoe_username, 'packageName', pk.name,
          'odpCode', sd.code, 'portNo', sop.port_no) end as subscription,
        case when l.id is null then null else json_build_object(
          'id', l.id, 'name', l.name, 'status', l.status, 'closingByName', coalesce(ls.name, l.closing_by_label)) end as lead,
        json_build_object('areaId', a.id, 'areaName', a.name, 'areaShortCode', a.short_code,
          'rkId', r.id, 'rkCode', r.code, 'odpId', d.id, 'odpCode', d.code) as topology
      from (select 1) x
      left join customers cu on cu.id = ${wo.customerId}
      left join subscriptions s on s.id = ${wo.subscriptionId}
      left join packages pk on pk.id = s.package_id
      left join odp_ports sop on sop.id = s.odp_port_id
      left join odps sd on sd.id = sop.odp_id
      left join leads l on l.id = ${wo.leadId}
      left join staff ls on ls.id = l.closing_by_staff_id
      left join areas a on a.id = ${wo.areaId}
      left join rks r on r.id = ${wo.rkId}
      left join odps d on d.id = ${wo.odpId}`),
    db
      .select()
      .from(messageOutbox)
      .where(and(eq(messageOutbox.refType, "work_order"), eq(messageOutbox.refId, id)))
      .orderBy(desc(messageOutbox.createdAt))
      .limit(20),
    wo.createdBy ? db.select({ name: userTable.name }).from(userTable).where(eq(userTable.id, wo.createdBy)) : Promise.resolve([]),
  ]);

  const submission = wo.submission ?? {};
  const rel = related.rows[0]!;
  return {
    ...wo,
    createdByName: creator?.name ?? null,
    assignees,
    events,
    customer: rel.customer,
    subscription: rel.subscription,
    lead: rel.lead,
    topology: rel.topology,
    messages: messages.map(toPublicMessage),
    checklist: woChecklist(wo.type, submission),
    missing: woMissingFields(wo.type, submission),
    actions: woAvailableActions(a.perms, wo, { isAssignee: v.isAssignee, canValidate: await userCanValidate(a.user.roles) }),
    isAssignee: v.isAssignee,
    canViewAttachments: canAccessAttachments(a.user.roles, "work_order"),
  };
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

/** Rujukan di submission harus ada; foto harus lampiran milik WO ini. */
async function assertSubmissionRefs(tx: DbOrTx, wo: WorkOrderRow, submission: unknown) {
  const refs = woSubmissionRefs(wo.type, submission);
  const countIn = async (rows: Promise<{ id: string }[]>) => (await rows).length;
  if (refs.attachmentIds.length) {
    const n = await countIn(
      tx
        .select({ id: attachments.id })
        .from(attachments)
        .where(and(inArray(attachments.id, refs.attachmentIds), eq(attachments.ownerType, "work_order"), eq(attachments.ownerId, wo.id))),
    );
    if (n !== refs.attachmentIds.length) throw new HTTPException(400, { message: "Foto harus berupa lampiran yang diunggah ke work order ini" });
  }
  if (refs.itemIds.length) {
    const n = await countIn(tx.select({ id: items.id }).from(items).where(inArray(items.id, refs.itemIds)));
    if (n !== refs.itemIds.length) throw new HTTPException(400, { message: "Barang material tidak ditemukan" });
  }
  if (refs.staffIds.length) {
    const n = await countIn(tx.select({ id: staff.id }).from(staff).where(inArray(staff.id, refs.staffIds)));
    if (n !== refs.staffIds.length) throw new HTTPException(400, { message: "Penanggung jawab tidak ditemukan" });
  }
  if (refs.ontModelIds.length) {
    const n = await countIn(tx.select({ id: ontModels.id }).from(ontModels).where(inArray(ontModels.id, refs.ontModelIds)));
    if (n !== refs.ontModelIds.length) throw new HTTPException(400, { message: "Model ONT tidak ditemukan" });
  }
  if (refs.cashAccountIds.length) {
    const n = await countIn(
      tx.select({ id: cashAccounts.id }).from(cashAccounts).where(and(inArray(cashAccounts.id, refs.cashAccountIds), eq(cashAccounts.active, true))),
    );
    if (n !== refs.cashAccountIds.length) throw new HTTPException(400, { message: "Akun kas tidak ditemukan atau nonaktif" });
  }
  if (refs.odpIds.length) {
    const n = await countIn(tx.select({ id: odps.id }).from(odps).where(inArray(odps.id, refs.odpIds)));
    if (n !== refs.odpIds.length) throw new HTTPException(400, { message: "ODP induk tidak ditemukan" });
  }
}

/** Gabungkan simpanan sebagian ke submission lama, validasi nilai & rujukan. */
async function mergedSubmission(tx: DbOrTx, wo: WorkOrderRow, raw: unknown): Promise<Record<string, unknown>> {
  const schema = WO_SUBMISSION_SCHEMAS[wo.type];
  const patch = raw === undefined ? {} : parseFor(schema, raw, "submission");
  const merged = parseFor(schema, mergeWoSubmission(wo.type, wo.submission, patch), "submission") as Record<string, unknown>;
  await assertSubmissionRefs(tx, wo, merged);
  return merged;
}

/** Status harus "Dikerjakan" untuk mengisi hasil. */
function assertInProgress(wo: WorkOrderRow) {
  if (wo.status !== "in_progress") {
    throw new HTTPException(409, {
      message:
        wo.status === "assigned"
          ? "Tekan \"Mulai kerjakan\" dulu sebelum mengisi hasil"
          : `Hasil tidak bisa diisi saat work order berstatus ${statusLabel(wo.status)}`,
    });
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Respons mutasi: detail terbaru + hasil dispatch (bila ada). */
async function respond(
  c: Context<AuthedEnv>,
  a: WoActor,
  id: string,
  extra: { dispatch?: DispatchResult | null; effects?: string[]; validation?: ValidationResult | null } = {},
  status: 200 | 201 = 200,
) {
  return c.json({ ...(await detail(c, a, id)), dispatch: extra.dispatch ?? null, effects: extra.effects ?? [], validation: extra.validation ?? null }, status);
}

export const workOrderRoutes = new Hono<AuthedEnv>()
  // Pagar menu: role tanpa akses Work Order ditolak SEBELUM validasi masukan (tanpa bocoran bentuk skema)
  .use("*", async (c, next) => {
    actorOf(c);
    await next();
  })
  .get("/", v("query", ListQuery), async (c) => {
    const a = actorOf(c);
    const f = c.req.valid("query");
    const base = filterConditions(f, a);
    const where = and(...base, f.status ? inArray(workOrders.status, f.status) : undefined);
    const [list, [total], counts] = await Promise.all([
      selectList()
        .where(where)
        .orderBy(desc(workOrders.createdAt), desc(workOrders.id))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ n: count() }).from(workOrders).leftJoin(customers, eq(customers.id, workOrders.customerId)).where(where),
      statusCounts(and(...base)),
    ]);
    return c.json({ items: list, total: total?.n ?? 0, page: f.page, pageSize: f.pageSize, counts });
  })

  /** Papan kanban: kolom per status (maks. WO_BOARD_LIMIT kartu) + total per status. */
  .get("/board", v("query", FilterQuery), async (c) => {
    const a = actorOf(c);
    const f = c.req.valid("query");
    const base = filterConditions(f, a);
    const statuses = f.status ?? [...WO_STATUSES];
    const [counts, columns] = await Promise.all([
      statusCounts(and(...base)),
      Promise.all(
        statuses.map(async (status) => ({
          status,
          items: await selectList()
            .where(and(...base, eq(workOrders.status, status)))
            .orderBy(sql`${workOrders.scheduledDate} asc nulls last`, desc(workOrders.createdAt))
            .limit(WO_BOARD_LIMIT),
        })),
      ),
    ]);
    return c.json({ limit: WO_BOARD_LIMIT, columns: columns.map((col) => ({ ...col, total: counts[col.status] })) });
  })

  /** Pilihan untuk form WO: teknisi aktif, model ONT, akun kas aktif, barang material. */
  .get("/options", async (c) => {
    const a = actorOf(c);
    if (!a.perms.createTypes.length && !a.perms.workAll && !a.perms.workAssigned) {
      throw new HTTPException(403, { message: "Anda tidak punya akses untuk aksi ini" });
    }
    const [technicians, models, accounts, itemRows] = await Promise.all([
      db
        .selectDistinct({ id: staff.id, name: staff.name })
        .from(staff)
        .innerJoin(staffRoles, and(eq(staffRoles.staffId, staff.id), eq(staffRoles.role, "teknisi")))
        .where(eq(staff.active, true))
        .orderBy(asc(staff.name)),
      db.select({ id: ontModels.id, name: ontModels.name }).from(ontModels).orderBy(asc(ontModels.name)),
      db
        .select({ id: cashAccounts.id, name: cashAccounts.name, type: cashAccounts.type })
        .from(cashAccounts)
        .where(eq(cashAccounts.active, true))
        .orderBy(asc(cashAccounts.name)),
      db
        .select({ id: items.id, name: items.name, unit: items.unit, sku: items.sku })
        .from(items)
        .where(eq(items.active, true))
        .orderBy(asc(items.name))
        .limit(500),
    ]);
    return c.json({ technicians, ontModels: models, cashAccounts: accounts, items: itemRows });
  })

  /** Antrean "Menunggu validasi" (terlama dulu) untuk validator & admin. */
  .get("/pending-validation", v("query", PendingQuery), async (c) => {
    const a = actorOf(c);
    await assertQueueAccess(c, a);
    return c.json({ items: await listPendingValidation(c.req.valid("query")) });
  })
  .get("/pending-validation/count", async (c) => {
    const a = actorOf(c);
    await assertQueueAccess(c, a);
    return c.json({ count: await countPendingValidation() });
  })

  .get("/:id", v("param", uuidParam), async (c) => {
    const a = actorOf(c);
    return c.json(await detail(c, a, c.req.valid("param").id));
  })

  /** Pratinjau validasi: semua efek samping dijalankan di transaksi yang dibatalkan (tidak ada yang berubah). */
  .post("/:id/validation/preview", v("param", uuidParam), v("json", ValidateInput), async (c) => {
    const a = actorOf(c);
    await assertCanValidate(c);
    const { id } = c.req.valid("param");
    await loadVisible(db, id, a);
    return c.json(await previewValidation(c, id, c.req.valid("json")));
  })

  /** Validasi super admin: submitted -> validated -> closed beserta seluruh efek sampingnya (satu transaksi). */
  .post("/:id/validate", v("param", uuidParam), v("json", ValidateInput), async (c) => {
    const a = actorOf(c);
    await assertCanValidate(c);
    const { id } = c.req.valid("param");
    await loadVisible(db, id, a);
    const validation = await validateWorkOrder(c, id, c.req.valid("json"));
    return respond(c, a, id, { validation });
  })

  /** Buat WO per jenis. Bila teknisi dipilih, WO langsung "Ditugaskan" dan dikirim ke grup teknisi. */
  .post("/", v("json", CreateInput), async (c) => {
    const a = actorOf(c);
    const input = c.req.valid("json");
    if (!a.perms.createTypes.includes(input.type)) {
      throw new HTTPException(403, { message: "Anda tidak punya akses untuk membuat work order jenis ini" });
    }
    const payload = parseFor(WO_PAYLOAD_SCHEMAS[input.type], input.payload, "payload") as Record<string, unknown>;
    const result = await db.transaction(async (tx) => {
      const technicians = await requireTechnicians(tx, input.technicianIds);
      const resolved = await resolveWorkOrder(tx, input.type, payload);
      return insertWorkOrder(c, tx, {
        type: input.type,
        title: input.title,
        priority: input.priority,
        scheduledDate: input.scheduledDate,
        notes: input.notes,
        resolved,
        technicians,
        leadTechnicianId: input.leadTechnicianId,
      });
    });
    return respond(c, a, result.workOrder.id, { dispatch: result.dispatch }, 201);
  })

  /** Ubah judul/prioritas/jadwal/catatan/payload selama draft atau ditugaskan. */
  .patch("/:id", v("param", uuidParam), v("json", UpdateInput), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    await db.transaction(async (tx) => {
      const { wo } = await loadVisible(tx, id, a, true);
      assertManage(a, wo);
      if (!isWoEditable(wo.status)) {
        throw new HTTPException(409, { message: `Work order berstatus ${statusLabel(wo.status)} tidak bisa diubah lagi` });
      }
      const changes: Partial<typeof workOrders.$inferInsert> = {};
      if (input.title !== undefined) changes.title = input.title;
      if (input.priority !== undefined) changes.priority = input.priority;
      if (input.scheduledDate !== undefined) changes.scheduledDate = input.scheduledDate;
      if (input.notes !== undefined) changes.notes = input.notes;
      if (input.payload !== undefined) {
        const parsed = parseFor(WO_PAYLOAD_SCHEMAS[wo.type], input.payload, "payload") as Record<string, unknown>;
        const before = wo.payload as Record<string, unknown>;
        for (const key of WO_PAYLOAD_IDENTITY_KEYS[wo.type]) {
          if (JSON.stringify(parsed[key] ?? null) !== JSON.stringify(before[key] ?? null)) {
            throw new HTTPException(409, {
              message: `Isian "${key}" tidak bisa diubah setelah WO dibuat; batalkan WO ini lalu buat work order baru`,
            });
          }
        }
        changes.payload = (await resolveWorkOrder(tx, wo.type, parsed, wo.id)).payload;
      }
      const [after] = await tx.update(workOrders).set(changes).where(eq(workOrders.id, id)).returning();
      await audit(c, tx, { action: "work_order.update", entityType: "work_order", entityId: id, before: wo, after });
    });
    return respond(c, a, id);
  })

  /** Tugaskan / ganti / lepas teknisi. Draft + teknisi = "Ditugaskan" (dan dikirim ke grup). */
  .put("/:id/assignees", v("param", uuidParam), v("json", AssigneesInput), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const dispatch = await db.transaction(async (tx) => {
      const { wo } = await loadVisible(tx, id, a, true);
      assertManage(a, wo);
      if (!["draft", "assigned", "in_progress"].includes(wo.status)) {
        throw new HTTPException(409, { message: `Teknisi tidak bisa diubah saat work order berstatus ${statusLabel(wo.status)}` });
      }
      const techs = await requireTechnicians(tx, input.technicianIds);
      if (!techs.length && wo.status !== "draft") {
        throw new HTTPException(400, { message: "Work order yang sudah ditugaskan harus punya minimal satu teknisi" });
      }
      const before = await listAssignees(tx, id);
      await replaceAssignees(tx, id, techs, input.leadTechnicianId);
      const names = techs.map((t) => t.name).join(", ");
      let updated = wo;
      if (wo.status === "draft" && techs.length) {
        woRule(() => assertWoTransition("draft", "assigned", { assigneeCount: techs.length }));
        [updated] = (await tx.update(workOrders).set({ status: "assigned" }).where(eq(workOrders.id, id)).returning()) as [WorkOrderRow];
        await recordWoEvent(c, tx, { workOrderId: id, fromStatus: "draft", toStatus: "assigned", note: `Ditugaskan ke ${names}` });
      } else {
        await recordWoEvent(c, tx, { workOrderId: id, fromStatus: wo.status, toStatus: wo.status, note: names ? `Teknisi: ${names}` : "Semua teknisi dilepas" });
      }
      await audit(c, tx, {
        action: "work_order.assign",
        entityType: "work_order",
        entityId: id,
        before: { status: wo.status, assignees: before.map((x) => x.name) },
        after: { status: updated.status, assignees: techs.map((t) => t.name) },
      });
      return updated.status === "assigned" && wo.status === "draft" ? dispatchOnAssign(c, tx, updated) : null;
    });
    return respond(c, a, id, { dispatch });
  })

  /** Teknisi mulai mengerjakan (assigned -> in_progress). Header Idempotency-Key opsional (PWA offline). */
  .post("/:id/start", idempotent(), v("param", uuidParam), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const vis = await loadVisible(tx, id, a, true);
      assertWork(a, vis);
      woRule(() => assertWoTransition(vis.wo.status, "in_progress"));
      if (vis.wo.status !== "assigned") throw new HTTPException(409, { message: "Work order ini tidak sedang menunggu dikerjakan" });
      await tx.update(workOrders).set({ status: "in_progress" }).where(eq(workOrders.id, id));
      await recordWoEvent(c, tx, { workOrderId: id, fromStatus: "assigned", toStatus: "in_progress", note: "Mulai dikerjakan" });
      await audit(c, tx, { action: "work_order.start", entityType: "work_order", entityId: id, before: { status: vis.wo.status }, after: { status: "in_progress" } });
    });
    return respond(c, a, id);
  })

  /** Simpan hasil sebagian (PSB: tahap 1 & 2 dulu). Tidak mengubah status. */
  .patch("/:id/submission", idempotent(), v("param", uuidParam), v("json", SubmissionInput), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    const { submission } = c.req.valid("json");
    await db.transaction(async (tx) => {
      const vis = await loadVisible(tx, id, a, true);
      assertWork(a, vis);
      assertInProgress(vis.wo);
      const merged = await mergedSubmission(tx, vis.wo, submission);
      await tx.update(workOrders).set({ submission: merged }).where(eq(workOrders.id, id));
      await audit(c, tx, { action: "work_order.submission", entityType: "work_order", entityId: id, before: vis.wo.submission, after: merged });
    });
    return respond(c, a, id);
  })

  /** Kirim hasil (in_progress -> submitted). Semua isian wajib per jenis harus lengkap. */
  .post("/:id/submit", idempotent(), v("param", uuidParam), v("json", SubmitInput), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    const { submission } = c.req.valid("json");
    await db.transaction(async (tx) => {
      const vis = await loadVisible(tx, id, a, true);
      assertWork(a, vis);
      assertInProgress(vis.wo);
      const merged = await mergedSubmission(tx, vis.wo, submission);
      const missing = woMissingFields(vis.wo.type, merged);
      if (missing.length) throw new HTTPException(400, { message: `Data belum lengkap: ${missing.join(", ")}` });
      woRule(() => assertWoTransition("in_progress", "submitted"));
      await tx.update(workOrders).set({ status: "submitted", submission: merged, submittedAt: new Date() }).where(eq(workOrders.id, id));
      await recordWoEvent(c, tx, { workOrderId: id, fromStatus: "in_progress", toStatus: "submitted", note: "Hasil dikirim untuk validasi" });
      await audit(c, tx, {
        action: "work_order.submit",
        entityType: "work_order",
        entityId: id,
        before: { status: vis.wo.status, submission: vis.wo.submission },
        after: { status: "submitted", submission: merged },
      });
    });
    return respond(c, a, id);
  })

  /** Kembalikan untuk revisi (submitted -> in_progress), catatan wajib. */
  .post("/:id/return", v("param", uuidParam), v("json", ReturnInput), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    const { note } = c.req.valid("json");
    await db.transaction(async (tx) => {
      const { wo } = await loadVisible(tx, id, a, true);
      assertManage(a, wo);
      woRule(() => assertWoTransition(wo.status, "in_progress", { note }));
      if (wo.status !== "submitted") throw new HTTPException(409, { message: "Hanya work order yang menunggu validasi yang bisa dikembalikan" });
      await tx.update(workOrders).set({ status: "in_progress", submittedAt: null }).where(eq(workOrders.id, id));
      await recordWoEvent(c, tx, { workOrderId: id, fromStatus: "submitted", toStatus: "in_progress", note: `Dikembalikan untuk revisi: ${note}` });
      await audit(c, tx, { action: "work_order.return", entityType: "work_order", entityId: id, before: { status: wo.status }, after: { status: "in_progress", note } });
    });
    return respond(c, a, id);
  })

  /** Batalkan (alasan wajib). PSB: layanan menunggu pasang dihentikan & lead kembali dijadwalkan. */
  .post("/:id/cancel", v("param", uuidParam), v("json", CancelInput), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const effects = await db.transaction(async (tx) => {
      const { wo } = await loadVisible(tx, id, a, true);
      assertManage(a, wo);
      woRule(() => assertWoTransition(wo.status, "cancelled", { note: reason }));
      const [after] = (await tx
        .update(workOrders)
        .set({ status: "cancelled", cancelReason: reason })
        .where(eq(workOrders.id, id))
        .returning()) as [WorkOrderRow];
      await recordWoEvent(c, tx, { workOrderId: id, fromStatus: wo.status, toStatus: "cancelled", note: reason });
      const fx = await cancelSideEffects(c, tx, after, reason);
      await audit(c, tx, {
        action: "work_order.cancel",
        entityType: "work_order",
        entityId: id,
        before: { status: wo.status },
        after: { status: "cancelled", reason, effects: fx },
      });
      return fx;
    });
    return respond(c, a, id, { effects });
  })

  /** "Kirim ulang ke grup": render template & antrekan lagi (mode manual/otomatis mengikuti template). */
  .post("/:id/dispatch", v("param", uuidParam), async (c) => {
    const a = actorOf(c);
    const { id } = c.req.valid("param");
    const result = await db.transaction(async (tx) => {
      const { wo } = await loadVisible(tx, id, a, true);
      assertManage(a, wo);
      if (wo.status !== "assigned" && wo.status !== "in_progress") {
        throw new HTTPException(409, { message: `Work order berstatus ${statusLabel(wo.status)} tidak dikirim ke grup` });
      }
      const r = await enqueueDispatch(c, tx, wo, null);
      await recordWoEvent(c, tx, { workOrderId: id, fromStatus: wo.status, toStatus: wo.status, note: "Dikirim ulang ke grup teknisi" });
      return r;
    });
    return respond(c, a, id, { dispatch: { ok: true, message: result.message, text: result.text } });
  });

