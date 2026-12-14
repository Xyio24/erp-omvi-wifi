/**
 * Menu "Pesan WhatsApp": tulis pesan dari template (manual via wa.me atau antre via WAHA),
 * log antrean, dan aksi coba ulang / batal / tandai terkirim. Pengiriman otomatis dilakukan
 * apps/worker; API hanya menulis ke message_outbox.
 * Role: admin, kasir, noc (owner & super admin selalu boleh). Teknisi & sales tidak.
 */
import {
  OUTBOX_STATUSES,
  initialOutboxState,
  normalizeMsisdn,
  outboxActionAllowed,
  outboxActionStatuses,
  OUTBOX_STATUS_LABELS,
  type OutboxAction,
} from "@omvi/core";
import { and, count, desc, eq, ilike, inArray, or, sql, type SQL } from "@omvi/db";
import { customers, messageOutbox, user as userTable, waTargets } from "@omvi/db/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { wahaConfigured } from "../lib/whatsapp";
import { requireRole } from "../middleware/auth";
import { enqueueTemplateMessage, renderTemplateMessage, toPublicMessage, type OutboxRow } from "../services/messages";
import type { AuthedEnv } from "../types";
import { getSetting } from "./settings";

/** Role yang boleh mengirim & melihat log pesan. */
export const MESSAGE_SENDER_ROLES = ["admin", "kasir", "noc"] as const;
const canSend = requireRole(...MESSAGE_SENDER_ROLES);

const templateKey = z.string().regex(/^[A-Z0-9_]{2,60}$/, "kunci template tidak valid");
export const targetKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, "kunci grup: huruf kecil, angka, _ (2–40 karakter)");

const recipientSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("customer"), customerId: z.uuid("ID pelanggan tidak valid") }),
  z.object({
    type: z.literal("phone"),
    phone: z.string().trim().min(8, "nomor terlalu pendek").max(30),
    name: z.string().trim().max(80).nullish(),
  }),
  z.object({ type: z.literal("group"), targetKey: targetKeySchema }),
]);

const variablesSchema = z
  .record(z.string().regex(/^[a-z0-9_]{1,40}$/, "nama variabel tidak valid"), z.string().max(2000, "nilai variabel terlalu panjang"))
  .refine((r) => Object.keys(r).length <= 60, "terlalu banyak variabel");

const ComposeInput = z.object({
  templateKey,
  to: recipientSchema,
  variables: variablesSchema.optional(),
});

const SendInput = ComposeInput.extend({
  /** auto = antre via WAHA, manual = salin / buka wa.me lalu tandai terkirim. */
  mode: z.enum(["auto", "manual"]),
  ref: z.object({ type: z.string().regex(/^[a-z][a-z_]{1,39}$/, "jenis rujukan tidak valid"), id: z.uuid() }).nullish(),
});

const ListQuery = z.object({
  status: z.enum(OUTBOX_STATUSES).optional(),
  channel: z.enum(["waha", "manual"]).optional(),
  templateKey: templateKey.optional(),
  /** Kunci grup tujuan (wa_targets.key). */
  target: targetKeySchema.optional(),
  /** Cari di nama tujuan, chat ID, atau isi pesan. */
  q: z.string().trim().max(80).optional(),
  refType: z.string().regex(/^[a-z][a-z_]{1,39}$/).optional(),
  refId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** Escape wildcard LIKE supaya input pengguna dicari apa adanya. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

const ACTION_AUDIT: Record<OutboxAction, string> = { retry: "message.retry", cancel: "message.cancel", markSent: "message.mark_sent" };
const ACTION_REFUSED: Record<OutboxAction, string> = {
  retry: "Hanya pesan WAHA yang gagal atau dibatalkan yang bisa dicoba ulang",
  cancel: "Pesan yang sedang dikirim atau sudah terkirim tidak bisa dibatalkan",
  markSent: "Pesan ini tidak bisa ditandai terkirim",
};

/** Ubah status satu pesan secara atomik (baris dikunci; worker melewati baris yang terkunci). */
async function transition(
  c: Context<AuthedEnv>,
  id: string,
  action: OutboxAction,
  changes: (before: OutboxRow) => Promise<Partial<typeof messageOutbox.$inferInsert>> | Partial<typeof messageOutbox.$inferInsert>,
) {
  const row = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(messageOutbox).where(eq(messageOutbox.id, id)).for("update");
    if (!before) throw new HTTPException(404, { message: "Pesan tidak ditemukan" });
    if (!outboxActionAllowed(action, before)) {
      throw new HTTPException(409, { message: `${ACTION_REFUSED[action]} (status: ${OUTBOX_STATUS_LABELS[before.status]})` });
    }
    const [after] = await tx
      .update(messageOutbox)
      .set(await changes(before))
      .where(and(eq(messageOutbox.id, id), inArray(messageOutbox.status, outboxActionStatuses(action))))
      .returning();
    if (!after) throw new HTTPException(409, { message: "Status pesan baru saja berubah, muat ulang lalu coba lagi" });
    const snapshot = (r: OutboxRow) => ({ status: r.status, channel: r.channel, attempts: r.attempts, lastError: r.lastError, holdReason: r.holdReason });
    await audit(c, tx, { action: ACTION_AUDIT[action], entityType: "message", entityId: id, before: snapshot(before), after: snapshot(after) });
    return after;
  });
  return toPublicMessage(row);
}

