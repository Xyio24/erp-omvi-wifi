/**
 * Membuat konteks Playwright untuk crawler: viewport sentuh, jam tetap, reduced motion/transparency, pilihan kaca,
 * pemblokiran host luar, CSP produksi, injeksi galat/kosong dan stub keadaan LIVE. Semua perubahan hanya di sisi browser;
 * tidak ada pengaturan server yang diubah dan tidak ada perangkat yang dihubungi.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { VIEWPORTS } from "./config.mjs";

/** PNG 1x1 transparan: pengganti tile OpenStreetMap supaya peta tidak menghubungi dunia luar. */
const TILE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** Pola nama host tile peta yang diganti dengan PNG kosong (bukan diblokir, supaya peta tetap tergambar). */
const TILE_HOSTS = /(^|\.)tile\.openstreetmap\.org$|(^|\.)basemaps\.cartocdn\.com$|(^|\.)tiles\.openfreemap\.org$/;

/** Ambil CSP produksi dari infra/caddy/Caddyfile (blok umum dan blok portal), sama seperti spec 13. */
export function readProductionCsp(repoRoot) {
  const text = readFileSync(resolve(repoRoot, "infra/caddy/Caddyfile"), "utf8");
  const found = [...text.matchAll(/Content-Security-Policy "([^"]+)"/g)].map((m) => m[1].replace(/\{\$CSP_MAP_SOURCES\}/g, "").replace(/ {2,}/g, " "));
  if (found.length < 2) throw new Error("Caddyfile harus memuat CSP umum dan CSP portal");
  return { site: found[0], portal: found[1] };
}

/** Ubah JSON respons menjadi "kosong": array jadi [], hitungan jadi 0, objek diproses sampai 2 tingkat. */
export function emptyify(value, depth = 0) {
  if (Array.isArray(value)) return [];
  if (value && typeof value === "object" && depth < 2) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (Array.isArray(v)) out[k] = [];
      else if (typeof v === "number" && /^(total|count|totalCount|pages|totalPages|unread|pending|open)$/i.test(k)) out[k] = 0;
      else if (v && typeof v === "object") out[k] = emptyify(v, depth + 1);
      else out[k] = v;
    }
    return out;
  }
  return value;
}

/** Jalur API yang tidak boleh disuntik galat/kosong: tanpa ini aplikasi tidak bisa menentukan sesi dan kerangka tidak tampil. */
const INJECT_EXEMPT = /^\/api\/(auth\/|me($|\?)|public\/brand|public\/company\/logo|system\/device-modes)/;

/**
 * Kueri milik kerangka (lencana nav, chip reboot), bukan tampilan data halaman. Tetap disuntik, tetapi tidak dihitung
 * sebagai data halaman: kerangka sengaja diam saat galat (tanpa role=alert di tingkat kerangka, rencana 5). Kecuali
 * halaman itu sendiri memakai kueri yang sama sebagai datanya (awalan path di kolom kedua).
 */
const SHELL_QUERIES = [
  [/^\/api\/tickets\/summary/, "/tickets"],
  [/^\/api\/inbox\/unread-count/, "/inbox"],
  [/^\/api\/alarms\/count/, "/alarms"],
  [/^\/api\/work-orders\/pending-validation\/count/, "/work-orders/validation"],
  [/^\/api\/system\/status/, "/system"],
];

/** Apakah kueri yang disuntik termasuk data halaman `pagePath` (bukan hanya kueri kerangka). */
export function isPageQuery(apiPath, pagePath) {
  const hit = SHELL_QUERIES.find(([re]) => re.test(apiPath));
  return !hit || pagePath === hit[1] || pagePath.startsWith(`${hit[1]}/`) || pagePath.startsWith(`${hit[1]}?`);
}

/** POST yang hanya membaca (pratinjau teks template): boleh lewat di mode klik supaya efeknya teramati. */
const READ_ONLY_POST = /^\/api\/(message-templates|messages)\/preview$/;

/** Halaman asal permintaan (null untuk service worker): penghitung suntikan per halaman, bukan per konteks. */
function pageOf(req) {
  try {
    return req.frame().page();
  } catch {
    return null;
  }
}

/**
 * Pasang satu penangan route untuk seluruh konteks. Urutan: host luar, tile peta, blokir non-GET, stub, injeksi, CSP.
 * `state` dipakai ulang oleh crawler untuk mencatat permintaan yang diblokir dan mengaktifkan mode klik.
 */
