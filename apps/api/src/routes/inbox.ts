/**
 * Kotak masuk WhatsApp: percakapan dengan pelanggan dari webhook WAHA (services/inbox.ts).
 *
 * Hak akses: admin, kasir, noc (owner dan super_admin selalu lolos); role lain 403. Isi pesan adalah data
 * pelanggan: unduhan percakapan hanya untuk admin/owner/super_admin dan tercatat di audit log.
 * Balasan staf lewat antrean pesan (message_outbox) yang sama dengan modul lain: selama kirim otomatis
 * WhatsApp belum menyala, balasan berstatus manual (teks + tautan wa.me) dan TIDAK terkirim sendiri.
 */
import { canUseTickets, INBOX_ROLES, ticketPermissions, TICKET_CATEGORIES, TICKET_PRIORITIES } from "@omvi/core";
import { and, count, desc, eq, inArray, isNull, sql, type SQL } from "@omvi/db";
import { customers, inboxConversations, inboxMessages, messageOutbox, staff, staffRoles, subscriptions } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit, auditActor } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import { autoReplyMode, matchCustomersByPhone } from "../services/inbox";
import { enqueueTemplateMessage, toPublicMessage } from "../services/messages";
import { createTicket, notifyTicket, type TicketNotifyResult } from "../services/tickets";
import type { AuthedEnv } from "../types";

