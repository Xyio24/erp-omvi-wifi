/**
 * Pesan template ke grup WhatsApp NOC (wa_targets "noc_group") dari mesin alarm. Logikanya sama dengan
 * enqueueTemplateMessage di apps/api/src/services/messages.ts (worker tidak mengimpor kode API): template dari
 * menu "Template Pesan", status awal dari initialOutboxState (kirim otomatis mati / WAHA belum siap = "held"),
 * dan kunci idempoten dedupeKey supaya pesan yang sama tidak pernah dobel. Tidak pernah mengirim langsung.
 */
import { initialOutboxState, renderTemplate, type TemplateValues } from "@omvi/core";
import { eq, type DbOrTx } from "@omvi/db";
import { messageOutbox, messageTemplates, waTargets } from "@omvi/db/schema";

export const NOC_GROUP_TARGET = "noc_group";

export type GroupMessageResult =
  | { status: "created"; id: string }
  | { status: "exists"; id: string }
  | { status: "skipped"; reason: "target_missing" | "target_inactive" | "no_chat_id" | "template_missing" | "incomplete" };

export interface GroupMessageInput {
  templateKey: string;
  targetKey?: string;
  variables: TemplateValues;
  ref: { type: string; id: string };
  dedupeKey: string;
}

export interface GroupMessageContext {
  company: { name: string; bankInfo: string };
  whatsapp: { autoEnabled: boolean };
  /** WAHA dikonfigurasi di environment worker? (alasan bila tidak) */
  waha: { configured: boolean; reason?: string };
}

export async function enqueueGroupMessage(tx: DbOrTx, input: GroupMessageInput, ctx: GroupMessageContext): Promise<GroupMessageResult> {
  const [existing] = await tx.select({ id: messageOutbox.id }).from(messageOutbox).where(eq(messageOutbox.dedupeKey, input.dedupeKey));
  if (existing) return { status: "exists", id: existing.id };

  const [template] = await tx.select().from(messageTemplates).where(eq(messageTemplates.key, input.templateKey));
  if (!template || !template.active) return { status: "skipped", reason: "template_missing" };
  const [target] = await tx
    .select({ name: waTargets.name, chatId: waTargets.chatId, active: waTargets.active })
    .from(waTargets)
    .where(eq(waTargets.key, input.targetKey ?? NOC_GROUP_TARGET));
  if (!target) return { status: "skipped", reason: "target_missing" };
  if (!target.active) return { status: "skipped", reason: "target_inactive" };
  if (!target.chatId) return { status: "skipped", reason: "no_chat_id" };

  const values: TemplateValues = { nama_perusahaan: ctx.company.name, info_rekening: ctx.company.bankInfo, ...input.variables };
  const { text, missing } = renderTemplate(template.body, values, { onMissing: "keep" });
  if (missing.length || !text.trim()) return { status: "skipped", reason: "incomplete" };

  const mode = template.sendMode === "manual" ? "manual" : "auto";
  const state = initialOutboxState({
    mode,
    autoEnabled: ctx.whatsapp.autoEnabled,
    wahaConfigured: ctx.waha.configured,
    wahaProblem: ctx.waha.reason,
  });
  const [row] = await tx
    .insert(messageOutbox)
    .values({
      templateKey: template.key,
      channel: state.channel,
      toChatId: target.chatId,
      toLabel: target.name,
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
  const [again] = await tx.select({ id: messageOutbox.id }).from(messageOutbox).where(eq(messageOutbox.dedupeKey, input.dedupeKey));
  return again ? { status: "exists", id: again.id } : { status: "skipped", reason: "incomplete" };
}
