/**
 * Mengenali alamat pelanggan isolir untuk halaman /isolir TANPA memercayai header apa pun dari klien.
 *
 * Aturan:
 *  1. Alamat yang dinilai adalah alamat SOKET (peer) sambungan ke API.
 *  2. Di produksi peer API adalah Caddy (jaringan Docker). Hanya bila peer termasuk PUBLIC_ISOLIR_PROXIES
 *     (alamat Caddy), alamat TCP asli yang ditulis Caddy ke header X-Omvi-Isolir-Peer dipakai. Caddy
 *     selalu MENIMPA header itu di semua listener-nya (listener isolir: alamat pelanggan; listener
 *     lain: alamat NPM/tunnel/LAN, yang tidak pernah masuk PUBLIC_ISOLIR_TRUSTED_NETS).
 *  3. X-Forwarded-For, Cf-Connecting-Ip, dll. TIDAK pernah dibaca di sini.
 *  4. Alamat hasil harus berada di PUBLIC_ISOLIR_TRUSTED_NETS (rentang PPPoE pelanggan). Di luar itu
 *     pemanggil dianggap tidak dikenal (halaman generik).
 *
 * Modul murni (tanpa env/db) supaya mudah diuji.
 */
import { BlockList, isIP } from "node:net";
import { normalizeIp, parseTrustedProxies } from "./client-ip";

export const ISOLIR_PEER_HEADER = "x-omvi-isolir-peer";

/** IP publik yang tidak boleh tercakup rentang pelanggan (mencegah konfigurasi terlalu luas, mis. 0.0.0.0/0). */
const PUBLIC_PROBES: [string, "ipv4" | "ipv6"][] = [
  ["8.8.8.8", "ipv4"],
  ["1.1.1.1", "ipv4"],
  ["9.9.9.9", "ipv4"],
  ["2001:4860:4860::8888", "ipv6"],
];

/**
 * Rentang jaringan pelanggan dari teks konfigurasi: IP tunggal atau CIDR dipisah koma/spasi. Kata kunci
 * "private"/"loopback" ditolak (terlalu luas: mencakup NPM, Docker, dan LAN kantor). Rentang yang
 * mencakup IP publik umum ditolak. Kosong = identifikasi lewat IP dimatikan.
 */
export function parseIsolirNets(spec: string | null | undefined): BlockList {
  if (/(^|[\s,])(private|loopback)([\s,]|$)/i.test(spec ?? "")) {
    throw new Error('kata kunci private/loopback tidak diizinkan; tulis rentang PPPoE pelanggan (CIDR) secara eksplisit');
  }
  const list = parseTrustedProxies(spec);
  for (const [ip, family] of PUBLIC_PROBES) {
    if (list.check(ip, family)) throw new Error("rentang terlalu luas (mencakup alamat internet publik)");
  }
  return list;
}

export interface IsolirPeerInput {
  /** Alamat soket sambungan langsung ke API. */
  peer: string | null | undefined;
  /** Nilai header X-Omvi-Isolir-Peer (diisi Caddy). */
  peerHeader?: string | null;
  proxies: BlockList;
  nets: BlockList;
}

const inList = (list: BlockList, ip: string) => list.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

/** Alamat pelanggan isolir, atau null bila bukan dari rentang pelanggan (atau tidak diketahui). */
export function resolveIsolirCaller({ peer, peerHeader, proxies, nets }: IsolirPeerInput): string | null {
  const direct = normalizeIp(peer);
  if (!direct) return null;
  let address = direct;
  if (inList(proxies, direct)) {
    // Dari Caddy: pakai alamat asli dari header; header rusak/tiada = tidak dikenal (bukan fallback ke Caddy)
    const fromHeader = normalizeIp(peerHeader);
    if (!fromHeader) return null;
    address = fromHeader;
  }
  return inList(nets, address) ? address : null;
}