const ListQuery = z.object({
  status: z.enum(["open", "done", "all"]).default("open"),
  /** 1 = hanya yang ada pesan belum dibaca. */
  unread: z.enum(["0", "1"]).optional(),
  /** 1 = hanya yang ditugaskan ke saya. */
  mine: z.enum(["0", "1"]).optional(),
  /** 1 = belum ada penanggung jawab. */
  unassigned: z.enum(["0", "1"]).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

const ReplyInput = z.object({ text: z.string().trim().min(1, "Isi balasan wajib diisi").max(2000, "Balasan maksimal 2000 karakter") });
const LinkInput = z.object({ customerId: z.uuid("ID pelanggan tidak valid").nullable() });
const AssignInput = z.object({ assigneeStaffId: z.uuid("ID pegawai tidak valid").nullable() });
const StatusInput = z.object({ status: z.enum(["open", "done"]) });
const TicketInput = z.object({
  category: z.enum(TICKET_CATEGORIES, "Kategori tidak dikenal"),
  priority: z.enum(TICKET_PRIORITIES, "Prioritas tidak dikenal").default("normal"),
  subject: z.string().trim().min(3, "Subjek minimal 3 karakter").max(160, "Subjek maksimal 160 karakter"),
  description: z.string().trim().max(4000, "Deskripsi maksimal 4000 karakter").nullish(),
  subscriptionId: z.uuid("ID layanan tidak valid").nullish(),
  notifyCustomer: z.boolean().default(true),
});

const canInbox = requireRole(...INBOX_ROLES);

async function loadConversation(tx: Pick<typeof db, "select">, id: string, lock = false) {
  const q = tx.select().from(inboxConversations).where(eq(inboxConversations.id, id));
  const [conv] = lock ? await q.for("update") : await q;
  if (!conv) throw new HTTPException(404, { message: "Percakapan tidak ditemukan" });
  return conv;
}

async function requireStaffHandler(tx: Pick<typeof db, "select">, staffId: string) {
  const rows = await tx
    .select({ id: staff.id, name: staff.name, active: staff.active, role: staffRoles.role })
    .from(staff)
    .leftJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(eq(staff.id, staffId));
  const first = rows[0];
  if (!first) throw new HTTPException(400, { message: "Pegawai tidak ditemukan" });
  if (!first.active) throw new HTTPException(400, { message: `Pegawai ${first.name} sudah nonaktif` });
  if (!rows.some((r) => r.role && ["owner", "super_admin", ...INBOX_ROLES].includes(r.role))) {
    throw new HTTPException(400, { message: `${first.name} tidak punya role yang boleh menangani kotak masuk` });
  }
  return first;
}

type ListRow = {
  id: string;
  msisdn: string;
  displayName: string | null;
  matchState: string;
  status: string;
  lastMessageAt: string;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  assigneeStaffId: string | null;
  assigneeName: string | null;
  unreadCount: number;
  lastBody: string | null;
  lastHasMedia: boolean | null;
  lastMediaType: string | null;
};

/** Ringkasan satu percakapan untuk daftar & kepala utas. */
const CONV_SELECT = sql`
  select c.id, c.msisdn, c.display_name as "displayName", c.match_state as "matchState", c.status,
    c.last_message_at as "lastMessageAt", c.customer_id as "customerId", cu.code as "customerCode", cu.name as "customerName",
    c.assignee_staff_id as "assigneeStaffId", st.name as "assigneeName",
    (select count(*)::int from inbox_messages m where m.conversation_id = c.id and m.read_at is null) as "unreadCount",
    lm.body as "lastBody", lm.has_media as "lastHasMedia", lm.media_meta->>'mimetype' as "lastMediaType"
  from inbox_conversations c
  left join customers cu on cu.id = c.customer_id
  left join staff st on st.id = c.assignee_staff_id
  left join lateral (
    select body, has_media, media_meta from inbox_messages m where m.conversation_id = c.id order by m.received_at desc limit 1
  ) lm on true`;

async function summary(id: string): Promise<ListRow> {
  const { rows } = await db.execute<ListRow>(sql`${CONV_SELECT} where c.id = ${id}`);
  const row = rows[0];
  if (!row) throw new HTTPException(404, { message: "Percakapan tidak ditemukan" });
  return row;
}

/** Utas: pesan masuk + balasan keluar (message_outbox dengan rujukan inbox), urut waktu. */
async function thread(conversationId: string) {
  const inbound = await db
    .select()
    .from(inboxMessages)
    .where(eq(inboxMessages.conversationId, conversationId))
    .orderBy(desc(inboxMessages.receivedAt))
    .limit(300);
  const outbound = await db
    .select()
    .from(messageOutbox)
    .where(and(inArray(messageOutbox.refType, ["inbox", "inbox_auto"]), eq(messageOutbox.refId, conversationId)))
    .orderBy(desc(messageOutbox.createdAt))
    .limit(300);
  const items = [
    ...inbound.map((m) => ({
      direction: "in" as const,
      id: m.id,
      at: m.receivedAt,
      body: m.body,
      hasMedia: m.hasMedia,
      media: m.mediaMeta,
      read: m.readAt !== null,
      autoAction: m.autoAction,
      ticketId: m.ticketId,
    })),
    ...outbound.map((o) => {
      const pub = toPublicMessage(o);
      return {
        direction: "out" as const,
        id: o.id,
        at: o.createdAt,
        body: o.body,
        auto: o.refType === "inbox_auto",
        templateKey: o.templateKey,
        status: o.status,
        channel: o.channel,
        holdReason: o.holdReason,
        waMeLink: pub.waMeLink,
      };
    }),
  ];
  return items.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export const inboxRoutes = new Hono<AuthedEnv>()
  .use("*", canInbox)

  /** Jumlah pesan belum dibaca (lencana menu). */
  .get("/unread-count", async (c) => {
    const [row] = await db
      .select({ messages: count(), conversations: sql<number>`count(distinct ${inboxMessages.conversationId})::int` })
      .from(inboxMessages)
      .where(isNull(inboxMessages.readAt));
    return c.json({ messages: row?.messages ?? 0, conversations: row?.conversations ?? 0 });
  })

  .get("/conversations", v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const user = c.get("user");
    const conds: SQL[] = [];
    if (f.status !== "all") conds.push(sql`c.status = ${f.status}`);
    if (f.unread === "1") conds.push(sql`exists (select 1 from inbox_messages m where m.conversation_id = c.id and m.read_at is null)`);
    if (f.mine === "1") conds.push(user.staffId ? sql`c.assignee_staff_id = ${user.staffId}` : sql`false`);
    if (f.unassigned === "1") conds.push(sql`c.assignee_staff_id is null`);
    if (f.q) {
      const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
      const digits = f.q.replace(/\D/g, "");
      conds.push(
        sql`(c.display_name ilike ${like} or cu.name ilike ${like} or cu.code ilike ${like}${digits.length >= 4 ? sql` or c.msisdn like ${`%${digits}%`}` : sql``})`,
      );
    }
    const where = conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``;
    const [{ rows: totals }, { rows }] = await Promise.all([
      db.execute<{ total: number }>(
        sql`select count(*)::int as total from inbox_conversations c left join customers cu on cu.id = c.customer_id ${where}`,
      ),
      db.execute<ListRow>(sql`${CONV_SELECT} ${where} order by c.last_message_at desc limit ${f.pageSize} offset ${(f.page - 1) * f.pageSize}`),
    ]);
    return c.json({ items: rows, total: totals[0]?.total ?? 0, page: f.page, pageSize: f.pageSize });
  })

  .get("/conversations/:id", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const conv = await summary(id);
    const user = c.get("user");
    const perms = ticketPermissions(user.roles);
    // Pelanggan yang cocok lebih dari satu: kirim kandidatnya supaya staf bisa memilih tautan.
    const candidates =
      conv.matchState === "ambiguous"
        ? (await matchCustomersByPhone(db, conv.msisdn)).customerIds
        : [];
    const candidateRows = candidates.length
      ? await db.select({ id: customers.id, code: customers.code, name: customers.name }).from(customers).where(inArray(customers.id, candidates))
      : [];
    const liveSubs = conv.customerId
      ? await db
          .select({ id: subscriptions.id, status: subscriptions.status })
          .from(subscriptions)
          .where(and(eq(subscriptions.customerId, conv.customerId), sql`${subscriptions.status} <> 'terminated'`))
      : [];
    return c.json({
      conversation: conv,
      messages: await thread(id),
      candidates: candidateRows,
      liveSubscriptions: liveSubs,
      canCreateTicket: canUseTickets(perms) && perms.manage,
    });
  })

  /** Tandai semua pesan masuk di percakapan ini sudah dibaca. */
  .post("/conversations/:id/read", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const user = c.get("user");
    await loadConversation(db, id);
    const rows = await db
      .update(inboxMessages)
      .set({ readAt: new Date(), readBy: user.id })
      .where(and(eq(inboxMessages.conversationId, id), isNull(inboxMessages.readAt)))
      .returning({ id: inboxMessages.id });
    return c.json({ marked: rows.length });
  })

  /** Balas lewat antrean pesan: manual (wa.me/salin) selama kirim otomatis WhatsApp belum menyala. */
  .post("/conversations/:id/reply", v("param", uuidParam), v("json", ReplyInput), async (c) => {
    const { id } = c.req.valid("param");
    const { text } = c.req.valid("json");
    const user = c.get("user");
    const mode = await autoReplyMode("INBOX_BALAS");
    const result = await db.transaction(async (tx) => {
      const conv = await loadConversation(tx, id, true);
      const r = await enqueueTemplateMessage(
        {
          templateKey: "INBOX_BALAS",
          mode,
          to: { type: "phone", phone: conv.msisdn, name: conv.displayName },
          variables: { isi_pesan: text },
          ref: { type: "inbox", id: conv.id },
        },
        { tx, c },
      );
      const now = new Date();
      await tx.update(inboxMessages).set({ readAt: now, readBy: user.id }).where(and(eq(inboxMessages.conversationId, id), isNull(inboxMessages.readAt)));
      // Pembalas pertama menjadi penanggung jawab bila belum ada.
      if (!conv.assigneeStaffId && user.staffId) await tx.update(inboxConversations).set({ assigneeStaffId: user.staffId }).where(eq(inboxConversations.id, id));
      await audit(c, tx, { action: "inbox.reply", entityType: "inbox_conversation", entityId: id, after: { messageId: r.message.id, status: r.message.status, length: text.length } });
      return r;
    });
    return c.json({ message: result.message, text: result.text, waMeLink: result.waMeLink, sent: result.message.status === "queued" }, 201);
  })

  /** Tautkan percakapan ke pelanggan secara manual; null = lepas dan kembali ke pencocokan nomor otomatis. */
  .put("/conversations/:id/customer", v("param", uuidParam), v("json", LinkInput), async (c) => {
    const { id } = c.req.valid("param");
    const { customerId } = c.req.valid("json");
    await db.transaction(async (tx) => {
      const conv = await loadConversation(tx, id, true);
      let change: { customerId: string | null; matchState: "single" | "ambiguous" | "none" | "manual" };
      if (customerId) {
        const [cu] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
        if (!cu) throw new HTTPException(400, { message: "Pelanggan tidak ditemukan" });
        change = { customerId, matchState: "manual" };
      } else {
        const m = await matchCustomersByPhone(tx, conv.msisdn);
        change = { customerId: m.customerId, matchState: m.state };
      }
      await tx.update(inboxConversations).set(change).where(eq(inboxConversations.id, id));
      await audit(c, tx, {
        action: "inbox.link_customer",
        entityType: "inbox_conversation",
        entityId: id,
        before: { customerId: conv.customerId, matchState: conv.matchState },
        after: change,
      });
    });
    return c.json(await summary(id));
  })

  .put("/conversations/:id/assignee", v("param", uuidParam), v("json", AssignInput), async (c) => {
    const { id } = c.req.valid("param");
    const { assigneeStaffId } = c.req.valid("json");
    await db.transaction(async (tx) => {
      const conv = await loadConversation(tx, id, true);
      if (assigneeStaffId) await requireStaffHandler(tx, assigneeStaffId);
      if (conv.assigneeStaffId === assigneeStaffId) return;
      await tx.update(inboxConversations).set({ assigneeStaffId }).where(eq(inboxConversations.id, id));
      await audit(c, tx, {
        action: "inbox.assign",
        entityType: "inbox_conversation",
        entityId: id,
        before: { assigneeStaffId: conv.assigneeStaffId },
        after: { assigneeStaffId },
      });
    });
    return c.json(await summary(id));
  })

  /** Tandai selesai / buka lagi. Pesan baru dari pelanggan membuka percakapan otomatis. */
  .put("/conversations/:id/status", v("param", uuidParam), v("json", StatusInput), async (c) => {
    const { id } = c.req.valid("param");
    const { status } = c.req.valid("json");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const conv = await loadConversation(tx, id, true);
      if (conv.status === status) return;
      await tx.update(inboxConversations).set({ status }).where(eq(inboxConversations.id, id));
      // Selesai = semua pesan dianggap sudah ditangani (tidak lagi menambah lencana).
      if (status === "done") await tx.update(inboxMessages).set({ readAt: new Date(), readBy: user.id }).where(and(eq(inboxMessages.conversationId, id), isNull(inboxMessages.readAt)));
      await audit(c, tx, { action: "inbox.status", entityType: "inbox_conversation", entityId: id, before: { status: conv.status }, after: { status } });
    });
    return c.json(await summary(id));
  })

  /** "Buat tiket" dari sebuah pesan (saluran WhatsApp); hanya untuk percakapan yang sudah terhubung ke pelanggan. */
  .post("/messages/:id/ticket", v("param", uuidParam), v("json", TicketInput), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const perms = ticketPermissions(c.get("user").roles);
    if (!perms.manage) throw new HTTPException(403, { message: "Anda tidak punya akses untuk membuat tiket" });
    const actor = auditActor(c);
    const ticket = await db.transaction(async (tx) => {
      const [msg] = await tx.select().from(inboxMessages).where(eq(inboxMessages.id, id)).for("update");
      if (!msg) throw new HTTPException(404, { message: "Pesan tidak ditemukan" });
      if (msg.ticketId) throw new HTTPException(409, { message: "Pesan ini sudah dibuatkan tiket" });
      const conv = await loadConversation(tx, msg.conversationId);
      if (!conv.customerId) throw new HTTPException(409, { message: "Tautkan percakapan ke pelanggan dulu sebelum membuat tiket" });
      let subscriptionId: string | null = null;
      if (input.subscriptionId) {
        const [sub] = await tx
          .select({ id: subscriptions.id })
          .from(subscriptions)
          .where(and(eq(subscriptions.id, input.subscriptionId), eq(subscriptions.customerId, conv.customerId)));
        if (!sub) throw new HTTPException(400, { message: "Layanan bukan milik pelanggan ini" });
        subscriptionId = sub.id;
      }
      const t = await createTicket(tx, actor, {
        customerId: conv.customerId,
        subscriptionId,
        channel: "whatsapp",
        category: input.category,
        priority: input.priority,
        subject: input.subject,
        description: input.description ?? null,
      });
      await tx.update(inboxMessages).set({ ticketId: t.id }).where(eq(inboxMessages.id, id));
      await audit(c, tx, { action: "inbox.create_ticket", entityType: "inbox_conversation", entityId: conv.id, after: { messageId: id, ticketId: t.id } });
      return t;
    });
    const notify: TicketNotifyResult | null = input.notifyCustomer ? await notifyTicket("created", ticket.id, actor) : null;
    return c.json({ ticket: { id: ticket.id, code: ticket.code }, notify }, 201);
  })

  /** Unduh seluruh percakapan (JSON). Data pelanggan: hanya admin/owner/super_admin, dicatat di audit log. */
  .get("/conversations/:id/export", v("param", uuidParam), async (c) => {
    const user = c.get("user");
    if (!hasRole(user, ["admin"])) throw new HTTPException(403, { message: "Hanya admin yang boleh mengunduh percakapan" });
    const { id } = c.req.valid("param");
    const conv = await summary(id);
    const messages = await thread(id);
    await db.transaction((tx) =>
      audit(c, tx, { action: "inbox.export", entityType: "inbox_conversation", entityId: id, after: { messageCount: messages.length } }),
    );
    c.header("Content-Disposition", `attachment; filename="percakapan-${conv.msisdn}.json"`);
    return c.json({ exportedAt: new Date().toISOString(), conversation: conv, messages });
  });
