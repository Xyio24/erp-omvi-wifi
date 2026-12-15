/**
 * Layanan helpdesk: nomor tiket, timeline, perubahan status, SLA, dan pesan WhatsApp ke pelanggan.
 *
 * Semua fungsi mutasi menerima transaksi pemanggil supaya tiket, event dan audit log ikut batal bila
 * satu langkah gagal. Pesan WhatsApp (TIKET_DIBUAT / TIKET_SELESAI) diantrekan SETELAH transaksi
 * commit lewat notifyTicket: kegagalan pesan (pelanggan tanpa nomor, template nonaktif) tidak pernah
 * membatalkan tiketnya, hanya dikembalikan sebagai peringatan. Mode kirim (manual/otomatis) dan
 * pengaturan WAHA mengikuti enqueueTemplateMessage.
 */
import {
  assertTicketReopen,
  assertTicketTransition,
  DEFAULT_HELPDESK_SETTINGS,
  formatDateId,
  formatTicketCode,
  slaDueAt,
  TICKET_ACTIVE_STATUSES,
  TICKET_CATEGORY_LABELS,
  ticketCounterKey,
  TicketTransitionError,
  ticketYymm,
  todayLocal,
  type HelpdeskSettings,
  type TicketCategory,
  type TicketChannel,
  type TicketEventKind,
  type TicketPriority,
  type TicketStatus,
  type TicketVisibility,
} from "@omvi/core";
import { and, desc, eq, inArray, type DbOrTx } from "@omvi/db";
import { customers, messageTemplates, subscriptions, ticketEvents, tickets } from "@omvi/db/schema";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { writeAudit, type AuditActor } from "../lib/audit";
import { nextCounterValue } from "../lib/counters";
import { wahaConfigured } from "../lib/whatsapp";
import { getSetting, getSettingOrDefault } from "../routes/settings";
import { enqueueTemplateMessage, type PublicMessage } from "./messages";

export type TicketRow = typeof tickets.$inferSelect;

/** Ubah error aturan core (transisi tiket) menjadi 409 yang ramah. */
export function ticketRule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof TicketTransitionError) throw new HTTPException(409, { message: e.message });
    throw e;
  }
}

export function getHelpdeskSettings(): Promise<HelpdeskSettings> {
  return getSettingOrDefault("helpdesk", DEFAULT_HELPDESK_SETTINGS);
}

// ---------------------------------------------------------------------------
// Nomor & event
// ---------------------------------------------------------------------------

/** Nomor tiket berikutnya. Baris counter terkunci sampai transaksi selesai, jadi tidak ada nomor ganda. */
export async function nextTicketCode(tx: DbOrTx, now = new Date()): Promise<string> {
  const yymm = ticketYymm(now);
  return formatTicketCode(yymm, await nextCounterValue(tx, ticketCounterKey(yymm)));
}

/** Kunci baris tiket untuk perubahan (FOR UPDATE). */
export async function lockTicket(tx: DbOrTx, id: string): Promise<TicketRow> {
  const [row] = await tx.select().from(tickets).where(eq(tickets.id, id)).for("update");
  if (!row) throw new HTTPException(404, { message: "Tiket tidak ditemukan" });
  return row;
}

/**
 * Aturan "satu tiket aktif per layanan" untuk laporan pelanggan (Kotak Masuk WA dan portal): tiket aktif
 * terbaru milik pelanggan untuk layanan itu, dikunci FOR UPDATE; null bila tidak ada. Baris layanan dikunci
 * dulu supaya dua laporan bersamaan untuk layanan yang sama tidak membuat dua tiket. subscriptionId null
 * (pelanggan dengan beberapa layanan, layanan belum jelas) = tiket aktif mana pun milik pelanggan.
 */
export async function findActiveCustomerTicket(tx: DbOrTx, customerId: string, subscriptionId: string | null): Promise<TicketRow | null> {
  if (subscriptionId) await tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, subscriptionId)).for("update");
  const [active] = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(
      and(
        eq(tickets.customerId, customerId),
        subscriptionId ? eq(tickets.subscriptionId, subscriptionId) : undefined,
        inArray(tickets.status, [...TICKET_ACTIVE_STATUSES]),
      ),
    )
    .orderBy(desc(tickets.createdAt))
    .limit(1);
  return active ? lockTicket(tx, active.id) : null;
}

