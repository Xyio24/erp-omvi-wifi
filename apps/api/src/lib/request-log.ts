/** Pembantu ID permintaan & baris log akses (murni, dapat diuji). */
import { randomBytes } from "node:crypto";

/** ID dari proxy (Caddy) hanya diterima bila berbentuk aman; selain itu dibuat baru. */
const INBOUND_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function resolveRequestId(inbound: string | null | undefined): string {
  if (inbound && INBOUND_ID.test(inbound)) return inbound;
  return randomBytes(8).toString("hex");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Path untuk log: tanpa query string, dan segmen panjang yang bukan UUID disamarkan (tautan masuk sekali pakai,
 * token, dan sejenisnya tidak boleh masuk ke log).
 */
export function redactPath(path: string): string {
  const [pathname = ""] = path.split("?", 1);
  return pathname
    .split("/")
    .map((seg) => (seg.length >= 20 && !UUID.test(seg) ? ":rahasia" : seg))
    .join("/")
    .slice(0, 200);
}

export interface AccessLogEntry {
  requestId: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  userId?: string | null;
}

/** Satu baris JSON per permintaan (produksi, mudah dicari dengan `jq`/grep). */
export function formatAccessLog(e: AccessLogEntry, at: Date = new Date()): string {
  return JSON.stringify({
    t: at.toISOString(),
    level: e.status >= 500 ? "error" : e.status >= 400 ? "warn" : "info",
    id: e.requestId,
    method: e.method,
    path: redactPath(e.path),
    status: e.status,
    ms: Math.round(e.ms),
    ...(e.userId ? { user: e.userId } : {}),
  });
}

/** Versi ringkas untuk development. */
export function formatAccessLogDev(e: AccessLogEntry): string {
  return `${e.method} ${redactPath(e.path)} ${e.status} ${Math.round(e.ms)}ms [${e.requestId}]`;
}
