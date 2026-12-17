/**
 * ID permintaan + log akses. ID dari header X-Request-Id (diisi Caddy dengan UUID permintaan) dipakai bila
 * berbentuk aman, selain itu dibuat baru; selalu dikembalikan di header respons X-Request-Id dan dicatat di
 * log akses & log galat, supaya satu laporan "ada error" bisa dilacak dari browser sampai log server.
 * Log akses: JSON satu baris di produksi, teks ringkas di development, tidak ada di tes. /api/health dilewati
 * (dipanggil healthcheck tiap 30 detik).
 */
import type { MiddlewareHandler } from "hono";
import { env } from "../env";
import { formatAccessLog, formatAccessLogDev, resolveRequestId } from "../lib/request-log";

const SILENT_PATHS = new Set(["/api/health"]);

export const requestId: MiddlewareHandler = async (c, next) => {
  const id = resolveRequestId(c.req.header("x-request-id"));
  c.set("requestId", id);
  const started = performance.now();
  try {
    await next();
  } finally {
    c.header("X-Request-Id", id);
    const path = new URL(c.req.url).pathname;
    if (env.NODE_ENV !== "test" && !SILENT_PATHS.has(path)) {
      const entry = { requestId: id, method: c.req.method, path, status: c.res.status, ms: performance.now() - started, userId: c.get("user")?.id ?? null };
      console.log(env.NODE_ENV === "production" ? formatAccessLog(entry) : formatAccessLogDev(entry));
    }
  }
};
