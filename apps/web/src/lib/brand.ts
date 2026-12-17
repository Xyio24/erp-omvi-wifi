/**
 * Merek perusahaan untuk logo di kerangka, login, PWA, portal, halaman publik, dan kuitansi.
 * Kontrak API (w7a-api): GET /api/public/brand -> 200 {"companyName": string, "logoUrl": string | null},
 * tanpa login, Cache-Control public 300 detik. Selama endpoint belum ada (404) atau gagal, hasilnya null dan
 * BrandLogo menampilkan logo prototipe. Tanpa TanStack Query supaya paket publik yang kecil juga bisa memakainya.
 */
import { useSyncExternalStore } from "react";

export interface Brand {
  companyName: string;
  /** "/api/public/company/logo?v=<n>" bila logo diunggah, selain itu null. */
  logoUrl: string | null;
}

/** Validasi bentuk respons. Hanya path same-origin di bawah /api/public/ yang diterima sebagai src gambar. Murni (diuji). */
export function parseBrand(data: unknown): Brand | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.companyName !== "string") return null;
  const logo = typeof d.logoUrl === "string" && d.logoUrl.startsWith("/api/public/") && !d.logoUrl.startsWith("//") ? d.logoUrl : null;
  return { companyName: d.companyName.trim(), logoUrl: logo };
}

type State = { status: "idle" | "loading" | "done"; brand: Brand | null };
let state: State = { status: "idle", brand: null };
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  for (const l of listeners) l();
}

async function load() {
  set({ status: "loading", brand: state.brand });
  try {
    const res = await fetch("/api/public/brand", { credentials: "same-origin", headers: { accept: "application/json" } });
    // Badan respons selalu dibaca, juga untuk 401/404: badan yang tidak dibaca membuat permintaan tetap terbuka
    // (Chrome menahannya sampai dibuang), sehingga halaman tidak pernah "diam jaringan".
    const data: unknown = await res.json().catch(() => null);
    set({ status: "done", brand: res.ok ? parseBrand(data) : null });
  } catch {
    set({ status: "done", brand: null }); // luring atau server mati: logo prototipe
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (state.status === "idle" && typeof window !== "undefined") void load();
  return () => listeners.delete(listener);
}

/** Merek perusahaan; null selama memuat, bila belum ada logo/nama, atau bila endpoint belum tersedia. */
export function useBrand(): Brand | null {
  return useSyncExternalStore(
    subscribe,
    () => state.brand,
    () => null,
  );
}

/** Muat ulang setelah logo diunggah/dihapus di Pengaturan. */
export function invalidateBrand() {
  if (typeof window === "undefined") return;
  void load();
}
