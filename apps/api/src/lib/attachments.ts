/**
 * Penyimpanan lampiran bersama untuk seluruh API + pembersihan lampiran saat pemiliknya dihapus
 * (lampiran memakai relasi polimorfik ownerType/ownerId tanpa foreign key, jadi tidak ikut
 * terhapus otomatis oleh database).
 */
import { and, attachments, eq, type DbOrTx } from "@omvi/db";
import type { Context } from "hono";
import { env } from "../env";
import type { AuthedEnv } from "../types";
import { audit } from "./audit";
import { createLocalStorage } from "./storage";
import { formatErrorForLog } from "@omvi/core";

export const storage = createLocalStorage(env.STORAGE_DIR);

/** Hapus file dari penyimpanan tanpa menggagalkan request (baris database sudah terhapus). */
export async function deleteStoredFiles(keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    await storage.delete(key).catch((e: unknown) => console.error(formatErrorForLog(`Gagal menghapus file lampiran ${key}`, e)));
  }
}

/**
 * Hapus semua lampiran milik satu baris, di dalam transaksi yang menghapus pemiliknya
 * (tercatat di audit log per lampiran). Mengembalikan kunci file yang harus dihapus dengan
 * deleteStoredFiles SETELAH transaksi commit, supaya rollback tidak meninggalkan baris tanpa file.
 */
export async function removeOwnerAttachments(
  c: Context<AuthedEnv>,
  tx: DbOrTx,
  ownerType: string,
  ownerId: string,
): Promise<string[]> {
  const removed = await tx
    .delete(attachments)
    .where(and(eq(attachments.ownerType, ownerType), eq(attachments.ownerId, ownerId)))
    .returning();
  for (const row of removed) {
    await audit(c, tx, { action: "attachment.delete", entityType: "attachment", entityId: row.id, before: row });
  }
  return removed.flatMap((r) => (r.storageKey ? [r.storageKey] : []));
}