export const messageRoutes = new Hono<AuthedEnv>()
  /** Log pesan dengan filter & halaman; `counts` = jumlah per status (filter lain tetap berlaku). */
  .get("/", canSend, v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const base: SQL[] = [];
    if (f.channel) base.push(eq(messageOutbox.channel, f.channel));
    if (f.templateKey) base.push(eq(messageOutbox.templateKey, f.templateKey));
    if (f.target) {
      base.push(sql`${messageOutbox.toChatId} = (select ${waTargets.chatId} from ${waTargets} where ${waTargets.key} = ${f.target})`);
    }
    if (f.refType) base.push(eq(messageOutbox.refType, f.refType));
    if (f.refId) base.push(eq(messageOutbox.refId, f.refId));
    if (f.q) {
      const p = likePattern(f.q);
      base.push(or(ilike(messageOutbox.toLabel, p), ilike(messageOutbox.toChatId, p), ilike(messageOutbox.body, p))!);
    }
    const where = and(...base, ...(f.status ? [eq(messageOutbox.status, f.status)] : []));

    const [items, [total], perStatus] = await Promise.all([
      db
        .select({ message: messageOutbox, createdByName: userTable.name })
        .from(messageOutbox)
        .leftJoin(userTable, eq(userTable.id, messageOutbox.createdBy))
        .where(where)
        .orderBy(desc(messageOutbox.createdAt), desc(messageOutbox.id))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ n: count() }).from(messageOutbox).where(where),
      db
        .select({ status: messageOutbox.status, n: count() })
        .from(messageOutbox)
        .where(and(...base))
        .groupBy(messageOutbox.status),
    ]);

    return c.json({
      items: items.map((r) => ({ ...toPublicMessage(r.message), createdByName: r.createdByName })),
      total: total?.n ?? 0,
      page: f.page,
      pageSize: f.pageSize,
      counts: Object.fromEntries(OUTBOX_STATUSES.map((s) => [s, perStatus.find((p) => p.status === s)?.n ?? 0])),
    });
  })
  /** Cari pelanggan untuk tujuan pesan (nama, ID pelanggan, atau nomor). */
  .get("/recipients", canSend, v("query", z.object({ q: z.string().trim().min(1, "isi kata kunci").max(80) })), async (c) => {
    const { q } = c.req.valid("query");
    const conds: SQL[] = [ilike(customers.name, likePattern(q)), ilike(customers.code, likePattern(q))];
    // Nomor dicocokkan hanya angkanya (tersimpan bisa "0812-...", "62812...", "+62 812 ...").
    const digits = q.replace(/\D/g, "").replace(/^(62|0)/, "");
    if (digits.length >= 4) conds.push(sql`regexp_replace(coalesce(${customers.phone}, ''), '[^0-9]', '', 'g') like ${likePattern(digits)}`);
    const rows = await db
      .select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone, address: customers.address })
      .from(customers)
      .where(or(...conds))
      .orderBy(customers.name)
      .limit(20);
    return c.json(rows.map((r) => ({ ...r, hasValidPhone: normalizeMsisdn(r.phone) !== null })));
  })
  /** Pratinjau teks untuk tujuan tertentu tanpa menyimpan. Variabel kosong tetap tampil sebagai {{...}}. */
  .post("/preview", canSend, v("json", ComposeInput), async (c) => {
    const input = c.req.valid("json");
    const r = await renderTemplateMessage(input);
    return c.json({
      text: r.text,
      missing: r.missing,
      waMeLink: r.missing.length ? null : r.waMeLink,
      recipient: { chatId: r.recipient.chatId, label: r.recipient.label, msisdn: r.recipient.msisdn },
      template: { key: r.template.key, name: r.template.name, sendMode: r.template.sendMode, audience: r.template.audience },
    });
  })
  /** Simpan pesan: mode manual mengembalikan teks + link wa.me, mode auto masuk antrean WAHA. */
  .post("/", canSend, v("json", SendInput), async (c) => {
    const input = c.req.valid("json");
    const result = await db.transaction((tx) => enqueueTemplateMessage(input, { tx, c }));
    return c.json(result, 201);
  })
  .post("/:id/retry", canSend, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const message = await transition(c, id, "retry", async () => {
      const wa = await getSetting("whatsapp");
      const waha = wahaConfigured();
      const state = initialOutboxState({ mode: "auto", autoEnabled: wa.autoEnabled, wahaConfigured: waha.configured, wahaProblem: waha.reason });
      // Percobaan dihitung ulang dari nol; error lama tetap tercatat di audit log.
      return {
        status: state.status,
        holdReason: state.holdReason,
        attempts: 0,
        lastError: null,
        scheduledAt: new Date(),
        providerMessageId: null,
        ack: null,
        ackAt: null,
        sentAt: null,
      };
    });
    return c.json(message);
  })
  .post("/:id/cancel", canSend, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await transition(c, id, "cancel", () => ({ status: "cancelled", holdReason: null })));
  })
  /** Pesan sudah dikirim manusia (wa.me / salin), termasuk pesan WAHA yang akhirnya dikirim manual. */
  .post("/:id/mark-sent", canSend, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await transition(c, id, "markSent", () => ({ status: "manual_done", holdReason: null, sentAt: new Date() })));
  });