export async function installRoutes(context, { base, flags, csp, stubs, state }) {
  const origin = new URL(base).origin;
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return route.continue();

    if (url.origin !== origin) {
      // Mode klik selalu memblokir host luar: tombol seperti kirim WhatsApp membuka wa.me dan peta memuat tile asli
      if (flags.blockExternal || flags.click || state.blockWrites) {
        if (TILE_HOSTS.test(url.hostname) && /\.(png|jpe?g|webp|pbf|mvt)(\?|$)/i.test(url.pathname)) {
          return route.fulfill({ status: 200, contentType: "image/png", body: TILE_PNG });
        }
        state.blockedExternal.add(url.origin);
        return route.abort("blockedbyclient");
      }
      return route.continue();
    }

    const isApi = url.pathname.startsWith("/api/");
    if (isApi) {
      // Mode klik: tidak ada penulisan ke server (kecuali masuk lewat context.request, yang tidak melewati route)
      if (state.blockWrites && !["GET", "HEAD", "OPTIONS"].includes(req.method()) && !(req.method() === "POST" && READ_ONLY_POST.test(url.pathname))) {
        state.blockedWrites.push(`${req.method()} ${url.pathname}`);
        return route.abort("blockedbyclient");
      }
      if (req.method() === "GET") {
        const stub = stubs?.(url);
        if (stub) return route.fulfill(stub);
      }
      if (flags.inject && req.method() === "GET" && !INJECT_EXEMPT.test(url.pathname + url.search)) {
        if (flags.inject === "error") {
          state.injected.push({ text: `500 ${url.pathname}`, api: url.pathname, page: pageOf(req) });
          return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Galat uji (crawler)" }) });
        }
        if (flags.inject === "empty") {
          const res = await route.fetch();
          const ct = res.headers()["content-type"] ?? "";
          if (res.status() === 200 && ct.includes("json")) {
            try {
              const json = await res.json();
              state.injected.push({ text: `empty ${url.pathname}`, api: url.pathname, page: pageOf(req) });
              return route.fulfill({ response: res, body: JSON.stringify(emptyify(json)) });
            } catch {
              return route.fulfill({ response: res });
            }
          }
          return route.fulfill({ response: res });
        }
      }
      return route.continue();
    }

    if (csp && req.resourceType() === "document") {
      const res = await route.fetch();
      const portal = url.pathname === "/portal" || url.pathname.startsWith("/portal/");
      return route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy": portal ? csp.portal : csp.site } });
    }
    return route.continue();
  });
}

/** Skrip yang berjalan sebelum kode halaman: CLS, tugas panjang, pilihan kaca, cetak dan penghitung mutasi DOM. */
export function initScript({ glass }) {
  return `
(() => {
  const w = window;
  w.__qa = { cls: 0, shifts: [], longTasks: [], csp: [], print: 0, mut: 0 };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) {
          w.__qa.cls += e.value;
          w.__qa.shifts.push({ v: Math.round(e.value * 1000) / 1000, t: Math.round(e.startTime) });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__qa.longTasks.push(Math.round(e.duration));
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  document.addEventListener("securitypolicyviolation", (e) => {
    w.__qa.csp.push(e.violatedDirective + " " + e.blockedURI + " (" + e.sourceFile + ":" + e.lineNumber + ")");
  });
  w.print = () => { w.__qa.print += 1; };
  ${glass ? `try { localStorage.setItem("omvi.glass", ${JSON.stringify(glass)}); } catch {}` : ""}
  const startMut = () => {
    try { new MutationObserver((list) => { w.__qa.mut += list.length; }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true }); } catch {}
  };
  if (document.documentElement) startMut(); else document.addEventListener("DOMContentLoaded", startMut);
})();`;
}

/**
 * Buat konteks per (role, viewport). Mengembalikan { context, state } dengan state untuk penghitung blokir/injeksi.
 * `cred` kosong berarti sesi publik.
 */
export async function newContext(browser, { base, viewportName, flags, csp, stubs, cred, storageState }) {
  const vp = VIEWPORTS[viewportName];
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: flags.shots === "none" ? 1 : vp.deviceScaleFactor,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    serviceWorkers: "block",
    colorScheme: "light",
    reducedMotion: flags.reducedMotion ? "reduce" : "no-preference",
    storageState,
  });
  const state = { blockedExternal: new Set(), blockedWrites: [], injected: [], blockWrites: false };
  await context.addInitScript(initScript({ glass: flags.glass ? flags.glass : null }));
  if (flags.clock) await context.clock.setFixedTime(new Date(flags.clock));
  await installRoutes(context, { base, flags, csp, stubs, state });
  if (cred) {
    const res = await context.request.post(`${base}/api/auth/sign-in/email`, { data: { email: cred.email, password: cred.password }, headers: { origin: base } });
    if (!res.ok()) throw new Error(`Login ${cred.email} gagal: ${res.status()}`);
  }
  return { context, state };
}

/** Terapkan emulasi media tambahan ke satu halaman (prefers-reduced-transparency lewat CDP) dan throttle CPU. */
export async function prepareClient(page, flags) {
  if (!flags.reducedTransparency && !flags.cpuThrottle) return null;
  const client = await page.context().newCDPSession(page);
  if (flags.reducedTransparency) {
    await client.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-reduced-transparency", value: "reduce" },
        ...(flags.reducedMotion ? [{ name: "prefers-reduced-motion", value: "reduce" }] : []),
      ],
    });
  }
  if (flags.cpuThrottle > 1) await client.send("Emulation.setCPUThrottlingRate", { rate: flags.cpuThrottle });
  return client;
}
