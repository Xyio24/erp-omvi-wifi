/**
 * Logika health check container (dipakai src/scripts/healthcheck.ts). Image produksi tidak
 * membawa curl/wget, jadi pengecekan dijalankan dengan node.
 *
 * Dua mode, dipilih dari environment:
 *   - URL (default, untuk API): GET HEALTHCHECK_URL, default http://127.0.0.1:${API_PORT}/api/health.
 *     Sehat bila status 2xx.
 *   - File heartbeat (untuk proses tanpa HTTP, mis. worker BullMQ): HEALTHCHECK_FILE berisi path
 *     file yang di-touch berkala oleh proses. Sehat bila umurnya <= HEALTHCHECK_MAX_AGE_SEC (default 120).
 */
import { statSync } from "node:fs";

export type HealthTarget = { kind: "url"; url: string } | { kind: "file"; file: string; maxAgeSec: number };

export interface HealthResult {
  ok: boolean;
  detail: string;
}

const DEFAULT_MAX_AGE_SEC = 120;

export function healthTarget(env: Record<string, string | undefined>): HealthTarget {
  const file = env.HEALTHCHECK_FILE?.trim();
  if (file) {
    const maxAge = Number(env.HEALTHCHECK_MAX_AGE_SEC);
    return { kind: "file", file, maxAgeSec: Number.isFinite(maxAge) && maxAge > 0 ? maxAge : DEFAULT_MAX_AGE_SEC };
  }
  const url = env.HEALTHCHECK_URL?.trim();
  if (url) return { kind: "url", url };
  const port = Number(env.API_PORT);
  return { kind: "url", url: `http://127.0.0.1:${Number.isInteger(port) && port > 0 ? port : 3100}/api/health` };
}

export async function checkUrl(url: string, timeoutMs = 4000): Promise<HealthResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, detail: `URL tidak valid: ${url}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, detail: `protokol tidak didukung: ${parsed.protocol}` };
  }
  try {
    const res = await fetch(parsed, { signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return { ok: res.ok, detail: `HTTP ${res.status}` };
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    return { ok: false, detail: cause ?? (e as Error).message };
  }
}

export function checkHeartbeat(file: string, maxAgeSec: number, now = Date.now()): HealthResult {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return { ok: false, detail: `file heartbeat tidak ada: ${file}` };
  }
  const ageSec = Math.max(0, Math.round((now - mtimeMs) / 1000));
  return ageSec <= maxAgeSec
    ? { ok: true, detail: `heartbeat ${ageSec} detik lalu` }
    : { ok: false, detail: `heartbeat terakhir ${ageSec} detik lalu (batas ${maxAgeSec})` };
}

export function runHealthCheck(target: HealthTarget): Promise<HealthResult> {
  return target.kind === "file" ? Promise.resolve(checkHeartbeat(target.file, target.maxAgeSec)) : checkUrl(target.url);
}
