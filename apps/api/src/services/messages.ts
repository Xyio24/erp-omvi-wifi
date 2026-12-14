/**
 * Layanan pesan WhatsApp yang dipakai ulang modul lain (kasir, isolir, reminder, work order, NOC).
 *
 * `enqueueTemplateMessage` merender template dari menu "Template Pesan" dengan variabel, lalu
 * menyimpannya ke message_outbox:
 * - mode "auto": diantrekan untuk dikirim worker (apps/worker) via WAHA. Bila kirim otomatis
 *   dimatikan atau WAHA belum dikonfigurasi, pesan langsung berstatus "held" dengan alasan yang
 *   tampil di log; worker melepasnya sendiri begitu syaratnya terpenuhi.
 * - mode "manual": status "manual_pending"; hasil berisi teks + link wa.me untuk dikirim manusia,
 *   lalu ditandai terkirim lewat POST /api/messages/:id/mark-sent.
 *
 * Panggil di dalam transaksi pemanggil supaya pesan ikut batal bila transaksinya gagal, dan berikan
 * konteks Hono `c` supaya pembuatan pesan tercatat di audit log pada transaksi yang sama:
 *
 *   await db.transaction(async (tx) => {
 *     const [payment] = await tx.insert(payments).values(...).returning();
 *     await audit(c, tx, { action: "payment.create", ... });
 *     await enqueueTemplateMessage(
 *       {
 *         templateKey: "KONFIRMASI_BAYAR",
 *         to: { type: "customer", customerId: payment.customerId },
 *         variables: { nominal: formatRupiah(payment.amount), tanggal_bayar: "...", kasir: user.name },
 *         ref: { type: "payment", id: payment.id },
 *         // Kunci idempoten: dipanggil dua kali (mis. job diulang) tetap hanya satu pesan.
 *         dedupeKey: `payment:${payment.id}:konfirmasi`,
 *       },
 *       { tx, c },
 *     );
 *   });
 *
 * Variabel {{nama_perusahaan}} & {{info_rekening}} diisi dari Pengaturan; untuk tujuan pelanggan
 * {{nama}}, {{id_pelanggan}}, {{alamat}} & {{no_wa}} diisi dari data pelanggan. Nilai di `variables`
 * selalu menang. Variabel yang masih kosong membuat pesan ditolak (HTTP 400) supaya pelanggan
 * tidak pernah menerima teks berisi {{...}}.
 */
import { initialOutboxState, normalizeMsisdn, renderTemplate, wahaChatId, waMeLink, type TemplateValues } from "@omvi/core";
import { eq, type DbOrTx } from "@omvi/db";
import { customers, messageOutbox, messageTemplates, waTargets } from "@omvi/db/schema";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { audit } from "../lib/audit";
import { wahaConfigured } from "../lib/whatsapp";
import { getSetting } from "../routes/settings";
import type { AuthedEnv } from "../types";

/** Variabel yang diisi dari Pengaturan › Perusahaan. */
const COMPANY_VARIABLES = new Set(["nama_perusahaan", "info_rekening"]);

/** Panjang maksimum teks pesan setelah dirender. */
export const MAX_MESSAGE_LENGTH = 10_000;

/** Tujuan pesan. */
export type MessageRecipient =
  /** Pelanggan: nomor WhatsApp diambil dari data pelanggan. */
  | { type: "customer"; customerId: string }
  /** Nomor bebas (08..., 62..., +62...). */
  | { type: "phone"; phone: string; name?: string | null }
  /** Grup dari menu "Pesan WhatsApp › Grup tujuan" (wa_targets), mis. "technician_group". */
  | { type: "group"; targetKey: string };

export interface EnqueueTemplateMessageInput {
  /** Kunci template, mis. "KONFIRMASI_BAYAR". */
  templateKey: string;
  to: MessageRecipient;
  variables?: TemplateValues;
  /** Rujukan ke data asal (pembayaran, work order, alarm) untuk ditampilkan di log. */
  ref?: { type: string; id: string } | null;
  /** Default: "manual" bila template hanya manual, selain itu "auto". */
  mode?: "auto" | "manual";
  /** Kunci idempoten: pesan dengan kunci yang sama hanya dibuat sekali. */
  dedupeKey?: string | null;
  /** Paling cepat dikirim (default sekarang). */
  scheduledAt?: Date;
}

