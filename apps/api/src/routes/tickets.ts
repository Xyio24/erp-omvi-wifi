/**
 * Helpdesk / tiket gangguan: pengganti catatan keluhan di chat WhatsApp.
 *
 * Hak akses (aturan murni di @omvi/core tickets):
 *  - owner, super_admin, admin, noc, kasir: lihat semua, buat, ubah, tugaskan, komentar, ubah status.
 *  - teknisi: hanya membaca tiket yang terhubung ke work order yang ditugaskan kepadanya (lainnya 404).
 *  - sales: tidak punya akses.
 * "Buat WO gangguan" boleh dilakukan semua penangani tiket (admin, NOC, kasir; keputusan owner #90), tanpa menu Work Order.
 * Setiap mutasi menulis ticket_events + audit log di transaksi yang sama; pesan WhatsApp diantrekan
 * setelah commit (mode manual/otomatis mengikuti template & pengaturan WhatsApp).
 */
import {
  escapeLikePattern,
  isSlaBreached,
  slaBadge,
  slaDueAt,
  TICKET_ACTIVE_STATUSES,
  TICKET_CATEGORIES,
  TICKET_MANUAL_CHANNELS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_VISIBILITIES,
  ticketAvailableActions,
  ticketPermissions,
  canUseTickets,
  canAccessAttachments,
  canCreateWorkOrderFromTicket,
  WO_OPEN_STATUSES,
  type TicketPermissions,
} from "@omvi/core";
import { and, asc, count, desc, eq, ilike, inArray, or, sql, type DbOrTx, type SQL } from "@omvi/db";
import {
  customers,
  messageOutbox,
  staff,
  staffRoles,
  subscriptions,
  ticketEvents,
  tickets,
  user as userTable,
  workOrders,
} from "@omvi/db/schema";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit, auditActor } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { toPublicMessage } from "../services/messages";
import { insertWorkOrder, requireTechnicians, resolveWorkOrder } from "../services/work-orders";
import {
  applyTicketStatus,
  createTicket,
  getHelpdeskSettings,
  lockTicket,
  markFirstResponse,
  notifyTicket,
  recordTicketEvent,
  reopenTicketRow,
  type TicketNotifyResult,
  type TicketRow,
} from "../services/tickets";
import type { AuthedEnv, CurrentUser } from "../types";

/** Jumlah kartu per kolom di papan kanban. */
export const TICKET_BOARD_LIMIT = 50;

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

const subject = z.string().trim().min(3, "Subjek minimal 3 karakter").max(160, "Subjek maksimal 160 karakter");

const CreateInput = z.object({
  customerId: z.uuid("ID pelanggan tidak valid").nullish(),
  subscriptionId: z.uuid("ID layanan tidak valid").nullish(),
  channel: z.enum(TICKET_MANUAL_CHANNELS as unknown as [string, ...string[]], "Saluran tidak dikenal").default("telepon"),
  category: z.enum(TICKET_CATEGORIES, "Kategori tidak dikenal"),
  priority: z.enum(TICKET_PRIORITIES, "Prioritas tidak dikenal").default("normal"),
  subject,
  description: optText(4000),
  assigneeStaffId: z.uuid("ID pegawai tidak valid").nullish(),
  /** Kirim konfirmasi tiket ke pelanggan (antre manual/otomatis sesuai template). */
  notifyCustomer: z.boolean().default(true),
});

const UpdateInput = z
  .object({
    subject: subject.optional(),
    description: optText(4000),
    category: z.enum(TICKET_CATEGORIES, "Kategori tidak dikenal").optional(),
    priority: z.enum(TICKET_PRIORITIES, "Prioritas tidak dikenal").optional(),
  })
  .refine((p) => Object.values(p).some((x) => x !== undefined), "Tidak ada perubahan");

