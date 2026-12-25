/** Keluar akun dengan pengaman data lokal teknisi: konfirmasi bila ada draf/antrean, dan bersihkan hanya setelah itu. */
import { authClient } from "../lib/auth";
import { localDataSentence } from "./drafts";
import { hasLocalData, wipeLocalData } from "./local-store";
import { clearApiCache } from "./register";

export async function countLocalData(): Promise<{ drafts: number; outbox: number }> {
  try {
    return await hasLocalData();
  } catch {
    return { drafts: 0, outbox: 0 };
  }
}

/** Pesan konfirmasi bila ada data lokal; null bila tidak ada. */
export async function logoutWarning(): Promise<string | null> {
  const { drafts, outbox } = await countLocalData();
  const s = localDataSentence(drafts, outbox);
  return s ? `Masih ada ${s} di perangkat ini. Jika keluar, semuanya akan dihapus dari HP dan tidak bisa dipulihkan.` : null;
}

/** Keluar di server lalu bersihkan data lokal. Dipanggil SETELAH pengguna mengonfirmasi (bila perlu). */
export async function performLogout(): Promise<void> {
  const { error } = await authClient.signOut();
  if (error) throw new Error(error.message ?? "Gagal keluar. Periksa koneksi lalu coba lagi.");
  await Promise.all([wipeLocalData().catch(() => undefined), clearApiCache()]);
}
