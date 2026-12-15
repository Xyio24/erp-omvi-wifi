/**
 * Pembantu isolasi tes (hanya dipakai setup tes, bukan kode produksi). Database uji dipakai bersama oleh semua
 * berkas tes satu paket (dikosongkan + seed sekali di global setup), jadi pengaturan (tabel settings) yang diubah
 * satu berkas bocor ke berkas berikutnya. Setup tiap berkas mengambil snapshot sebelum tes dan memulihkannya sesudahnya.
 */
import { notInArray } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { settings } from "./schema";

export type SettingsSnapshot = Array<{ key: string; value: unknown; updatedBy: string | null }>;

export async function snapshotSettings(db: DbOrTx): Promise<SettingsSnapshot> {
  const rows = await db.select({ key: settings.key, value: settings.value, updatedBy: settings.updatedBy }).from(settings);
  return rows;
}

/** Kembalikan tabel settings persis seperti snapshot: baris baru dihapus, baris yang berubah dikembalikan. */
export async function restoreSettings(db: DbOrTx, snapshot: SettingsSnapshot): Promise<void> {
  const keys = snapshot.map((r) => r.key);
  if (keys.length) await db.delete(settings).where(notInArray(settings.key, keys));
  else await db.delete(settings);
  for (const row of snapshot) {
    await db
      .insert(settings)
      .values({ key: row.key, value: row.value, updatedBy: row.updatedBy })
      .onConflictDoUpdate({ target: settings.key, set: { value: row.value, updatedBy: row.updatedBy } });
  }
}