const AssignInput = z.object({ assigneeStaffId: z.uuid("ID pegawai tidak valid").nullable() });
const CommentInput = z.object({
  body: z.string().trim().min(1, "Isi komentar wajib diisi").max(4000, "Komentar maksimal 4000 karakter"),
  visibility: z.enum(TICKET_VISIBILITIES, "Jenis komentar tidak dikenal").default("internal"),
});
const StatusInput = z.object({
  status: z.enum(TICKET_STATUSES, "Status tidak dikenal"),
  /** Catatan internal staf; TIDAK dikirim ke pelanggan. */
  note: z.string().trim().max(2000, "Catatan maksimal 2000 karakter").optional(),
  /** Teks "hasil penanganan" untuk pelanggan di pesan TIKET_SELESAI (opsional; bawaan "Sudah ditangani"). */
  customerNote: z.string().trim().max(500, "Teks untuk pelanggan maksimal 500 karakter").optional(),
  /** Hanya berlaku saat status menjadi "Selesai". */
  notifyCustomer: z.boolean().default(true),
});
const ReopenInput = z.object({ note: z.string().trim().max(2000).optional() });
const WorkOrderInput = z.object({
  title: optText(160),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  scheduledDate: z.iso.date("Format tanggal YYYY-MM-DD").nullish(),
  notes: optText(2000),
  technicianIds: z.array(z.uuid("ID teknisi tidak valid")).max(10, "maksimal 10 teknisi").default([]),
  leadTechnicianId: z.uuid("ID teknisi tidak valid").nullish(),
});

/** "open,in_progress" -> ["open", "in_progress"] */
const csvEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values)).min(1).optional());

