/**
 * Server statis kecil untuk build web (apps/web/dist): berkas statis dengan cadangan SPA, /api diteruskan ke API uji.
 * Dipakai untuk menyajikan dua build berdampingan (sebelum dan sesudah) tanpa `vite preview`, yang menolak dua
 * proses preview untuk proyek yang sama (kunci perintah Vite). Header Cache-Control meniru Caddy produksi:
 * sw.js dan index.html no-cache, aset ber-hash immutable.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { extname, join, resolve, sep } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

/**
 * @param {object} o
 * @param {() => string} o.root        folder dist yang sedang disajikan (boleh berganti saat berjalan)
 * @param {string} o.api               asal API, mis. http://127.0.0.1:3242
 * @param {string} [o.apiOrigin]       nilai header Origin yang dikirim ke API (harus sama dengan WEB_ORIGIN API)
 * @param {number} o.port
 * @param {boolean} [o.noStoreAssets]  semua berkas no-cache (build tiruan memakai nama berkas yang sama dengan isi berbeda)
 */
export function createDistServer({ root, api, apiOrigin, port, noStoreAssets = false }) {
  const upstream = new URL(api);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith("/api/")) {
      const headers = { ...req.headers, host: upstream.host };
      if (headers.origin) headers.origin = apiOrigin ?? `http://localhost:${upstream.port}`;
      const up = http.request({ host: upstream.hostname, port: upstream.port, path: url.pathname + url.search, method: req.method, headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on("error", () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(up);
      return;
    }
    const dir = resolve(root());
    let decoded;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    let file = join(dir, decoded);
    // Harus tepat folder dist atau di dalamnya (awalan string saja meloloskan folder bersaudara seperti dist-baru)
    if (file !== dir && !file.startsWith(dir + sep)) {
      res.writeHead(403);
      return res.end();
    }
    if (!existsSync(file) || statSync(file).isDirectory()) file = extname(url.pathname) ? "" : join(dir, "index.html");
    if (!file || !existsSync(file)) {
      res.writeHead(404);
      return res.end();
    }
    const cache = noStoreAssets || /sw\.js$|index\.html$/.test(file) ? "no-cache" : "public, max-age=31536000, immutable";
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": cache });
    res.end(readFileSync(file));
  });
  return {
    listen: () => new Promise((ok, bad) => server.once("error", bad).listen(port, "127.0.0.1", ok)),
    close: () => new Promise((ok) => server.close(ok)),
  };
}
