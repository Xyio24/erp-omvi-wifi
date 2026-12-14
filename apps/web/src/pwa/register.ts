/** Pendaftaran service worker & alur "Versi baru tersedia" (hanya build produksi). */

export interface SwUpdateHandle {
  /** Terapkan versi baru: worker baru diaktifkan lalu halaman dimuat ulang. */
  apply(): void;
}

let handle: SwUpdateHandle | null = null;
const listeners = new Set<(h: SwUpdateHandle | null) => void>();

function setHandle(h: SwUpdateHandle | null) {
  handle = h;
  listeners.forEach((l) => l(h));
}

export function onSwUpdate(l: (h: SwUpdateHandle | null) => void): () => void {
  listeners.add(l);
  l(handle);
  return () => listeners.delete(l);
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((reg) => {
      const offer = (worker: ServiceWorker) =>
        setHandle({
          apply() {
            navigator.serviceWorker.addEventListener("controllerchange", () => window.location.reload(), { once: true });
            worker.postMessage({ type: "SKIP_WAITING" });
          },
        });
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        w?.addEventListener("statechange", () => {
          if (w.state === "installed" && navigator.serviceWorker.controller) offer(w);
        });
      });
      // Cek versi baru saat aplikasi dibuka kembali / tiap jam
      const check = () => void reg.update().catch(() => undefined);
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && check());
      setInterval(check, 60 * 60_000);
    })
    .catch(() => undefined);
}

/** Minta penyimpanan permanen supaya draf & foto offline tidak dibersihkan browser saat memori penuh. */
export async function requestPersistentStorage(): Promise<void> {
  try {
    await navigator.storage?.persist?.();
  } catch {
    // tidak penting
  }
}

/** Hapus cache data API (daftar WO, detail) — dipanggil saat keluar akun agar tidak tersisa di perangkat bersama. */
export async function clearApiCache(): Promise<void> {
  try {
    for (const name of await caches.keys()) if (name.startsWith("omvi-teknisi-api")) await caches.delete(name);
  } catch {
    // Cache API tidak tersedia
  }
}