export interface ResolvedRecipient {
  chatId: string;
  label: string;
  /** Nomor 62... untuk link wa.me; null untuk grup. */
  msisdn: string | null;
  /** Variabel yang diisi otomatis dari data tujuan. */
  values: Record<string, string>;
}

export type OutboxRow = typeof messageOutbox.$inferSelect;

/** Bentuk pesan untuk API: ditambah link wa.me untuk chat pribadi (tombol "Buka WhatsApp"). */
export function toPublicMessage(row: OutboxRow) {
  const m = /^(\d{8,15})@c\.us$/.exec(row.toChatId);
  return { ...row, waMeLink: m ? waMeLink(m[1]!, row.body) : null };
}
export type PublicMessage = ReturnType<typeof toPublicMessage>;

export async function resolveRecipient(to: MessageRecipient, tx: DbOrTx = db): Promise<ResolvedRecipient> {
  switch (to.type) {
    case "customer": {
      const [c] = await tx
        .select({ code: customers.code, name: customers.name, phone: customers.phone, address: customers.address })
        .from(customers)
        .where(eq(customers.id, to.customerId));
      if (!c) throw new HTTPException(404, { message: "Pelanggan tidak ditemukan" });
      const msisdn = normalizeMsisdn(c.phone);
      if (!msisdn) throw new HTTPException(400, { message: `Pelanggan ${c.name} belum punya nomor WhatsApp yang valid` });
      return {
        chatId: wahaChatId(msisdn),
        label: `${c.name} (${c.code})`,
        msisdn,
        values: { nama: c.name, id_pelanggan: c.code, alamat: c.address ?? "", no_wa: msisdn },
      };
    }
    case "phone": {
      const msisdn = normalizeMsisdn(to.phone);
      if (!msisdn) throw new HTTPException(400, { message: "Nomor WhatsApp tidak valid (gunakan 08… atau 62…)" });
      const name = to.name?.trim();
      return { chatId: wahaChatId(msisdn), label: name || msisdn, msisdn, values: { no_wa: msisdn, ...(name ? { nama: name } : {}) } };
    }
    case "group": {
      const [t] = await tx.select().from(waTargets).where(eq(waTargets.key, to.targetKey));
      if (!t) throw new HTTPException(404, { message: "Grup tujuan tidak ditemukan" });
      if (!t.active) throw new HTTPException(400, { message: `Grup tujuan "${t.name}" sedang nonaktif` });
      if (!t.chatId) throw new HTTPException(400, { message: `Chat ID grup "${t.name}" belum diatur (menu Pesan WhatsApp › Grup tujuan)` });
      const msisdn = /^(\d{8,15})@c\.us$/.exec(t.chatId)?.[1] ?? null;
      return { chatId: t.chatId, label: t.name, msisdn, values: {} };
    }
  }
}

export interface RenderedMessage {
  template: typeof messageTemplates.$inferSelect;
  recipient: ResolvedRecipient;
  text: string;
  /** Variabel yang belum diisi (pratinjau menampilkannya sebagai {{...}}). */
  missing: string[];
  waMeLink: string | null;
}

/** Render template untuk tujuan tertentu tanpa menyimpan apa pun (dipakai pratinjau & enqueue). */
export async function renderTemplateMessage(
  input: Pick<EnqueueTemplateMessageInput, "templateKey" | "to" | "variables">,
  tx: DbOrTx = db,
): Promise<RenderedMessage> {
  const [template] = await tx.select().from(messageTemplates).where(eq(messageTemplates.key, input.templateKey));
  if (!template) throw new HTTPException(404, { message: "Template tidak ditemukan" });
  if (!template.active) throw new HTTPException(400, { message: `Template "${template.name}" sedang nonaktif` });

  const recipient = await resolveRecipient(input.to, tx);
  const company = await getSetting("company");
  const values: TemplateValues = {
    nama_perusahaan: company.name,
    info_rekening: company.bankInfo,
    ...recipient.values,
    ...input.variables,
  };
  const { text, missing } = renderTemplate(template.body, values, { onMissing: "keep" });
  return { template, recipient, text, missing, waMeLink: recipient.msisdn ? waMeLink(recipient.msisdn, text) : null };
}

