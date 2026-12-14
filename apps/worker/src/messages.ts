/**
 * Memasukkan pesan template ke message_outbox dari job harian (tanpa konteks HTTP). Logikanya sama
 * dengan enqueueTemplateMessage di apps/api/src/services/messages.ts (worker tidak mengimpor kode API):
 * template dari menu "Template Pesan", variabel perusahaan + pelanggan, status awal dari
 * initialOutboxState (kirim otomatis mati / WAHA belum siap = "held", tampil di menu Pesan WhatsApp
 * dan Penagihan untuk dikirim manual), dan kunci idempoten (dedupeKey) supaya tidak pernah dobel.
 */
import { initialOutboxState, normalizeMsisdn, renderTemplate, wahaChatId, type TemplateValues } from "@omvi/core";
import { eq, type DbOrTx } from "@omvi/db";
import { customers, messageOutbox, messageTemplates } from "@omvi/db/schema";
import type { BillingRuntimeSettings } from "./billing-settings";

export type EnqueueMessageResult =
  | { status: "created"; id: string }
  | { status: "exists"; id: string }
  | { status: "skipped"; reason: "no_phone" | "template_missing" | "incomplete" };

export interface EnqueueCustomerMessageInput {
  templateKey: string;
  customerId: string;
  variables: TemplateValues;
  ref: { type: string; id: string };
  dedupeKey: string;
}

export interface MessageContext {
  settings: Pick<BillingRuntimeSettings, "company" | "whatsapp">;
  /** WAHA dikonfigurasi di environment worker? (alasan bila tidak) */
  waha: { configured: boolean; reason?: string };
}

export async function enqueueCustomerMessage(tx: DbOrTx, input: EnqueueCustomerMessageInput, ctx: MessageContext): Promise<EnqueueMessageResult> {
  const [existing] = await tx.select({ id: messageOutbox.id }).from(messageOutbox).where(eq(messageOutbox.dedupeKey, input.dedupeKey));
  if (existing) return { status: "exists", id: existing.id };

  const [template] = await tx.select().from(messageTemplates).where(eq(messageTemplates.key, input.templateKey));
  if (!template || !template.active) return { status: "skipped", reason: "template_missing" };
  const [customer] = await tx
    .select({ code: customers.code, name: customers.name, phone: customers.phone, address: customers.address })
    .from(customers)
    .where(eq(customers.id, input.customerId));
  const msisdn = customer ? normalizeMsisdn(customer.phone) : null;
  if (!customer || !msisdn) return { status: "skipped", reason: "no_phone" };

  const values: TemplateValues = {
    nama_perusahaan: ctx.settings.company.name,
    info_rekening: ctx.settings.company.bankInfo,
    nama: customer.name,
    id_pelanggan: customer.code,
    alamat: customer.address ?? "",
    no_wa: msisdn,
    ...input.variables,
  };
  const { text, missing } = renderTemplate(template.body, values, { onMissing: "keep" });
  if (missing.length || !text.trim()) return { status: "skipped", reason: "incomplete" };

  // Template "manual saja" tetap manual; selain itu otomatis (menunggu sebagai "held" bila kirim otomatis mati).
  const mode = template.sendMode === "manual" ? "manual" : "auto";
  const state = initialOutboxState({
    mode,
    autoEnabled: ctx.settings.whatsapp.autoEnabled,
    wahaConfigured: ctx.waha.configured,
    wahaProblem: ctx.waha.reason,
  });
  const [row] = await tx
    .insert(messageOutbox)
    .values({
      templateKey: template.key,
      channel: state.channel,
      toChatId: wahaChatId(msisdn),
      toLabel: `${customer.name} (${customer.code})`,
      body: text,
      status: state.status,
      holdReason: state.holdReason,
      refType: input.ref.type,
      refId: input.ref.id,
      dedupeKey: input.dedupeKey,
    })
    .onConflictDoNothing({ target: messageOutbox.dedupeKey })
    .returning({ id: messageOutbox.id });
  if (row) return { status: "created", id: row.id };
  // Job lain menyimpan kunci yang sama di antara pengecekan dan insert
  const [again] = await tx.select({ id: messageOutbox.id }).from(messageOutbox).where(eq(messageOutbox.dedupeKey, input.dedupeKey));
  return again ? { status: "exists", id: again.id } : { status: "skipped", reason: "incomplete" };
}
