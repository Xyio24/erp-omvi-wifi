import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { env } from "../env";
import { parseTrustedProxies, resolveClientIp } from "./client-ip";

const trusted = parseTrustedProxies(env.API_TRUSTED_PROXIES);

/** Alamat sambungan langsung ke API. Null di luar server Node (mis. app.request di tes tanpa socket). */
export function peerAddress(c: Context): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/** IP klien untuk audit log & rate limit (aman dari pemalsuan header; lihat lib/client-ip.ts). */
export function clientIp(c: Context): string | null {
  return resolveClientIp({
    peer: peerAddress(c),
    forwardedFor: c.req.header("x-forwarded-for"),
    cfConnectingIp: c.req.header("cf-connecting-ip"),
    trusted,
  });
}

/**
 * Salinan request untuk better-auth (rate limit login per IP): semua header IP dari klien dibuang
 * dan diganti satu X-Forwarded-For berisi IP hasil verifikasi (auth.ts hanya membaca header itu).
 */
export function requestForAuth(c: Context): Request {
  const raw = c.req.raw;
  const headers = new Headers(raw.headers);
  for (const name of ["x-forwarded-for", "cf-connecting-ip", "x-real-ip", "true-client-ip", "x-client-ip", "forwarded"]) {
    headers.delete(name);
  }
  const ip = clientIp(c);
  if (ip) headers.set("x-forwarded-for", ip);
  const hasBody = raw.method !== "GET" && raw.method !== "HEAD";
  return new Request(raw.url, { method: raw.method, headers, body: hasBody ? raw.body : null, duplex: "half" } as RequestInit);
}
