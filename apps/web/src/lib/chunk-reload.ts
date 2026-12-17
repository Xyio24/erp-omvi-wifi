/**
 * Potongan JavaScript (chunk) lama hilang setelah rilis baru: tab yang masih terbuka gagal memuat halaman
 * yang dimuat terpisah. Muat ulang SEKALI supaya index.html dan chunk baru terambil; bila dalam 30 detik
 * terakhir sudah pernah memuat ulang karena hal yang sama, jangan ulangi (hindari putaran muat ulang) dan
 * biarkan halaman galat rute tampil dengan tombol "Muat ulang".
 * Tanpa impor lain: dipakai juga oleh main.tsx (titik masuk tipis).
 */

export const CHUNK_RELOAD_KEY = "omvi.chunk-reload";
export const CHUNK_RELOAD_WINDOW_MS = 30_000;

/** Murni (diuji): apakah galat ini kegagalan memuat modul/chunk (Chromium, Firefox, Safari, Vite). */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : typeof error === "string" ? error : "";
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|ChunkLoadError|Loading chunk [\w-]+ failed/i.test(
    message,
  );
}

/** Murni (diuji): boleh memuat ulang bila belum pernah, atau percobaan terakhir sudah lewat jendela waktunya. */
export function shouldReload(lastAttempt: number | null, now: number, windowMs: number = CHUNK_RELOAD_WINDOW_MS): boolean {
  return lastAttempt === null || !Number.isFinite(lastAttempt) || now - lastAttempt > windowMs || now < lastAttempt;
}

/** Muat ulang sekali. Mengembalikan true bila halaman sedang dimuat ulang. */
export function reloadOnce(): boolean {
  if (typeof window === "undefined") return false;
  let last: number | null = null;
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
    last = raw === null ? null : Number(raw);
  } catch {
    return false; // sessionStorage diblokir: percobaan tidak bisa dicatat, jadi jangan muat ulang (hindari putaran)
  }
  const now = Date.now();
  if (!shouldReload(last, now)) return false;
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    return false; // tidak bisa mencatat percobaan: jangan ambil risiko putaran muat ulang
  }
  window.location.reload();
  return true;
}