export interface TicketEventInput {
  ticketId: string;
  kind: TicketEventKind;
  visibility?: TicketVisibility;
  body?: string | null;
  fromStatus?: TicketStatus | null;
  toStatus?: TicketStatus | null;
  workOrderId?: string | null;
  meta?: Record<string, unknown> | null;
}

export async function recordTicketEvent(tx: DbOrTx, actor: AuditActor, e: TicketEventInput): Promise<void> {
  await tx.insert(ticketEvents).values({
    ticketId: e.ticketId,
    kind: e.kind,
    visibility: e.visibility ?? "internal",
    body: e.body ?? null,
    fromStatus: e.fromStatus ?? null,
    toStatus: e.toStatus ?? null,
    workOrderId: e.workOrderId ?? null,
    meta: e.meta ?? null,
    actorUserId: actor.userId,
  });
}

// ---------------------------------------------------------------------------
// Buat tiket
// ---------------------------------------------------------------------------

export interface CreateTicketInput {
  customerId: string | null;
  subscriptionId: string | null;
  channel: TicketChannel;
  category: TicketCategory;
  priority: TicketPriority;
  subject: string;
  description?: string | null;
  assigneeStaffId?: string | null;
  now?: Date;
}

export async function createTicket(tx: DbOrTx, actor: AuditActor, input: CreateTicketInput): Promise<TicketRow> {
  const now = input.now ?? new Date();
  const settings = await getHelpdeskSettings();
  const code = await nextTicketCode(tx, now);
  const [row] = await tx
    .insert(tickets)
    .values({
      code,
      customerId: input.customerId,
      subscriptionId: input.subscriptionId,
      channel: input.channel,
      category: input.category,
      priority: input.priority,
      subject: input.subject,
      description: input.description ?? null,
      assigneeStaffId: input.assigneeStaffId ?? null,
      slaStartedAt: now,
      slaDueAt: slaDueAt(now, input.priority, settings.slaHours),
      createdBy: actor.userId,
    })
    .returning();
  const ticket = row!;
  await recordTicketEvent(tx, actor, {
    ticketId: ticket.id,
    kind: "created",
    toStatus: "open",
    body: `Tiket dibuat (${TICKET_CATEGORY_LABELS[ticket.category]})`,
  });
  await writeAudit(tx, actor, { action: "ticket.create", entityType: "ticket", entityId: ticket.id, after: ticket });
  return ticket;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export interface StatusChange {
  ticket: TicketRow;
  /** Status berubah menjadi "resolved" pada perubahan ini (memicu pesan TIKET_SELESAI). */
  resolvedNow: boolean;
}

/**
 * Ubah status tiket yang sudah dikunci pemanggil. Mengisi resolvedAt/closedAt/firstResponseAt,
 * mencatat event & audit. Catatan wajib untuk "Selesai" dan "Dibatalkan". Catatan itu INTERNAL;
 * teks untuk pelanggan (TIKET_SELESAI) hanya berasal dari customerNote yang terpisah.
 */
export async function applyTicketStatus(
  tx: DbOrTx,
  actor: AuditActor,
  ticket: TicketRow,
  to: TicketStatus,
  note: string | null,
  now = new Date(),
  customerNote: string | null = null,
): Promise<StatusChange> {
  ticketRule(() => assertTicketTransition(ticket.status, to, { note }));
  const changes: Partial<typeof tickets.$inferInsert> = { status: to };
  if (!ticket.firstResponseAt && to !== "open") changes.firstResponseAt = now;
  if (to === "resolved") {
    changes.resolvedAt = now;
    changes.resolution = note;
  }
  if (to === "closed") changes.closedAt = now;
  if (to === "cancelled") changes.cancelReason = note;
  const [after] = await tx.update(tickets).set(changes).where(eq(tickets.id, ticket.id)).returning();
  await recordTicketEvent(tx, actor, {
    ticketId: ticket.id,
    kind: "status",
    fromStatus: ticket.status,
    toStatus: to,
    body: note,
    meta: customerNote ? { customerNote } : null,
  });
  await writeAudit(tx, actor, {
    action: "ticket.status",
    entityType: "ticket",
    entityId: ticket.id,
    before: { status: ticket.status },
    after: { status: to, note, ...(customerNote ? { customerNote } : {}) },
  });
  return { ticket: after!, resolvedNow: to === "resolved" };
}

/** Buka lagi tiket yang selesai/ditutup (maks. 7 hari sejak diselesaikan); SLA dihitung ulang dari sekarang. */
export async function reopenTicketRow(
  tx: DbOrTx,
  actor: AuditActor,
  ticket: TicketRow,
  note: string | null,
  now = new Date(),
): Promise<TicketRow> {
  ticketRule(() => assertTicketReopen(ticket, now));
  const settings = await getHelpdeskSettings();
  const [after] = await tx
    .update(tickets)
    .set({
      status: "open",
      resolvedAt: null,
      closedAt: null,
      resolution: null,
      slaStartedAt: now,
      slaDueAt: slaDueAt(now, ticket.priority, settings.slaHours),
    })
    .where(eq(tickets.id, ticket.id))
    .returning();
  await recordTicketEvent(tx, actor, {
    ticketId: ticket.id,
    kind: "status",
    fromStatus: ticket.status,
    toStatus: "open",
    body: note ? `Dibuka lagi: ${note}` : "Dibuka lagi",
    meta: { reopened: true },
  });
  await writeAudit(tx, actor, {
    action: "ticket.reopen",
    entityType: "ticket",
    entityId: ticket.id,
    before: { status: ticket.status, resolvedAt: ticket.resolvedAt, slaDueAt: ticket.slaDueAt },
    after: { status: "open", slaDueAt: after!.slaDueAt, note },
  });
  return after!;
}

/** Tanggapan staf pertama (komentar, penugasan): isi firstResponseAt sekali. */
export async function markFirstResponse(tx: DbOrTx, ticket: TicketRow, now = new Date()): Promise<void> {
  if (ticket.firstResponseAt) return;
  await tx.update(tickets).set({ firstResponseAt: now }).where(eq(tickets.id, ticket.id));
}

// ---------------------------------------------------------------------------
// Dari work order
// ---------------------------------------------------------------------------

export interface ResolveForWorkOrderResult {
  /** Tiket yang diselesaikan (kosong bila WO tidak terhubung ke tiket yang masih berjalan). */
  resolved: TicketRow[];
}

/**
 * Tandai tiket yang terhubung ke WO ini sebagai "Selesai" (dengan event di timeline). Dipanggil di
 * transaksi validasi WO oleh integrator; tidak melakukan apa pun bila tidak ada tiket berjalan.
 * Setelah transaksi commit, panggil notifyTicketsResolved(result.resolved, actor) untuk pesan ke pelanggan.
 */
export async function resolveTicketForWorkOrder(
  tx: DbOrTx,
  workOrderId: string,
  actor: AuditActor,
  opts: { note?: string | null; now?: Date } = {},
): Promise<ResolveForWorkOrderResult> {
  const now = opts.now ?? new Date();
  const linked = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(and(eq(tickets.workOrderId, workOrderId), inArray(tickets.status, ["open", "in_progress", "waiting_customer"])))
    .orderBy(tickets.createdAt);
  const resolved: TicketRow[] = [];
  for (const { id } of linked) {
    const ticket = await lockTicket(tx, id);
    // Status bisa berubah di antara select dan kunci (mis. dibatalkan staf)
    if (!["open", "in_progress", "waiting_customer"].includes(ticket.status)) continue;
    const note = opts.note?.trim() || "Work order gangguan selesai dan sudah divalidasi";
    const change = await applyTicketStatus(tx, actor, ticket, "resolved", note, now);
    await recordTicketEvent(tx, actor, {
      ticketId: ticket.id,
      kind: "work_order",
      workOrderId,
      body: "Tiket diselesaikan otomatis karena work order tervalidasi",
    });
    resolved.push(change.ticket);
  }
  return { resolved };
}

// ---------------------------------------------------------------------------
// Pesan WhatsApp (setelah commit)
// ---------------------------------------------------------------------------

export interface TicketNotifyResult {
  ticketId: string;
  ok: boolean;
  message?: PublicMessage;
  /** Teks pesan (untuk "Salin"/wa.me di mode manual). */
  text?: string;
  waMeLink?: string | null;
  /** Alasan tidak terkirim (bukan error sistem): tanpa pelanggan, nomor kosong, template nonaktif. */
  error?: string;
}

export const fmtDateTime = (d: Date) => `${formatDateId(todayLocal(d))} ${d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Jakarta" }).replace(".", ":")}`;

/**
 * Mode kirim: template manual/auto dihormati; template "both" otomatis hanya bila kirim otomatis
 * dinyalakan di Pengaturan dan WAHA siap, selain itu manual (teks + wa.me untuk dikirim manusia).
 */
export async function ticketMessageMode(templateKey: string): Promise<"auto" | "manual"> {
  const [template] = await db.select({ sendMode: messageTemplates.sendMode }).from(messageTemplates).where(eq(messageTemplates.key, templateKey));
  if (!template) throw new HTTPException(404, { message: `Template ${templateKey} tidak ditemukan` });
  if (template.sendMode === "manual") return "manual";
  if (template.sendMode === "auto") return "auto";
  const wa = await getSetting("whatsapp");
  return wa.autoEnabled && wahaConfigured().configured ? "auto" : "manual";
}

/**
 * Antrekan TIKET_DIBUAT / TIKET_SELESAI untuk pelanggan tiket. Dipanggil SETELAH transaksi commit;
 * tidak pernah melempar error (hasilnya dikembalikan ke UI sebagai peringatan). Catatan penyelesaian
 * internal tidak pernah dikirim ke pelanggan: "hasil penanganan" hanya customerNote (bawaan "Sudah ditangani").
 */
export async function notifyTicket(
  kind: "created" | "resolved",
  ticketId: string,
  actor: AuditActor,
  customerNote?: string | null,
): Promise<TicketNotifyResult> {
  try {
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    if (!ticket) return { ticketId, ok: false, error: "Tiket tidak ditemukan" };
    if (!ticket.customerId) return { ticketId, ok: false, error: "Tiket tidak terhubung ke pelanggan, pesan tidak dikirim" };
    const [customer] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, ticket.customerId));
    if (!customer) return { ticketId, ok: false, error: "Pelanggan tidak ditemukan" };

    const variables: Record<string, string> = {
      kode_tiket: ticket.code,
      kategori_tiket: TICKET_CATEGORY_LABELS[ticket.category],
      ...(kind === "created"
        ? { target_selesai: fmtDateTime(ticket.slaDueAt) }
        : { hasil_tiket: customerNote?.trim() || "Sudah ditangani" }),
    };
    const dedupeKey = kind === "created" ? `ticket:${ticket.id}:dibuat` : `ticket:${ticket.id}:selesai:${ticket.resolvedAt?.getTime() ?? 0}`;
    const templateKey = kind === "created" ? "TIKET_DIBUAT" : "TIKET_SELESAI";
    const mode = await ticketMessageMode(templateKey);
    const result = await db.transaction(async (tx) => {
      const r = await enqueueTemplateMessage(
        {
          templateKey,
          mode,
          to: { type: "customer", customerId: ticket.customerId! },
          variables,
          ref: { type: "ticket", id: ticket.id },
          dedupeKey,
        },
        { tx },
      );
      if (r.created) {
        await writeAudit(tx, actor, {
          action: "message.create",
          entityType: "message",
          entityId: r.message.id,
          after: { templateKey: r.message.templateKey, channel: r.message.channel, status: r.message.status, toLabel: r.message.toLabel, refType: "ticket", refId: ticket.id },
        });
      }
      return r;
    });
    return { ticketId, ok: true, message: result.message, text: result.text, waMeLink: result.waMeLink };
  } catch (e) {
    if (e instanceof HTTPException) return { ticketId, ok: false, error: e.message };
    console.error("Gagal mengantrekan pesan tiket", ticketId, e);
    return { ticketId, ok: false, error: "Pesan gagal diantrekan" };
  }
}

export async function notifyTicketsResolved(rows: readonly TicketRow[], actor: AuditActor): Promise<TicketNotifyResult[]> {
  const out: TicketNotifyResult[] = [];
  for (const t of rows) out.push(await notifyTicket("resolved", t.id, actor));
  return out;
}

