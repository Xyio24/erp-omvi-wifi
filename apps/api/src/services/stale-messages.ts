/**
 * Pembatalan pesan WhatsApp "Ditahan" yang sudah basi saat kirim otomatis dinyalakan
 * (keputusan owner #78/#85/#148). Selama paralel run, pesan otomatis menumpuk sebagai "held"
 * karena kirim otomatis mati; begitu dinyalakan, worker akan melepas semuanya. Pesan yang isinya
 * sudah tidak berlaku (reminder untuk tagihan yang sudah dibayar, pemberitahuan isolir untuk
 * layanan yang sudah aktif, atau pesan yang menunggu lebih dari 24 jam) tidak boleh terkirim,
 * jadi dibatalkan di transaksi yang sama dengan penyimpanan pengaturan.
 */
import { isObsoleteBillingMessage, isStaleOutbox, STALE_AUTO_ON_CANCEL_REASON } from "@omvi/core";
import { and, eq, inArray, type DbOrTx } from "@omvi/db";
import { messageOutbox, subscriptions } from "@omvi/db/schema";
import type { Context } from "hono";
import { audit } from "../lib/audit";
import type { AuthedEnv } from "../types";

/** Tanggal jatuh tempo dari kunci dedupe reminder (reminder:<layanan>:<yyyy-mm-dd>:h<n>), null bila bukan reminder. */
export function reminderDueDateFromKey(dedupeKey: string | null): string | null {
  return /^reminder:[0-9a-f-]{36}:(\d{4}-\d{2}-\d{2}):h\d+$/.exec(dedupeKey ?? "")?.[1] ?? null;
}

export interface StaleCancelResult {
  total: number;
  tooOld: number;
  paidReminder: number;
  notIsolated: number;
}

/**
 * Batalkan pesan WAHA berstatus "held" yang basi. Dipanggil di dalam transaksi dan mencatat satu
 * baris audit berisi jumlahnya. `now` bisa diinjeksi untuk pengujian.
 */
export async function cancelStaleHeldMessages(c: Context<AuthedEnv>, tx: DbOrTx, now: Date = new Date()): Promise<StaleCancelResult> {
  // Kunci baris supaya worker tidak melepas/mengirimnya selagi diputuskan
  const held = await tx
    .select({
      id: messageOutbox.id,
      templateKey: messageOutbox.templateKey,
      scheduledAt: messageOutbox.scheduledAt,
      refType: messageOutbox.refType,
      refId: messageOutbox.refId,
      dedupeKey: messageOutbox.dedupeKey,
    })
    .from(messageOutbox)
    .where(and(eq(messageOutbox.channel, "waha"), eq(messageOutbox.status, "held")))
    .for("update");

  const subIds = [...new Set(held.filter((m) => m.refType === "subscription" && m.refId).map((m) => m.refId!))];
  const subs = subIds.length
    ? await tx
        .select({ id: subscriptions.id, status: subscriptions.status, nextDueDate: subscriptions.nextDueDate })
        .from(subscriptions)
        .where(inArray(subscriptions.id, subIds))
    : [];
  const subById = new Map(subs.map((s) => [s.id, s]));

  const result: StaleCancelResult = { total: 0, tooOld: 0, paidReminder: 0, notIsolated: 0 };
  const cancelIds: string[] = [];
  for (const m of held) {
    const sub = m.refType === "subscription" && m.refId ? subById.get(m.refId) : undefined;
    const obsolete = sub ? isObsoleteBillingMessage({ templateKey: m.templateKey, reminderDueDate: reminderDueDateFromKey(m.dedupeKey) }, sub) : false;
    const tooOld = isStaleOutbox(m.scheduledAt, now);
    if (!tooOld && !obsolete) continue;
    cancelIds.push(m.id);
    if (tooOld) result.tooOld += 1;
    else if (m.templateKey === "ISOLIR") result.notIsolated += 1;
    else result.paidReminder += 1;
  }
  result.total = cancelIds.length;
  if (cancelIds.length) {
    await tx
      .update(messageOutbox)
      .set({ status: "cancelled", holdReason: `Dibatalkan otomatis: ${STALE_AUTO_ON_CANCEL_REASON}` })
      .where(and(inArray(messageOutbox.id, cancelIds), eq(messageOutbox.status, "held")));
  }
  await audit(c, tx, {
    action: "message.cancel_stale",
    entityType: "settings",
    entityId: "whatsapp",
    after: { reason: STALE_AUTO_ON_CANCEL_REASON, ...result, ids: cancelIds.slice(0, 200) },
  });
  return result;
}
