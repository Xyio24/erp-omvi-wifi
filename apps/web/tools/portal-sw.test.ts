/**
 * Penjaga service worker portal pelanggan (keputusan owner #177): worker kecil TANPA cache khusus /portal, supaya
 * peramban lama menganggap portal bisa dipasang. Portal menampilkan tagihan dan data pribadi per pelanggan, jadi yang
 * dijaga di sini adalah batasnya: isi berkas, lokasi dan header Caddy, dan siapa yang boleh mendaftarkannya.
 * Pendaftaran dan scope diuji di src/portal/service-worker.test.ts; kebijakan cache teknisi di src/pwa/sw-policy.test.ts.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(WEB, "src");
const ROOT = join(WEB, "..", "..");

const swSource = readFileSync(join(WEB, "public", "portal-sw.js"), "utf8");
/** Kode tanpa komentar: komentar berkas boleh menyebut "cache" untuk menjelaskan larangannya. */
const swCode = swSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const caddyfile = readFileSync(join(ROOT, "infra", "caddy", "Caddyfile"), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "vendor" ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}
const SOURCES = sourceFiles(SRC).map((f) => ({ rel: relative(SRC, f).replace(/\\/g, "/"), text: readFileSync(f, "utf8") }));

/** Isi blok Caddyfile yang diawali `header` (satu tab), sampai kurung tutup sejajar. */
function caddyBlock(header: string): string | null {
  const start = caddyfile.indexOf(`\t${header} {\n`);
  if (start < 0) return null;
  const end = caddyfile.indexOf("\n\t}\n", start);
  return end < 0 ? null : caddyfile.slice(start, end);
}

describe("berkas portal-sw.js", () => {
  it("ada di public/ (disalin apa adanya ke akar dist, bukan dibundel) dan tidak berisi em dash", () => {
    expect(swSource.length).toBeGreaterThan(0);
    expect(swSource).not.toContain("\u2014");
  });

  it("hanya memasang handler install dan fetch", () => {
    const events = [...swCode.matchAll(/addEventListener\(\s*["'](\w+)["']/g)].map((m) => m[1]);
    expect(events).toEqual(["install", "fetch"]);
  });

  it("tanpa Cache Storage, tanpa respons buatan, tanpa skrip lain", () => {
    expect(swCode).not.toMatch(/\bcaches\b|\bCache\b|CacheStorage|\.addAll\b|\.put\(|\.match\(|\.open\(/);
    expect(swCode).not.toMatch(/respondWith|new Response|\bfetch\s*\(|importScripts|indexedDB|XMLHttpRequest|postMessage|BroadcastChannel/);
    expect(swCode).not.toMatch(/\bimport\b|\brequire\b|\beval\b|new Function/);
  });

  it("handler fetch kosong dan tidak membaca permintaan: semua lalu lintas tetap lewat jaringan", () => {
    const handler = /addEventListener\(\s*["']fetch["']\s*,\s*\(([^)]*)\)\s*=>\s*\{([\s\S]*?)\}\s*\)\s*;/.exec(swCode);
    expect(handler, "handler fetch tidak ditemukan").not.toBeNull();
    expect(handler![1]!.trim()).toBe("");
    expect(handler![2]!.trim()).toBe("");
  });

  it("handler install hanya memanggil skipWaiting (tidak menunggu pra-cache apa pun)", () => {
    const install = /addEventListener\(\s*["']install["']\s*,\s*\(\)\s*=>\s*\{([\s\S]*?)\}\s*\)\s*;/.exec(swCode);
    expect(install, "handler install tidak ditemukan").not.toBeNull();
    expect(install![1]!.replace(/\s+/g, "")).toBe("self.skipWaiting();");
    expect(swCode).not.toContain("waitUntil");
  });
});

describe("Caddyfile: berkas service worker portal", () => {
  const block = caddyBlock("handle /portal-sw.js");

  it("dilayani langsung dari /srv, tanpa SPA fallback dan tanpa cache", () => {
    expect(block, "blok handle /portal-sw.js tidak ada di Caddyfile").not.toBeNull();
    expect(block).toContain("root * /srv");
    expect(block).toMatch(/header Cache-Control "no-cache"/);
    expect(block).toMatch(/\n\t\tfile_server$/);
    // Berkas hilang harus 404 (peramban menolak pendaftaran), bukan index.html dengan jenis isi HTML
    expect(block).not.toMatch(/try_files|rewrite|reverse_proxy|immutable|max-age/);
  });

  it("memakai blok sendiri yang mendahului SPA fallback, bukan aturan aset ber-hash", () => {
    const own = caddyfile.indexOf("\thandle /portal-sw.js {");
    expect(own).toBeGreaterThan(0);
    expect(own).toBeLessThan(caddyfile.indexOf("try_files {path} /index.html"));
    // Satu-satunya aturan immutable adalah /assets/*; nama berkas ini tidak ber-hash dan harus bisa diganti
    expect(caddyBlock("handle /assets/*")).toContain("immutable");
    expect(block).not.toContain("immutable");
  });

  it("ikut snippet site_body (listener publik, tunnel, NPM) tetapi tidak dilayani listener isolir :8082", () => {
    const snippet = caddyfile.slice(caddyfile.indexOf("(site_body) {"), caddyfile.indexOf("\n{$SITE_ADDRESS::80}"));
    expect(snippet).toContain("handle /portal-sw.js {");
    const isolir = caddyfile.slice(caddyfile.indexOf("http://:8082 {"));
    expect(isolir).not.toContain("portal-sw");
  });
});

describe("pendaftaran hanya dari portal", () => {
  it("modul pendaftaran hanya diimpor portal/app.tsx (paket portal yang dimuat malas)", () => {
    const importers = SOURCES.filter((f) => /from\s+["'](?:\.\/|[^"']*portal\/)service-worker["']/.test(f.text)).map((f) => f.rel);
    expect(importers).toEqual(["portal/app.tsx"]);
  });

  it("titik masuk publik dan aplikasi staf tidak menyebut worker portal", () => {
    for (const rel of ["main.tsx", "app-main.tsx", "public/entry.tsx", "head-links.ts", "pwa/register.ts"]) {
      const f = SOURCES.find((s) => s.rel === rel);
      expect(f, rel).toBeDefined();
      expect(f!.text, rel).not.toMatch(/portal-sw|registerPortalServiceWorker/);
    }
  });

  it("hanya dua pendaftar service worker di seluruh kode: worker teknisi (scope /) dan worker portal", () => {
    const registrars = SOURCES.filter((f) => /navigator\.serviceWorker\s*\.register\(/.test(f.text)).map((f) => f.rel);
    expect(registrars.sort()).toEqual(["portal/service-worker.ts", "pwa/register.ts"]);
  });

  it("berkas worker ada, dan sw.js teknisi tidak ikut menyajikan atau menyimpannya", () => {
    expect(existsSync(join(WEB, "public", "portal-sw.js"))).toBe(true);
    const policy = SOURCES.find((s) => s.rel === "pwa/sw-policy.ts")!.text;
    expect(policy).toContain('"/portal-sw.js"');
  });
});
