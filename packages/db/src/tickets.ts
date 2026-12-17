/**
 * Inti transaksional tiket yang dipakai bersama oleh API (apps/api/src/services/tickets.ts) dan worker
 * (apps/worker/src/alarm-tickets.ts): nomor dari tabel counters, insert tiket, event timeline, dan audit log
 * pada transaksi pemanggil. Worker tidak boleh mengimpor kode API, jadi logika yang sama tinggal di sini
 * supaya tiket buatan staf dan tiket otomatis dari alarm tidak bisa menyimpang satu sama lain.
 *
 * Aturan bisnis (transisi status, SLA, teks) tetap di @omvi/core; di sini hanya penulisan ke database.
 */
import {
  formatTicketCode,
  slaDueAt,
  ticketCounterKey,
  ticketYymm,
  type TicketCategory,
  type TicketChannel,
  type TicketEventKind,
  type TicketPriority,
  type TicketSlaHours,
  type TicketStatus,
  type TicketVisibility,
} from "@omvi/core";
import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { auditLogs, counters, ticketEvents, tickets } from "./schema";

export type TicketRowShared = typeof tickets.$inferSelect;

/** Pelaku untuk event & audit: userId null = proses sistem (mis. "Sistem NOC"). */
export interface TicketActor {
  userId: string | null;
  label: string;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Naikkan counter `key` dan kembalikan nilai barunya (mulai 1). Aman dipanggil paralel: baris counter terkunci
 * sampai transaksi pemanggil selesai, jadi dua transaksi tidak pernah mendapat nomor yang sama. Bila transaksi
 * dibatalkan, nomornya ikut batal (tidak ada nomor loncat).
 */
export async function nextCounterValue(tx: DbOrTx, key: string): Promise<number> {
  const [row] = await tx
    .insert(counters)
    .values({ key, value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return row!.value;
}

/** Nomor tiket berikutnya (TKT-YYMM-NNN) untuk bulan `now`. */
export async function nextTicketCode(tx: DbOrTx, now = new Date()): Promise<string> {
  const yymm = ticketYymm(now);
  return formatTicketCode(yymm, await nextCounterValue(tx, ticketCounterKey(yymm)));
}

export interface TicketEventRecord {
  ticketId: string;
  kind: TicketEventKind;
  visibility?: TicketVisibility;
  body?: string | null;
  fromStatus?: TicketStatus | null;
  toStatus?: TicketStatus | null;
  workOrderId?: string | null;
  meta?: Record<string, unknown> | null;
  actorUserId?: string | null;
}

export async function insertTicketEvent(tx: DbOrTx, e: TicketEventRecord): Promise<void> {
  await tx.insert(ticketEvents).values({
    ticketId: e.ticketId,
    kind: e.kind,
    visibility: e.visibility ?? "internal",
    body: e.body ?? null,
    fromStatus: e.fromStatus ?? null,
    toStatus: e.toStatus ?? null,
    workOrderId: e.workOrderId ?? null,
    meta: e.meta ?? null,
    actorUserId: e.actorUserId ?? null,
  });
}

export interface InsertTicketInput {
  customerId: string | null;
  subscriptionId: string | null;
  channel: TicketChannel;
  category: TicketCategory;
  priority: TicketPriority;
  subject: string;
  description?: string | null;
  assigneeStaffId?: string | null;
  now: Date;
  slaHours: TicketSlaHours;
  actor: TicketActor;
  /** Isi event "created" di timeline. */
  createdEventBody: string;
  createdEventMeta?: Record<string, unknown> | null;
  /** Isi `after` audit "ticket.create"; default: seluruh baris tiket. */
  auditAfter?: (ticket: TicketRowShared) => unknown;
}

/** Buat tiket: nomor, baris tiket (SLA dari prioritas), event "created" dan audit "ticket.create". */
export async function insertTicketWithEvents(tx: DbOrTx, input: InsertTicketInput): Promise<TicketRowShared> {
  const code = await nextTicketCode(tx, input.now);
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
      slaStartedAt: input.now,
      slaDueAt: slaDueAt(input.now, input.priority, input.slaHours),
      createdBy: input.actor.userId,
    })
    .returning();
  const ticket = row!;
  await insertTicketEvent(tx, {
    ticketId: ticket.id,
    kind: "created",
    toStatus: "open",
    body: input.createdEventBody,
    meta: input.createdEventMeta ?? null,
    actorUserId: input.actor.userId,
  });
  await insertAudit(tx, input.actor, {
    action: "ticket.create",
    entityId: ticket.id,
    after: input.auditAfter ? input.auditAfter(ticket) : ticket,
  });
  return ticket;
}

export interface ApplyStatusInput {
  /** Baris tiket yang sudah dikunci pemanggil (FOR UPDATE); transisinya sudah divalidasi pemanggil. */
  ticket: TicketRowShared;
  to: TicketStatus;
  note: string | null;
  now: Date;
  actor: TicketActor;
  /** meta event status (mis. customerNote atau source alarm). */
  eventMeta?: Record<string, unknown> | null;
  /** Isi `after` audit "ticket.status"; default { status, note }. */
  auditAfter?: Record<string, unknown>;
}

/**
 * Tulis perubahan status tiket: kolom waktu (firstResponseAt, resolvedAt, closedAt, cancelReason), event "status"
 * dan audit "ticket.status". Validasi transisi (assertTicketTransition) adalah tugas pemanggil.
 */
export async function writeTicketStatusChange(tx: DbOrTx, input: ApplyStatusInput): Promise<TicketRowShared> {
  const { ticket, to, note, now } = input;
  const changes: Partial<typeof tickets.$inferInsert> = { status: to };
  if (!ticket.firstResponseAt && to !== "open") changes.firstResponseAt = now;
  if (to === "resolved") {
    changes.resolvedAt = now;
    changes.resolution = note;
  }
  if (to === "closed") changes.closedAt = now;
  if (to === "cancelled") changes.cancelReason = note;
  const [after] = await tx.update(tickets).set(changes).where(eq(tickets.id, ticket.id)).returning();
  await insertTicketEvent(tx, {
    ticketId: ticket.id,
    kind: "status",
    fromStatus: ticket.status,
    toStatus: to,
    body: note,
    meta: input.eventMeta ?? null,
    actorUserId: input.actor.userId,
  });
  await insertAudit(tx, input.actor, {
    action: "ticket.status",
    entityId: ticket.id,
    before: { status: ticket.status },
    after: input.auditAfter ?? { status: to, note },
  });
  return after!;
}

async function insertAudit(tx: DbOrTx, actor: TicketActor, e: { action: string; entityId: string; before?: unknown; after?: unknown }): Promise<void> {
  await tx.insert(auditLogs).values({
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: e.action,
    entityType: "ticket",
    entityId: e.entityId,
    before: e.before === undefined ? null : e.before,
    after: e.after === undefined ? null : e.after,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
  });
}
