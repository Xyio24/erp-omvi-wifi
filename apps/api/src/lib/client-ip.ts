/**
 * Menentukan IP klien di belakang reverse proxy tanpa bisa dipalsukan.
 *
 * Header seperti X-Forwarded-For & Cf-Connecting-Ip ditulis oleh siapa saja yang bisa mengirim
 * request, jadi hanya dipercaya bila sambungan langsung ("peer") berasal dari proxy yang kita
 * daftarkan (API_TRUSTED_PROXIES). Rantai di produksi:
 *
 *   klien -> Cloudflare -> NPM -> Caddy -> API
 *
 * Caddy (listener NPM) hanya memercayai alamat NPM lalu MENIMPA Cf-Connecting-Ip & X-Forwarded-For
 * dengan satu IP klien; peer langsung API adalah Caddy di jaringan Docker privat. Untuk berjaga-jaga,
 * X-Forwarded-For tetap dibaca dari kanan dengan melewati alamat tepercaya, sehingga entri palsu
 * yang ditulis klien di sebelah kiri tidak pernah dipakai.
 *
 * Modul ini murni (tanpa env/db) supaya mudah diuji.
 */
import { BlockList, isIP } from "node:net";

export type TrustedProxies = BlockList;

const PRIVATE_RANGES: [string, number, "ipv4" | "ipv6"][] = [
  ["10.0.0.0", 8, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["fc00::", 7, "ipv6"],
];
const LOOPBACK_RANGES: [string, number, "ipv4" | "ipv6"][] = [
  ["127.0.0.0", 8, "ipv4"],
  ["::1", 128, "ipv6"],
];

/** "::ffff:1.2.3.4" -> "1.2.3.4"; buang zona IPv6 (%eth0). Null bila bukan alamat IP yang valid. */
export function normalizeIp(value: string | null | undefined): string | null {
  if (!value) return null;
  let ip = value.trim();
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) ip = mapped[1]!;
  return isIP(ip) ? ip : null;
}

/**
 * Daftar proxy tepercaya dari teks konfigurasi: kata kunci `private` (10/8, 172.16/12,
 * 192.168/16, fc00::/7), `loopback`, IP tunggal, atau CIDR; dipisah koma/spasi.
 * Kosong = tidak ada proxy tepercaya (header IP klien diabaikan). Melempar Error bila ada entri tidak valid.
 */
export function parseTrustedProxies(spec: string | null | undefined): TrustedProxies {
  const list = new BlockList();
  for (const raw of (spec ?? "").split(/[\s,]+/).filter(Boolean)) {
    const entry = raw.toLowerCase();
    if (entry === "private" || entry === "loopback") {
      for (const [net, prefix, family] of entry === "private" ? PRIVATE_RANGES : LOOPBACK_RANGES) {
        list.addSubnet(net, prefix, family);
      }
      continue;
    }
    const [addr = "", prefixText, ...rest] = raw.split("/");
    const ip = normalizeIp(addr);
    if (!ip || rest.length) throw new Error(`alamat proxy tidak valid: ${raw}`);
    const family = isIP(ip) === 6 ? "ipv6" : "ipv4";
    if (prefixText === undefined) {
      list.addAddress(ip, family);
      continue;
    }
    const max = family === "ipv6" ? 128 : 32;
    if (!/^\d{1,3}$/.test(prefixText) || Number(prefixText) > max) throw new Error(`prefix CIDR tidak valid: ${raw}`);
    list.addSubnet(ip, Number(prefixText), family);
  }
  return list;
}

function isTrusted(trusted: TrustedProxies, ip: string): boolean {
  return trusted.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

export interface ClientIpInput {
  /** Alamat sambungan langsung (socket). Tanpa itu IP klien tidak diketahui. */
  peer: string | null | undefined;
  forwardedFor?: string | null;
  cfConnectingIp?: string | null;
  trusted: TrustedProxies;
}

/** IP klien: alamat sambungan, atau (bila peer proxy tepercaya) IP dari header proxy. null bila tidak diketahui. */
export function resolveClientIp({ peer, forwardedFor, cfConnectingIp, trusted }: ClientIpInput): string | null {
  const direct = normalizeIp(peer);
  if (!direct) return null;
  if (!isTrusted(trusted, direct)) return direct;

  // Dari kanan ke kiri: lewati proxy tepercaya, entri pertama yang bukan proxy = klien. Entri yang
  // bukan IP valid memutus rantai (tidak ada yang bisa dipercaya di kirinya).
  const chain = (forwardedFor ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  let leftmostTrusted: string | null = null;
  for (let i = chain.length - 1; i >= 0; i--) {
    const hop = normalizeIp(chain[i]);
    if (!hop) break;
    if (!isTrusted(trusted, hop)) return hop;
    leftmostTrusted = hop;
  }
  return normalizeIp(cfConnectingIp) ?? leftmostTrusted ?? direct;
}
