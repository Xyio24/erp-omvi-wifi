/**
 * Pengaturan per perangkat "Efek kaca" (Penuh / Ringan / Mati) dan pemilihan renderer kaca (2.8).
 * Disimpan di localStorage "omvi.glass". Tanpa pilihan tersimpan: Ringan di perangkat lemah
 * (deviceMemory <= 4 atau hardwareConcurrency <= 4) dan di aplikasi teknisi, Penuh di tempat lain.
 * Modul ringan tanpa mesin kaca: mesin (vendor/liquidglass) dimuat malas oleh GlassSurface hanya saat dipakai.
 */
import { useSyncExternalStore } from "react";

export type GlassPref = "penuh" | "ringan" | "mati";
/** engine = refraksi (Chromium), css = blur, solid = putih buram. */
export type GlassRenderer = "engine" | "css" | "solid";

export const GLASS_PREF_KEY = "omvi.glass";
export const GLASS_PREFS: readonly GlassPref[] = ["penuh", "ringan", "mati"];
export const GLASS_PREF_LABELS: Record<GlassPref, string> = { penuh: "Penuh", ringan: "Ringan", mati: "Mati" };
export const GLASS_PREF_HINTS: Record<GlassPref, string> = {
  penuh: "Kaca membiaskan isi di belakangnya (Chrome dan Edge); peramban lain memakai blur.",
  ringan: "Hanya blur. Lebih hemat baterai.",
  mati: "Permukaan putih padat, tanpa efek.",
};

export function parseGlassPref(v: unknown): GlassPref | null {
  return v === "penuh" || v === "ringan" || v === "mati" ? v : null;
}

export interface DeviceHints {
  deviceMemory?: number;
  hardwareConcurrency?: number;
  path?: string;
}

/** Pilihan bawaan bila pengguna belum memilih. Murni (diuji). */
export function defaultGlassPref(h: DeviceHints): GlassPref {
  if (h.path && (h.path === "/teknisi" || h.path.startsWith("/teknisi/"))) return "ringan";
  if (h.deviceMemory !== undefined && h.deviceMemory <= 4) return "ringan";
  if (h.hardwareConcurrency !== undefined && h.hardwareConcurrency <= 4) return "ringan";
  return "penuh";
}

const RANK: Record<GlassRenderer, number> = { solid: 0, css: 1, engine: 2 };

export interface RendererEnv {
  pref: GlassPref;
  /** Refraksi di belakang elemen hanya jalan di Chromium (backdrop-filter: url()). */
  engineSupported: boolean;
  backdropSupported: boolean;
  reducedTransparency: boolean;
  /** Batas atas renderer di bagian aplikasi ini (halaman publik: css). */
  ceiling: GlassRenderer;
}

/** Renderer yang dipakai. Murni (diuji). */
export function resolveGlassRenderer(env: RendererEnv): GlassRenderer {
  if (env.reducedTransparency || !env.backdropSupported || env.pref === "mati") return "solid";
  const wanted: GlassRenderer = env.pref === "penuh" && env.engineSupported ? "engine" : "css";
  return RANK[wanted] <= RANK[env.ceiling] ? wanted : env.ceiling;
}

/** Deteksi Chromium tanpa memuat mesin (logika yang sama dengan detectEngine di vendor). */
export function isChromiumEngine(nav: { userAgent: string; userAgentData?: { brands?: { brand: string }[] } } | undefined): boolean {
  if (!nav) return false;
  if (nav.userAgentData?.brands?.some((b) => /Chromium/.test(b.brand))) return true;
  const ua = nav.userAgent;
  if (/Firefox\//.test(ua)) return false;
  if (/AppleWebKit\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) return false;
  return /Chrome\//.test(ua);
}

// ---------------------------------------------------------------------------
// Penyimpanan bersama (satu nilai untuk seluruh aplikasi; ikut berubah di tab lain)
// ---------------------------------------------------------------------------

interface Snapshot {
  pref: GlassPref;
  stored: GlassPref | null;
  renderer: GlassRenderer;
}

const hasWindow = typeof window !== "undefined";
let ceiling: GlassRenderer = "engine";
const listeners = new Set<() => void>();
let snapshot: Snapshot | null = null;

function readStored(): GlassPref | null {
  try {
    return hasWindow ? parseGlassPref(window.localStorage.getItem(GLASS_PREF_KEY)) : null;
  } catch {
    return null; // localStorage diblokir (mode privat lama): pakai bawaan
  }
}

function media(query: string): MediaQueryList | null {
  return hasWindow && typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
}

const reducedTransparencyMq = media("(prefers-reduced-transparency: reduce)");

function compute(): Snapshot {
  const stored = readStored();
  const nav = hasWindow ? (navigator as Navigator & { deviceMemory?: number; userAgentData?: { brands?: { brand: string }[] } }) : undefined;
  const pref = stored ?? defaultGlassPref({ deviceMemory: nav?.deviceMemory, hardwareConcurrency: nav?.hardwareConcurrency, path: hasWindow ? window.location.pathname : undefined });
  const backdropSupported =
    hasWindow && typeof CSS !== "undefined" && (CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)"));
  const renderer = resolveGlassRenderer({
    pref,
    engineSupported: isChromiumEngine(nav),
    backdropSupported,
    reducedTransparency: reducedTransparencyMq?.matches ?? false,
    ceiling,
  });
  return { pref, stored, renderer };
}

function emit() {
  snapshot = compute();
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0 && hasWindow) {
    window.addEventListener("storage", onStorage);
    reducedTransparencyMq?.addEventListener("change", emit);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && hasWindow) {
      window.removeEventListener("storage", onStorage);
      reducedTransparencyMq?.removeEventListener("change", emit);
    }
  };
}

function onStorage(e: StorageEvent) {
  if (e.key === null || e.key === GLASS_PREF_KEY) emit();
}

function getSnapshot(): Snapshot {
  return (snapshot ??= compute());
}

const SERVER_SNAPSHOT: Snapshot = { pref: "ringan", stored: null, renderer: "solid" };

/** Simpan pilihan pengguna; null = kembali ke bawaan perangkat. */
export function setGlassPref(pref: GlassPref | null) {
  try {
    if (pref) window.localStorage.setItem(GLASS_PREF_KEY, pref);
    else window.localStorage.removeItem(GLASS_PREF_KEY);
  } catch {
    // tidak bisa disimpan: tetap berlaku sampai halaman dimuat ulang
  }
  emit();
}

/**
 * Batas atas renderer untuk seluruh paket ini. Halaman publik (isolir, cek tagihan) memanggil
 * setGlassCeiling("css") sebelum render, supaya mesin kaca tidak pernah dimuat di paket publik.
 */
export function setGlassCeiling(next: GlassRenderer) {
  ceiling = next;
  if (snapshot) emit();
}

export function useGlassPref(): Snapshot & { setPref: typeof setGlassPref } {
  const s = useSyncExternalStore(subscribe, getSnapshot, () => SERVER_SNAPSHOT);
  return { ...s, setPref: setGlassPref };
}
