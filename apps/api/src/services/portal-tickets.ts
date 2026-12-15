/**
 * Tiket dari portal pelanggan. Semua query dibatasi ke pelanggan pemilik sesi (customerId), dan pelanggan
 * hanya melihat status serta komentar berlabel "customer"; catatan internal tidak pernah keluar (lihat
 * customerTicketTimeline di packages/core). Bila layanan yang sama masih punya tiket berjalan, laporan baru
 * menjadi komentar di tiket itu (tidak ada tiket ganda).
 */
import {
  PORTAL_TICKET_LIMITS,
  TICKET_ACTIVE_STATUSES,
  TICKET_CATEGORY_LABELS,
  TICKET_STATUS_LABELS,
  customerTicketTimeline,
  type TicketCategory,
} from "@omvi/core";
import { and, asc, desc, eq, inArray, ne, subscriptions, ticketEvents, tickets } from "@omvi/db";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { writeAudit, type AuditActor } from "../lib/audit";
import { createTicket, lockTicket, recordTicketEvent, type TicketRow } from "./tickets";

/** Tiket untuk daftar & detail pelanggan: tanpa penanggung jawab, prioritas, SLA, atau work order. */
function ticketPublic(t: TicketRow) {
  return {
    id: t.id,
    code: t.code,
    category: t.category,
    categoryLabel: TICKET_CATEGORY_LABELS[t.category],
    subject: t.subject,
    status: t.status,
    statusLabel: TICKET_STATUS_LABELS[t.status],
    active: (TICKET_ACTIVE_STATUSES as readonly string[]).includes(t.status),
    subscriptionId: t.subscriptionId,
    createdAt: t.createdAt,
    resolvedAt: t.resolvedAt,
  };
}

export async function listCustomerTickets(customerId: string) {
  const rows = await db.select().from(tickets).where(eq(tickets.customerId, customerId)).orderBy(desc(tickets.createdAt)).limit(50);
  return rows.map(ticketPublic);
}

export async function getCustomerTicket(customerId: string, ticketId: string) {
  const [t] = await db.select().from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.customerId, customerId)));
  if (!t) throw new HTTPException(404, { message: "Tiket tidak ditemukan" });
  const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id)).orderBy(asc(ticketEvents.at), asc(ticketEvents.id));
  return {
    ...ticketPublic(t),
    // Uraian hanya untuk tiket yang ditulis pelanggan sendiri; uraian tiket buatan staf bisa memuat catatan internal
    description: t.channel === "portal" ? t.description : null,
    timeline: customerTicketTimeline(events),
  };
}

/** Layanan harus milik pelanggan dan belum berhenti. */
async function ownSubscription(customerId: string, subscriptionId: string) {
  const [s] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.customerId, customerId), ne(subscriptions.status, "terminated")));
  if (!s) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
}

export interface PortalReport {
  subscriptionId: string;
  category: TicketCategory;
  description: string;
}

/** Buat tiket baru, atau komentar di tiket berjalan layanan yang sama. */
export async function reportFromPortal(customerId: string, actor: AuditActor, input: PortalReport) {
  await ownSubscription(customerId, input.subscriptionId);
  const result = await db.transaction(async (tx) => {
    // Kunci baris layanan: dua laporan bersamaan untuk layanan yang sama tidak membuat dua tiket
    await tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, input.subscriptionId)).for("update");
    const [active] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.customerId, customerId), eq(tickets.subscriptionId, input.subscriptionId), inArray(tickets.status, [...TICKET_ACTIVE_STATUSES])))
      .orderBy(desc(tickets.createdAt))
      .limit(1);
    if (active) {
      const locked = await lockTicket(tx, active.id);
      await addCustomerComment(tx, actor, locked, input.description, { category: input.category, dedupe: true });
      return { ticket: locked, deduped: true };
    }
    const ticket = await createTicket(tx, actor, {
      customerId,
      subscriptionId: input.subscriptionId,
      channel: "portal",
      category: input.category,
      priority: "normal",
      subject: `${TICKET_CATEGORY_LABELS[input.category]} (laporan dari portal)`,
      description: input.description,
    });
    return { ticket, deduped: false };
  });
  return { deduped: result.deduped, ticketId: result.ticket.id };
}

async function addCustomerComment(
  tx: Parameters<typeof recordTicketEvent>[0],
  actor: AuditActor,
  ticket: TicketRow,
  body: string,
  extra: Record<string, unknown> = {},
) {
  await recordTicketEvent(tx, actor, {
    ticketId: ticket.id,
    kind: "comment",
    visibility: "customer",
    body,
    meta: { source: "portal", ...extra },
  });
  // Naikkan waktu ubah supaya tiket muncul sebagai aktif di daftar staf
  await tx.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, ticket.id));
  await writeAudit(tx, actor, {
    action: "portal.ticket_comment",
    entityType: "ticket",
    entityId: ticket.id,
    after: { length: body.length, ...extra },
  });
}

/** Komentar pelanggan di tiket miliknya yang masih berjalan. */
export async function commentFromPortal(customerId: string, actor: AuditActor, ticketId: string, body: string) {
  const text = body.trim();
  if (!text || text.length > PORTAL_TICKET_LIMITS.commentMax) throw new HTTPException(400, { message: "Isi komentar tidak valid" });
  await db.transaction(async (tx) => {
    const ticket = await lockTicket(tx, ticketId).catch(() => null);
    // Tiket orang lain dijawab sama dengan tiket yang tidak ada
    if (!ticket || ticket.customerId !== customerId) throw new HTTPException(404, { message: "Tiket tidak ditemukan" });
    if (!(TICKET_ACTIVE_STATUSES as readonly string[]).includes(ticket.status)) {
      throw new HTTPException(409, { message: "Tiket ini sudah selesai. Buat laporan baru bila masalah masih berlanjut." });
    }
    await addCustomerComment(tx, actor, ticket, text);
  });
}