const filterFields = {
  status: csvEnum(TICKET_STATUSES),
  priority: csvEnum(TICKET_PRIORITIES),
  category: csvEnum(TICKET_CATEGORIES),
  assigneeId: z.uuid("ID pegawai tidak valid").optional(),
  /** 1 = hanya tiket yang ditugaskan ke saya. */
  mine: z.enum(["0", "1"]).optional(),
  /** 1 = belum ada penanggung jawab. */
  unassigned: z.enum(["0", "1"]).optional(),
  customerId: z.uuid("ID pelanggan tidak valid").optional(),
  workOrderId: z.uuid("ID work order tidak valid").optional(),
  /** 1 = terlambat (melewati SLA, termasuk yang selesai terlambat). */
  breached: z.enum(["0", "1"]).optional(),
  q: z.string().trim().max(100).optional(),
};
const FilterQuery = z.object(filterFields);
const ListQuery = z.object({
  ...filterFields,
  sort: z.enum(["newest", "sla"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
type TicketFilter = z.infer<typeof FilterQuery>;

// ---------------------------------------------------------------------------
// Akses
// ---------------------------------------------------------------------------

interface TicketActor {
  user: CurrentUser;
  perms: TicketPermissions;
  staffId: string | null;
}

function actorOf(c: Context<AuthedEnv>): TicketActor {
  const user = c.get("user");
  const perms = ticketPermissions(user.roles);
  if (!canUseTickets(perms)) throw new HTTPException(403, { message: "Anda tidak punya akses ke menu Tiket" });
  return { user, perms, staffId: user.staffId };
}

function manageActor(c: Context<AuthedEnv>): TicketActor {
  const a = actorOf(c);
  if (!a.perms.manage) throw new HTTPException(403, { message: "Anda tidak punya akses untuk mengelola tiket" });
  return a;
}

/** Teknisi: hanya tiket yang terhubung ke WO yang ditugaskan ke dirinya. */
function scopeCondition(a: TicketActor): SQL | undefined {
  if (a.perms.viewAll) return undefined;
  if (!a.staffId) return sql`false`;
  return sql`exists (select 1 from work_order_assignees x where x.work_order_id = ${tickets.workOrderId} and x.staff_id = ${a.staffId})`;
}

/** Tiket di luar cakupan dijawab 404 supaya keberadaannya tidak bocor. */
async function loadVisible(tx: DbOrTx, id: string, a: TicketActor, lock = false): Promise<TicketRow> {
  const row = lock
    ? (await tx.select().from(tickets).where(eq(tickets.id, id)).for("update"))[0]
    : (await tx.select().from(tickets).where(eq(tickets.id, id)))[0];
  if (!row) throw new HTTPException(404, { message: "Tiket tidak ditemukan" });
  if (!a.perms.viewAll) {
    const ok = row.workOrderId && a.staffId
      ? (
          await tx.execute<{ ok: number }>(
            sql`select 1 as ok from work_order_assignees where work_order_id = ${row.workOrderId} and staff_id = ${a.staffId}`,
          )
        ).rows.length > 0
      : false;
    if (!ok) throw new HTTPException(404, { message: "Tiket tidak ditemukan" });
  }
  return row;
}

// ---------------------------------------------------------------------------
// Daftar
// ---------------------------------------------------------------------------

const ACTIVE = sql`${tickets.status} in ('open', 'in_progress', 'waiting_customer')`;
/** Berjalan & lewat SLA, atau selesai setelah SLA (sama dengan isSlaBreached di core). */
const BREACHED = sql`((${ACTIVE} and ${tickets.slaDueAt} < now()) or (${tickets.status} in ('resolved', 'closed') and ${tickets.resolvedAt} > ${tickets.slaDueAt}))`;

const listColumns = {
  id: tickets.id,
  code: tickets.code,
  channel: tickets.channel,
  category: tickets.category,
  priority: tickets.priority,
  status: tickets.status,
  subject: tickets.subject,
  customerId: tickets.customerId,
  customerCode: customers.code,
  customerName: customers.name,
  subscriptionId: tickets.subscriptionId,
  assigneeStaffId: tickets.assigneeStaffId,
  assigneeName: staff.name,
  workOrderId: tickets.workOrderId,
  slaDueAt: tickets.slaDueAt,
  firstResponseAt: tickets.firstResponseAt,
  resolvedAt: tickets.resolvedAt,
  createdAt: tickets.createdAt,
  updatedAt: tickets.updatedAt,
};

function selectList(tx: DbOrTx = db) {
  return tx
    .select(listColumns)
    .from(tickets)
    .leftJoin(customers, eq(customers.id, tickets.customerId))
    .leftJoin(staff, eq(staff.id, tickets.assigneeStaffId));
}

/** Tambahkan ringkasan SLA (dihitung server supaya UI tidak menebak jam server). */
function withSla<T extends { status: TicketRow["status"]; priority: TicketRow["priority"]; slaDueAt: Date; resolvedAt: Date | null }>(
  row: T,
  sla: Awaited<ReturnType<typeof getHelpdeskSettings>>["slaHours"],
  now = new Date(),
) {
  return { ...row, slaBreached: isSlaBreached(row, now), sla: slaBadge(row, sla, now) };
}

function filterConditions(f: TicketFilter, a: TicketActor): SQL[] {
  const conds: SQL[] = [];
  const scope = scopeCondition(a);
  if (scope) conds.push(scope);
  if (f.priority) conds.push(inArray(tickets.priority, f.priority));
  if (f.category) conds.push(inArray(tickets.category, f.category));
  if (f.assigneeId) conds.push(eq(tickets.assigneeStaffId, f.assigneeId));
  if (f.mine === "1") {
    if (!a.staffId) throw new HTTPException(403, { message: "Akun ini belum terhubung ke data pegawai" });
    conds.push(eq(tickets.assigneeStaffId, a.staffId));
  }
  if (f.unassigned === "1") conds.push(sql`${tickets.assigneeStaffId} is null`);
  if (f.customerId) conds.push(eq(tickets.customerId, f.customerId));
  if (f.workOrderId) conds.push(eq(tickets.workOrderId, f.workOrderId));
  if (f.breached === "1") conds.push(BREACHED);
  if (f.breached === "0") conds.push(sql`not ${BREACHED}`);
  if (f.q) {
    const p = `%${escapeLikePattern(f.q)}%`;
    conds.push(or(ilike(tickets.code, p), ilike(tickets.subject, p), ilike(customers.name, p), ilike(customers.code, p))!);
  }
  return conds;
}

async function statusCounts(where: SQL | undefined) {
  const rows = await db
    .select({ status: tickets.status, n: count() })
    .from(tickets)
    .leftJoin(customers, eq(customers.id, tickets.customerId))
    .where(where)
    .groupBy(tickets.status);
  const counts = Object.fromEntries(TICKET_STATUSES.map((s) => [s, 0])) as Record<(typeof TICKET_STATUSES)[number], number>;
  for (const r of rows) counts[r.status] = r.n;
  return counts;
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

async function detail(a: TicketActor, id: string) {
  const ticket = await loadVisible(db, id, a);
  const [sla, related, events, messages, creator] = await Promise.all([
    getHelpdeskSettings(),
    db.execute<{
      customer: { id: string; code: string; name: string; phone: string | null; address: string | null } | null;
      subscription: { id: string; status: string; pppoeUsername: string; packageName: string | null; odpCode: string | null; portNo: number | null } | null;
      workOrder: { id: string; code: string; status: string; type: string; title: string } | null;
      assignee: { id: string; name: string } | null;
    }>(sql`
      select
        case when cu.id is null then null else json_build_object(
          'id', cu.id, 'code', cu.code, 'name', cu.name, 'phone', cu.phone, 'address', cu.address) end as customer,
        case when s.id is null then null else json_build_object(
          'id', s.id, 'status', s.status, 'pppoeUsername', s.pppoe_username, 'packageName', pk.name,
          'odpCode', d.code, 'portNo', op.port_no) end as subscription,
        case when w.id is null then null else json_build_object(
          'id', w.id, 'code', w.code, 'status', w.status, 'type', w.type, 'title', w.title) end as "workOrder",
        case when st.id is null then null else json_build_object('id', st.id, 'name', st.name) end as assignee
      from (select 1) x
      left join customers cu on cu.id = ${ticket.customerId}
      left join subscriptions s on s.id = ${ticket.subscriptionId}
      left join packages pk on pk.id = s.package_id
      left join odp_ports op on op.id = s.odp_port_id
      left join odps d on d.id = op.odp_id
      left join work_orders w on w.id = ${ticket.workOrderId}
      left join staff st on st.id = ${ticket.assigneeStaffId}`),
    db
      .select({
        id: ticketEvents.id,
        kind: ticketEvents.kind,
        visibility: ticketEvents.visibility,
        body: ticketEvents.body,
        fromStatus: ticketEvents.fromStatus,
        toStatus: ticketEvents.toStatus,
        workOrderId: ticketEvents.workOrderId,
        workOrderCode: workOrders.code,
        meta: ticketEvents.meta,
        actorName: userTable.name,
        at: ticketEvents.at,
      })
      .from(ticketEvents)
      .leftJoin(userTable, eq(userTable.id, ticketEvents.actorUserId))
      .leftJoin(workOrders, eq(workOrders.id, ticketEvents.workOrderId))
      .where(eq(ticketEvents.ticketId, id))
      .orderBy(asc(ticketEvents.at), asc(ticketEvents.id)),
    db
      .select()
      .from(messageOutbox)
      .where(and(eq(messageOutbox.refType, "ticket"), eq(messageOutbox.refId, id)))
      .orderBy(desc(messageOutbox.createdAt))
      .limit(20),
    ticket.createdBy ? db.select({ name: userTable.name }).from(userTable).where(eq(userTable.id, ticket.createdBy)) : Promise.resolve([]),
  ]);
  const rel = related.rows[0]!;
  const hasActiveWorkOrder = Boolean(rel.workOrder && (WO_OPEN_STATUSES as readonly string[]).includes(rel.workOrder.status));
  const actions = ticketAvailableActions(a.perms, {
    status: ticket.status,
    resolvedAt: ticket.resolvedAt,
    hasSubscription: Boolean(ticket.subscriptionId),
    hasActiveWorkOrder,
  });
  // Pembuatan WO gangguan dari tiket terbuka untuk semua penangani tiket termasuk kasir (keputusan owner #90)
  const canCreateWo = canCreateWorkOrderFromTicket(a.user.roles);
  // Teknisi hanya perlu memperbaiki gangguan: tanpa komentar internal, catatan status, pesan WhatsApp
  // pelanggan, hasil/alasan penyelesaian internal.
  const manage = a.perms.manage;
  const visibleEvents = manage
    ? events
    : events
        .filter((e) => !(e.kind === "comment" && e.visibility === "internal"))
        .map((e) => (e.kind === "status" || e.kind === "update" ? { ...e, body: null, meta: null } : { ...e, meta: null }));
  const visibleTicket = manage ? ticket : { ...ticket, resolution: null, cancelReason: null };
  return {
    ...withSla(visibleTicket, sla.slaHours),
    createdByName: creator[0]?.name ?? null,
    customer: rel.customer,
    subscription: rel.subscription,
    workOrder: rel.workOrder,
    assignee: rel.assignee,
    events: visibleEvents,
    messages: manage ? messages.map(toPublicMessage) : [],
    actions: { ...actions, createWorkOrder: actions.createWorkOrder && canCreateWo },
    canViewAttachments: canAccessAttachments(a.user.roles, "ticket"),
  };
}

// ---------------------------------------------------------------------------
// Rujukan pelanggan / layanan / pegawai
// ---------------------------------------------------------------------------

/** Tentukan pelanggan & layanan tiket dari input; layanan harus milik pelanggan itu. */
async function resolveCustomerRefs(tx: DbOrTx, customerId: string | null, subscriptionId: string | null) {
  let custId = customerId;
  let subId = subscriptionId;
  if (subId) {
    const [s] = await tx.select({ id: subscriptions.id, customerId: subscriptions.customerId }).from(subscriptions).where(eq(subscriptions.id, subId));
    if (!s) throw new HTTPException(400, { message: "Layanan pelanggan tidak ditemukan" });
    if (custId && custId !== s.customerId) throw new HTTPException(400, { message: "Layanan tidak milik pelanggan yang dipilih" });
    custId = s.customerId;
  }
  if (custId) {
    const [cu] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, custId));
    if (!cu) throw new HTTPException(400, { message: "Pelanggan tidak ditemukan" });
    if (!subId) {
      // Pelanggan dengan satu layanan: tautkan otomatis supaya "Buat WO gangguan" langsung bisa dipakai
      const subs = await tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.customerId, custId)).limit(2);
      if (subs.length === 1) subId = subs[0]!.id;
    }
  }
  return { customerId: custId, subscriptionId: subId };
}

async function requireHandler(tx: DbOrTx, staffId: string) {
  const rows = await tx
    .select({ id: staff.id, name: staff.name, active: staff.active, role: staffRoles.role })
    .from(staff)
    .leftJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(eq(staff.id, staffId));
  const first = rows[0];
  if (!first) throw new HTTPException(400, { message: "Pegawai tidak ditemukan" });
  if (!first.active) throw new HTTPException(400, { message: `Pegawai ${first.name} sudah nonaktif` });
  const ok = rows.some((r) => r.role && ["owner", "super_admin", "admin", "noc", "kasir"].includes(r.role));
  if (!ok) throw new HTTPException(400, { message: `${first.name} tidak punya role yang boleh menangani tiket` });
  return first;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const ticketRoutes = new Hono<AuthedEnv>()
  // Pagar menu: role tanpa akses Tiket ditolak SEBELUM validasi masukan
  .use("*", async (c, next) => {
    actorOf(c);
    await next();
  })
  .get("/", v("query", ListQuery), async (c) => {
    const a = actorOf(c);
    const f = c.req.valid("query");
    const base = filterConditions(f, a);
    const where = and(...base, f.status ? inArray(tickets.status, f.status) : undefined);
    const order =
      f.sort === "sla"
        ? [sql`case when ${ACTIVE} then 0 else 1 end`, asc(tickets.slaDueAt), desc(tickets.id)]
        : [desc(tickets.createdAt), desc(tickets.id)];
    const [list, [total], counts, settings] = await Promise.all([
      selectList()
        .where(where)
        .orderBy(...order)
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ n: count() }).from(tickets).leftJoin(customers, eq(customers.id, tickets.customerId)).where(where),
      statusCounts(and(...base)),
      getHelpdeskSettings(),
    ]);
    const now = new Date();
    return c.json({
      items: list.map((r) => withSla(r, settings.slaHours, now)),
      total: total?.n ?? 0,
      page: f.page,
      pageSize: f.pageSize,
      counts,
    });
  })

  /** Papan kanban: kolom per status (maks. TICKET_BOARD_LIMIT kartu, yang paling mendesak dulu) + total per status. */
  .get("/board", v("query", FilterQuery), async (c) => {
    const a = actorOf(c);
    const f = c.req.valid("query");
    const base = filterConditions(f, a);
    const statuses = f.status ?? [...TICKET_STATUSES];
    const [counts, settings] = await Promise.all([statusCounts(and(...base)), getHelpdeskSettings()]);
    const now = new Date();
    const columns = await Promise.all(
      statuses.map(async (status) => ({
        status,
        total: counts[status],
        items: (
          await selectList()
            .where(and(...base, eq(tickets.status, status)))
            .orderBy(asc(tickets.slaDueAt), desc(tickets.id))
            .limit(TICKET_BOARD_LIMIT)
        ).map((r) => withSla(r, settings.slaHours, now)),
      })),
    );
    return c.json({ limit: TICKET_BOARD_LIMIT, columns });
  })

  /** Ringkasan untuk lencana menu & dashboard: tiket berjalan, terlambat, belum ada penanggung jawab, milik saya. */
  .get("/summary", async (c) => {
    const a = actorOf(c);
    const scope = scopeCondition(a);
    const [row] = await db
      .select({
        open: sql<number>`count(*) filter (where ${ACTIVE})::int`,
        breached: sql<number>`count(*) filter (where ${ACTIVE} and ${tickets.slaDueAt} < now())::int`,
        unassigned: sql<number>`count(*) filter (where ${ACTIVE} and ${tickets.assigneeStaffId} is null)::int`,
        mine: a.staffId ? sql<number>`count(*) filter (where ${ACTIVE} and ${tickets.assigneeStaffId} = ${a.staffId})::int` : sql<number>`0`,
      })
      .from(tickets)
      .where(scope);
    return c.json({ open: row?.open ?? 0, breached: row?.breached ?? 0, unassigned: row?.unassigned ?? 0, mine: row?.mine ?? 0 });
  })

  /** Pilihan untuk form tiket: pegawai yang boleh menangani tiket. */
  .get("/options", async (c) => {
    manageActor(c);
    const handlers = await db
      .selectDistinct({ id: staff.id, name: staff.name })
      .from(staff)
      .innerJoin(staffRoles, and(eq(staffRoles.staffId, staff.id), inArray(staffRoles.role, ["owner", "super_admin", "admin", "noc", "kasir"])))
      .where(eq(staff.active, true))
      .orderBy(asc(staff.name));
    // Teknisi aktif untuk dialog "Buat WO gangguan" (kasir tidak punya akses ke /work-orders/options): hanya id + nama
    const technicians = await db
      .selectDistinct({ id: staff.id, name: staff.name })
      .from(staff)
      .innerJoin(staffRoles, and(eq(staffRoles.staffId, staff.id), eq(staffRoles.role, "teknisi")))
      .where(eq(staff.active, true))
      .orderBy(asc(staff.name));
    const settings = await getHelpdeskSettings();
    return c.json({ handlers, technicians, slaHours: settings.slaHours });
  })

  .get("/:id", v("param", uuidParam), async (c) => {
    const a = actorOf(c);
    return c.json(await detail(a, c.req.valid("param").id));
  })

  /** Buat tiket (dari profil pelanggan atau mandiri). Pesan konfirmasi ke pelanggan diantrekan setelah commit. */
  .post("/", v("json", CreateInput), async (c) => {
    const a = manageActor(c);
    const input = c.req.valid("json");
    const actor = auditActor(c);
    const ticket = await db.transaction(async (tx) => {
      const refs = await resolveCustomerRefs(tx, input.customerId ?? null, input.subscriptionId ?? null);
      if (input.assigneeStaffId) await requireHandler(tx, input.assigneeStaffId);
      return createTicket(tx, actor, {
        ...refs,
        channel: input.channel as "whatsapp" | "telepon" | "datang",
        category: input.category,
        priority: input.priority,
        subject: input.subject,
        description: input.description,
        assigneeStaffId: input.assigneeStaffId ?? null,
      });
    });
    const notify: TicketNotifyResult | null = input.notifyCustomer && ticket.customerId ? await notifyTicket("created", ticket.id, actor) : null;
    return c.json({ ...(await detail(a, ticket.id)), notify }, 201);
  })

  /** Ubah subjek/deskripsi/kategori/prioritas (selama berjalan). Ganti prioritas = SLA dihitung ulang dari awal SLA. */
  .patch("/:id", v("param", uuidParam), v("json", UpdateInput), async (c) => {
    const a = manageActor(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const actor = auditActor(c);
    const settings = await getHelpdeskSettings();
    await db.transaction(async (tx) => {
      const t = await loadVisible(tx, id, a, true);
      if (!TICKET_ACTIVE_STATUSES.includes(t.status)) {
        throw new HTTPException(409, { message: "Tiket yang sudah selesai atau dibatalkan tidak bisa diubah; buka lagi dulu" });
      }
      const changes: Partial<typeof tickets.$inferInsert> = {};
      const notes: string[] = [];
      if (input.subject !== undefined && input.subject !== t.subject) {
        changes.subject = input.subject;
        notes.push("subjek");
      }
      if (input.description !== undefined && input.description !== t.description) {
        changes.description = input.description;
        notes.push("deskripsi");
      }
      if (input.category !== undefined && input.category !== t.category) {
        changes.category = input.category;
        notes.push("kategori");
      }
      if (input.priority !== undefined && input.priority !== t.priority) {
        changes.priority = input.priority;
        changes.slaDueAt = slaDueAt(t.slaStartedAt, input.priority, settings.slaHours);
        notes.push(`prioritas (${t.priority} → ${input.priority})`);
      }
      if (!notes.length) return;
      const [after] = await tx.update(tickets).set(changes).where(eq(tickets.id, id)).returning();
      await recordTicketEvent(tx, actor, { ticketId: id, kind: "update", body: `Diubah: ${notes.join(", ")}` });
      await audit(c, tx, { action: "ticket.update", entityType: "ticket", entityId: id, before: t, after });
    });
    return c.json(await detail(a, id));
  })

  /** Tugaskan / lepas penanggung jawab. */
  .put("/:id/assignee", v("param", uuidParam), v("json", AssignInput), async (c) => {
    const a = manageActor(c);
    const { id } = c.req.valid("param");
    const { assigneeStaffId } = c.req.valid("json");
    const actor = auditActor(c);
    await db.transaction(async (tx) => {
      const t = await loadVisible(tx, id, a, true);
      if (!TICKET_ACTIVE_STATUSES.includes(t.status)) {
        throw new HTTPException(409, { message: "Penanggung jawab hanya bisa diubah selama tiket berjalan" });
      }
      const handler = assigneeStaffId ? await requireHandler(tx, assigneeStaffId) : null;
      if (assigneeStaffId === t.assigneeStaffId) return;
      await tx.update(tickets).set({ assigneeStaffId }).where(eq(tickets.id, id));
      await markFirstResponse(tx, t);
      await recordTicketEvent(tx, actor, {
        ticketId: id,
        kind: "assignment",
        body: handler ? `Ditugaskan ke ${handler.name}` : "Penanggung jawab dilepas",
        meta: { assigneeStaffId },
      });
      await audit(c, tx, { action: "ticket.assign", entityType: "ticket", entityId: id, before: { assigneeStaffId: t.assigneeStaffId }, after: { assigneeStaffId } });
    });
    return c.json(await detail(a, id));
  })

  /** Komentar: "internal" (staf) atau "customer" (catatan yang boleh disampaikan ke pelanggan). */
  .post("/:id/comments", v("param", uuidParam), v("json", CommentInput), async (c) => {
    const a = manageActor(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const actor = auditActor(c);
    await db.transaction(async (tx) => {
      const t = await loadVisible(tx, id, a, true);
      if (t.status === "cancelled") throw new HTTPException(409, { message: "Tiket yang dibatalkan tidak bisa dikomentari" });
      await recordTicketEvent(tx, actor, { ticketId: id, kind: "comment", visibility: input.visibility, body: input.body });
      await markFirstResponse(tx, t);
      await audit(c, tx, {
        action: "ticket.comment",
        entityType: "ticket",
        entityId: id,
        after: { visibility: input.visibility, length: input.body.length },
      });
    });
    return c.json(await detail(a, id), 201);
  })

  /** Ubah status. "Selesai" dan "Dibatalkan" wajib disertai catatan. Pesan TIKET_SELESAI diantrekan setelah commit. */
  .post("/:id/status", v("param", uuidParam), v("json", StatusInput), async (c) => {
    const a = manageActor(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const actor = auditActor(c);
    const change = await db.transaction(async (tx) => {
      const t = await loadVisible(tx, id, a, true);
      return applyTicketStatus(tx, actor, t, input.status, input.note?.trim() || null, new Date(), input.status === "resolved" ? input.customerNote || null : null);
    });
    const notify =
      change.resolvedNow && input.notifyCustomer && change.ticket.customerId
        ? await notifyTicket("resolved", id, actor, input.customerNote || null)
        : null;
    return c.json({ ...(await detail(a, id)), notify });
  })

  /** Buka lagi tiket yang selesai/ditutup dalam 7 hari sejak diselesaikan. */
  .post("/:id/reopen", v("param", uuidParam), v("json", ReopenInput), async (c) => {
    const a = manageActor(c);
    const { id } = c.req.valid("param");
    const { note } = c.req.valid("json");
    const actor = auditActor(c);
    await db.transaction(async (tx) => {
      const t = await loadVisible(tx, id, a, true);
      await reopenTicketRow(tx, actor, t, note?.trim() || null);
    });
    return c.json(await detail(a, id));
  })

  /**
   * Buat WO gangguan dari tiket (sumber "ticket"): lewat layanan WO yang sama dengan menu Work Order,
   * lalu tautkan ke tiket. Untuk semua penangani tiket (admin, NOC, kasir; keputusan owner #90), tanpa membuka menu Work Order.
   */
  .post("/:id/work-order", v("param", uuidParam), v("json", WorkOrderInput), async (c) => {
    const a = manageActor(c);
    if (!canCreateWorkOrderFromTicket(a.user.roles)) {
      throw new HTTPException(403, { message: "Anda tidak punya akses untuk membuat work order gangguan" });
    }
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const actor = auditActor(c);
    const result = await db.transaction(async (tx) => {
      const t = await loadVisible(tx, id, a, true);
      if (!TICKET_ACTIVE_STATUSES.includes(t.status)) {
        throw new HTTPException(409, { message: "WO hanya bisa dibuat dari tiket yang masih berjalan" });
      }
      if (!t.subscriptionId) {
        throw new HTTPException(400, { message: "Tiket belum terhubung ke layanan pelanggan; pilih layanannya dulu" });
      }
      if (t.workOrderId) {
        const [wo] = await tx.select({ code: workOrders.code, status: workOrders.status }).from(workOrders).where(eq(workOrders.id, t.workOrderId));
        if (wo && (WO_OPEN_STATUSES as readonly string[]).includes(wo.status)) {
          throw new HTTPException(409, { message: `Tiket ini sudah punya WO gangguan yang berjalan (${wo.code})` });
        }
      }
      const technicians = await requireTechnicians(tx, input.technicianIds);
      const complaint = [t.subject, t.description].filter(Boolean).join(" - ").slice(0, 2000);
      const resolved = await resolveWorkOrder(tx, "gangguan", {
        subscriptionId: t.subscriptionId,
        complaint,
        source: "ticket",
        sourceRef: t.code,
      });
      const created = await insertWorkOrder(c, tx, {
        type: "gangguan",
        title: input.title ?? `${resolved.defaultTitle} (${t.code})`,
        priority: input.priority ?? t.priority,
        scheduledDate: input.scheduledDate,
        notes: input.notes,
        resolved,
        technicians,
        leadTechnicianId: input.leadTechnicianId,
        createdNote: `Dibuat dari tiket ${t.code}`,
      });
      const wo = created.workOrder;
      const toInProgress = t.status === "open";
      await tx
        .update(tickets)
        .set({ workOrderId: wo.id, ...(toInProgress ? { status: "in_progress" as const } : {}) })
        .where(eq(tickets.id, id));
      await markFirstResponse(tx, t);
      await recordTicketEvent(tx, actor, {
        ticketId: id,
        kind: "work_order",
        workOrderId: wo.id,
        body: `WO gangguan ${wo.code} dibuat dari tiket ini`,
      });
      if (toInProgress) {
        await recordTicketEvent(tx, actor, { ticketId: id, kind: "status", fromStatus: "open", toStatus: "in_progress", body: `WO ${wo.code} dibuat` });
      }
      await audit(c, tx, {
        action: "ticket.work_order",
        entityType: "ticket",
        entityId: id,
        before: { workOrderId: t.workOrderId, status: t.status },
        after: { workOrderId: wo.id, workOrderCode: wo.code, status: toInProgress ? "in_progress" : t.status },
      });
      return created;
    });
    return c.json({ ...(await detail(a, id)), dispatch: result.dispatch }, 201);
  });

