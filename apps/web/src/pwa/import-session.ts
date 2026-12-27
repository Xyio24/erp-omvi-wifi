/**
 * Akhiri sesi Impor Data di server sebelum keluar akun. Berkas dan hasilnya (bisa memuat data pelanggan) hanya hidup di
 * memori server dan server tidak punya hook keluar, jadi tanpa ini semuanya tertinggal sampai batas idle 30 menit.
 *
 * Hanya owner dan super admin yang boleh memanggilnya: peran lain pasti dijawab 403 dan memenuhi konsol. Gagal tidak boleh
 * menahan keluar akun, karena batas idle di server tetap membuangnya. Modul ini sengaja kecil dan terpisah dari logout.ts
 * (yang menarik penyimpanan lokal teknisi) supaya bisa diuji tanpa peramban.
 */
import { SHEET_IMPORT_API_BASE } from "@omvi/core";
import { api } from "../lib/api";

export async function endImportSession(roles: readonly string[]): Promise<void> {
  if (!roles.some((r) => r === "owner" || r === "super_admin")) return;
  try {
    // `api()` menambahkan awalan "/api" sendiri
    await api(`${SHEET_IMPORT_API_BASE.replace(/^\/api/, "")}/session`, { method: "DELETE" });
  } catch {
    // Dibiarkan: server membuangnya sendiri saat idle
  }
}
