/**
 * Keterikatan data lokal teknisi (draf, foto, antrean, cache API) ke satu pengguna.
 *
 * Data di IndexedDB/Cache API tidak membawa userId. Bila sesi habis atau teknisi lain masuk tanpa memakai tombol
 * Keluar, data akun sebelumnya tidak boleh terbaca atau terkirim atas nama akun baru. Identitas pemilik disimpan
 * di meta ("me"); setiap kali identitas sesi berbeda dari pemilik tersimpan, SEMUA data lokal dibersihkan dulu.
 */
import type { Me } from "../lib/types";

export interface OwnerDeps {
  getStored(): Promise<unknown>;
  putStored(me: Me): Promise<void>;
  /** Hapus semua data lokal (IndexedDB). */
  wipeLocal(): Promise<void>;
  /** Hapus cache API service worker. */
  clearApi(): Promise<void>;
}

export const isMe = (v: unknown): v is Me => typeof v === "object" && v !== null && typeof (v as Me).id === "string" && Array.isArray((v as Me).roles);

/** Apakah identitas tersimpan milik orang lain dibanding `me`? (tanpa identitas tersimpan = bukan beda pemilik) */
export function isDifferentOwner(stored: unknown, me: Pick<Me, "id">): boolean {
  return isMe(stored) && stored.id !== me.id;
}

/**
 * Pastikan data lokal milik `me`. Bila pemilik berbeda: bersihkan semuanya (draf, foto, antrean, cache API) SEBELUM
 * identitas baru disimpan, sehingga kegagalan di tengah jalan tidak menandai data lama sebagai milik pengguna baru.
 * @returns true bila data pemilik sebelumnya dibersihkan.
 */
export async function bindLocalDataToUser(me: Me, deps: OwnerDeps): Promise<boolean> {
  const stored = await deps.getStored().catch(() => undefined);
  const switched = isDifferentOwner(stored, me);
  if (switched) {
    await deps.clearApi().catch(() => undefined);
    await deps.wipeLocal();
  }
  await deps.putStored(me);
  return switched;
}
