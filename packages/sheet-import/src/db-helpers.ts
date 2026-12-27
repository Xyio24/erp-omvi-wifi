/** Bagian penulisan database yang dipakai bersama oleh semua perintah migrasi. */
import { DEFAULT_CYCLE_DAYS, type AttachmentOwnerType } from "@omvi/core";
import { and, eq, inArray, type DbOrTx } from "@omvi/db";
import { attachments, settings } from "@omvi/db/schema";

/** actorLabel di audit log untuk semua perubahan oleh skrip migrasi. */
export const MIGRATION_ACTOR = "migrasi-spreadsheet";

export interface EntityChanges {
  created: string[];
  updated: string[];
  skipped: string[];
}

export const emptyChanges = (): EntityChanges => ({ created: [], updated: [], skipped: [] });

/** Dilempar di akhir dry-run supaya transaksi di-rollback; membawa hasil simulasi. */
export class DryRunRollback<T> extends Error {
  constructor(readonly result: T) {
    super("dry-run");
  }
}

export interface PhotoLink {
  kind: string;
  url: string;
}

/**
 * Link foto Google Drive disimpan sebagai lampiran eksternal (tanpa duplikat). Jenis pemilik harus
 * terdaftar di ATTACHMENT_OWNERS supaya lampirannya bisa dilihat & dihapus lewat menu lampiran.
 */
export async function savePhotos(tx: DbOrTx, ownerType: AttachmentOwnerType, ownerId: string, photos: PhotoLink[]): Promise<number> {
  if (!photos.length) return 0;
  const existing = await tx
    .select({ url: attachments.externalUrl })
    .from(attachments)
    .where(and(eq(attachments.ownerType, ownerType), eq(attachments.ownerId, ownerId), inArray(attachments.externalUrl, photos.map((p) => p.url))));
  const have = new Set(existing.map((e) => e.url));
  const fresh = photos.filter((p) => !have.has(p.url));
  if (fresh.length) {
    await tx.insert(attachments).values(fresh.map((p) => ({ ownerType, ownerId, kind: p.kind, externalUrl: p.url })));
  }
  return fresh.length;
}

/** Siklus tagihan (hari) dari pengaturan "billing"; 30 bila belum diatur. */
export async function readBillingCycleDays(db: DbOrTx): Promise<number> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, "billing"));
  const days = (row?.value as { cycleDays?: unknown } | undefined)?.cycleDays;
  return typeof days === "number" && Number.isInteger(days) && days > 0 ? days : DEFAULT_CYCLE_DAYS;
}
