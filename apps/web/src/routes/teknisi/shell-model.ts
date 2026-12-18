/**
 * Logika murni kerangka PWA teknisi (diuji): mode fokus, judul tab, tab aktif, dan isi bilah status.
 * Bilah status adalah satu slot tetap di bawah header: selalu ada (tinggi dicadangkan, tidak mendorong isi
 * saat statusnya berubah) dan menampilkan SATU pesan terpenting.
 */
import { pendingLabel, type OutboxSummary } from "../../pwa/outbox";

/** Nama aplikasi di judul tab (sama dengan nama manifest). */
export const TEK_APP = "OMVI Teknisi";

const WO_DETAIL = /^\/teknisi\/wo\/[^/]+\/?$/;
const WO_FORM = /^\/teknisi\/wo\/[^/]+\/isi\/?$/;

/** Form hasil kerja = mode fokus: bilah tab disembunyikan supaya hanya ada satu bilah aksi di bawah. */
export function isFocusPath(path: string): boolean {
  return WO_FORM.test(path);
}

/** Judul tab cadangan per jalur; halaman boleh memasang judul yang lebih spesifik. */
export function tekRouteTitle(path: string): string {
  if (WO_FORM.test(path)) return "Isi hasil kerja";
  if (WO_DETAIL.test(path)) return "Detail work order";
  if (path === "/teknisi/antrean" || path.startsWith("/teknisi/antrean/")) return "Antrean";
  if (path === "/teknisi/akun" || path.startsWith("/teknisi/akun/")) return "Akun";
  return "Tugas Saya";
}

export type TekTab = "tugas" | "antrean" | "akun";

/**
 * Tab yang menyala. Detail WO milik tab Tugas ("section"), halaman tab itu sendiri "page"
 * (dipakai untuk aria-current).
 */
export function activeTab(path: string): { tab: TekTab; current: "page" | "true" } | null {
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/teknisi") return { tab: "tugas", current: "page" };
  if (p.startsWith("/teknisi/wo/")) return { tab: "tugas", current: "true" };
  if (p === "/teknisi/antrean") return { tab: "antrean", current: "page" };
  if (p === "/teknisi/akun") return { tab: "akun", current: "page" };
  return null;
}

export type StripKind = "update" | "offline" | "problem" | "queue" | "checking" | "ok";

export interface StripState {
  kind: StripKind;
  text: string;
}

/**
 * Satu pesan untuk bilah status, urut prioritas:
 * versi baru (butuh ketukan) > tanpa sinyal > kiriman bentrok/ditolak > kiriman menunggu > memeriksa > tidak ada tunggakan.
 */
export function statusStrip(input: { online: boolean; updateReady: boolean; loaded: boolean; summary: OutboxSummary }): StripState {
  const { online, updateReady, loaded, summary } = input;
  if (updateReady) return { kind: "update", text: "Versi baru tersedia." };
  if (!online) {
    const waiting = summary.total > 0 ? ` ${summary.total} kiriman menunggu.` : "";
    return { kind: "offline", text: `Tidak ada sinyal. Isian tetap tersimpan di HP.${waiting}` };
  }
  if (summary.conflict + summary.failed > 0) return { kind: "problem", text: pendingLabel(summary) ?? "Ada kiriman bermasalah" };
  if (summary.total > 0) return { kind: "queue", text: pendingLabel(summary) ?? `${summary.total} kiriman menunggu` };
  if (!loaded) return { kind: "checking", text: "Memeriksa antrean di HP…" };
  // Draf yang belum dikirim bukan kiriman; jadi kalimatnya tidak mengklaim "semua data" terkirim
  return { kind: "ok", text: "Tidak ada kiriman tertunda." };
}