export interface EnqueueResult {
  message: PublicMessage;
  /** false = pesan dengan dedupeKey yang sama sudah ada; pesan lama dikembalikan. */
  created: boolean;
  text: string;
  /** Link wa.me (kirim manual ke nomor pribadi); null untuk grup. */
  waMeLink: string | null;
}

export async function enqueueTemplateMessage(
  input: EnqueueTemplateMessageInput,
  opts: { tx?: DbOrTx; c?: Context<AuthedEnv> } = {},
): Promise<EnqueueResult> {
  const tx = opts.tx ?? db;
  if (input.dedupeKey) {
    const existing = await findByDedupeKey(tx, input.dedupeKey);
    if (existing) return existingResult(existing);
  }

  const rendered = await renderTemplateMessage(input, tx);
  const { template, recipient, text } = rendered;
  const mode = input.mode ?? (template.sendMode === "manual" ? "manual" : "auto");
  if (mode === "auto" && template.sendMode === "manual") {
    throw new HTTPException(400, { message: `Template "${template.name}" hanya untuk kirim manual` });
  }
  if (mode === "manual" && template.sendMode === "auto") {
    throw new HTTPException(400, { message: `Template "${template.name}" hanya untuk kirim otomatis (WAHA)` });
  }
  if (rendered.missing.length) {
    const list = rendered.missing.map((m) => `{{${m}}}`).join(", ");
    const hint = rendered.missing.some((m) => COMPANY_VARIABLES.has(m)) ? " (data perusahaan diisi di Pengaturan › Perusahaan)" : "";
    throw new HTTPException(400, { message: `Variabel belum diisi: ${list}${hint}` });
  }
  if (!text.trim()) throw new HTTPException(400, { message: "Isi pesan kosong" });
  if (text.length > MAX_MESSAGE_LENGTH) throw new HTTPException(400, { message: `Pesan terlalu panjang (maks ${MAX_MESSAGE_LENGTH} karakter)` });

  const wa = await getSetting("whatsapp");
  const waha = wahaConfigured();
  const state = initialOutboxState({ mode, autoEnabled: wa.autoEnabled, wahaConfigured: waha.configured, wahaProblem: waha.reason });
  const user = opts.c?.get("user");

  const [row] = await tx
    .insert(messageOutbox)
    .values({
      templateKey: template.key,
      channel: state.channel,
      toChatId: recipient.chatId,
      toLabel: recipient.label,
      body: text,
      status: state.status,
      holdReason: state.holdReason,
      refType: input.ref?.type ?? null,
      refId: input.ref?.id ?? null,
      dedupeKey: input.dedupeKey ?? null,
      ...(input.scheduledAt ? { scheduledAt: input.scheduledAt } : {}),
      createdBy: user?.id ?? null,
    })
    .onConflictDoNothing({ target: messageOutbox.dedupeKey })
    .returning();

  if (!row) {
    // Pemanggil lain menyimpan pesan dengan dedupeKey yang sama di antara pengecekan dan insert.
    const existing = input.dedupeKey ? await findByDedupeKey(tx, input.dedupeKey) : undefined;
    if (!existing) throw new HTTPException(409, { message: "Pesan gagal disimpan, coba lagi" });
    return existingResult(existing);
  }

  if (opts.c) {
    await audit(opts.c, tx, {
      action: "message.create",
      entityType: "message",
      entityId: row.id,
      after: { templateKey: row.templateKey, channel: row.channel, status: row.status, toLabel: row.toLabel, refType: row.refType, refId: row.refId },
    });
  }
  return { message: toPublicMessage(row), created: true, text, waMeLink: rendered.waMeLink };
}

async function findByDedupeKey(tx: DbOrTx, dedupeKey: string): Promise<OutboxRow | undefined> {
  const [row] = await tx.select().from(messageOutbox).where(eq(messageOutbox.dedupeKey, dedupeKey));
  return row;
}

function existingResult(row: OutboxRow): EnqueueResult {
  const message = toPublicMessage(row);
  return { message, created: false, text: row.body, waMeLink: message.waMeLink };
}
