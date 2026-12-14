/// <reference lib="webworker" />
/**
 * Service worker PWA teknisi (dibundel oleh tools/sw-plugin.ts saat build, bukan oleh Vite):
 *  - precache app shell (HTML/JS/CSS/ikon) supaya aplikasi terbuka tanpa sinyal;
 *  - data teknisi (daftar & detail WO, pilihan form) network-first dengan cadangan cache (lihat sw-policy.ts);
 *  - TIDAK pernah menyimpan sesi/login, isi lampiran (KTP), atau respons no-store;
 *  - versi baru menunggu persetujuan pengguna ("Versi baru tersedia"), tidak mengganti diam-diam;
 *  - Background Sync: antrean kirim tetap diputar ulang walau aplikasi sudah ditutup.
 */
import { flushOutbox, OUTBOX_SYNC_TAG } from "../src/pwa/runtime";
import { API_CACHE, classifyRequest, isCacheableResponse, SHELL_CACHE } from "../src/pwa/sw-policy";

declare const self: ServiceWorkerGlobalScope;
/** Diisi saat build (esbuild define). */
declare const __PRECACHE__: string[];
declare const __BUILD_ID__: string;

const SHELL = `${SHELL_CACHE}-${__BUILD_ID__}`;
/** Bila jaringan lambat (sinyal buruk) dan ada cadangan di cache, pakai cadangan setelah ini. */
const NETWORK_TIMEOUT_MS = 8_000;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(__PRECACHE__)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(SHELL_CACHE) && name !== SHELL) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") void self.skipWaiting();
});

async function networkFirst(request: Request): Promise<Response> {
  const cache = await caches.open(API_CACHE);
  const cached = await cache.match(request);
  const net = fetch(request).then(async (res) => {
    if (isCacheableResponse(res)) await cache.put(request, res.clone());
    return res;
  });
  if (!cached) return net;
  try {
    return await Promise.race([
      net,
      new Promise<Response>((_, reject) => setTimeout(() => reject(new Error("timeout")), NETWORK_TIMEOUT_MS)),
    ]);
  } catch {
    // Jaringan gagal/lambat: pakai cadangan; permintaan jaringan tetap jalan di latar belakang & memperbarui cache
    net.catch(() => undefined);
    return cached;
  }
}

async function cacheFirst(request: Request): Promise<Response> {
  const cached = await caches.match(request, { cacheName: SHELL });
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok && res.status === 200) (await caches.open(SHELL)).put(request, res.clone()).catch(() => undefined);
  return res;
}

async function appShell(request: Request): Promise<Response> {
  const cached = await caches.match("/index.html", { cacheName: SHELL });
  if (cached) return cached;
  return fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const strategy = classifyRequest({ method: request.method, url: request.url, origin: self.location.origin, mode: request.mode });
  if (strategy === "bypass") return;
  if (strategy === "api") event.respondWith(networkFirst(request));
  else if (strategy === "static") event.respondWith(cacheFirst(request));
  else event.respondWith(appShell(request));
});

self.addEventListener("sync", (event) => {
  const e = event as Event & { tag: string; waitUntil(p: Promise<unknown>): void };
  if (e.tag !== OUTBOX_SYNC_TAG) return;
  e.waitUntil(
    (async () => {
      const result = await flushOutbox();
      // Masih ada yang tertunda: gagalkan supaya browser menjadwalkan sync ulang
      if (result && result.remaining > 0 && !result.stopped) throw new Error("Antrean belum kosong");
    })(),
  );
});
