/**
 * Aturan alamat perangkat jaringan yang diisi admin (host router MikroTik, IP manajemen OLT, alamat NBI GenieACS).
 * Server (API/worker/poller) menyambung ke alamat ini, jadi alamat yang tidak mungkin menjadi perangkat
 * ditolak supaya form ini tidak bisa dipakai memindai atau menyentuh layanan lain (SSRF): alamat link-local
 * (169.254.0.0/16 termasuk endpoint metadata cloud), "unspecified" (0.0.0.0, ::), multicast/broadcast, dan nama
 * host metadata cloud. Loopback & jaringan privat tetap boleh (perangkat di LAN, dan simulator di tes).
 */

export function ipv4Octets(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
}

/** Uraikan IPv6 ke 8 kelompok 16-bit (mendukung "::", ekor IPv4 bertitik, dan zone "%eth0"), atau null bila tidak valid. */
function parseIpv6(input: string): number[] | null {
  let host = input.replace(/%.*$/, "");
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
  if (tail) {
    const o = ipv4Octets(tail[1]!);
    if (!o) return null;
    host = host.slice(0, -tail[1]!.length) + ((o[0]! << 8) | o[1]!).toString(16) + ":" + ((o[2]! << 8) | o[3]!).toString(16);
  }
  const halves = host.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = toGroups(halves[0]!);
  const rest = halves.length === 2 ? toGroups(halves[1]!) : [];
  if (!head || !rest) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - rest.length;
  if (fill < 1) return null;
  return [...head, ...new Array<number>(fill).fill(0), ...rest];
}

/** IPv4 yang tertanam di IPv6 (mapped ::ffff:0:0/96, SIIT ::ffff:0:0:0/96, NAT64 64:ff9b::/96, kompatibel ::/96), atau null. */
function embeddedIpv4(g: number[]): string | null {
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const mapped = zero(0, 5) && g[5] === 0xffff;
  const siit = zero(0, 4) && g[4] === 0xffff && g[5] === 0;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6);
  const compat = zero(0, 6) && !(g[6] === 0 && g[7]! <= 1); // ::1 (loopback) tetap boleh
  if (!mapped && !siit && !nat64 && !compat) return null;
  return `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
}

/** Nama host layanan metadata cloud yang tidak pernah menjadi perangkat jaringan. */
const BLOCKED_HOSTNAMES = new Set(["metadata", "metadata.google.internal", "instance-data", "instance-data.ec2.internal", "metadata.azure.com"]);

/** Alasan alamat ditolak, atau null bila boleh. `host` tanpa skema/port/path (IPv6 tanpa kurung siku). */
export function deviceHostIssue(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return "Alamat perangkat kosong";

  const v4 = ipv4Octets(host);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    if (a === 0) return "Alamat 0.x.x.x tidak boleh dipakai sebagai alamat perangkat";
    if (a === 169 && b === 254) return "Alamat link-local (169.254.x.x, termasuk endpoint metadata cloud) tidak boleh dipakai sebagai alamat perangkat";
    if (a >= 224) return "Alamat multicast/broadcast tidak boleh dipakai sebagai alamat perangkat";
    return null;
  }

  if (host.includes(":")) {
    const groups = parseIpv6(host);
    if (!groups) return "Alamat IPv6 tidak valid";
    if (groups.every((g) => g === 0)) return "Alamat :: tidak boleh dipakai sebagai alamat perangkat";
    if ((groups[0]! & 0xffc0) === 0xfe80) return "Alamat link-local IPv6 (fe80::/10) tidak boleh dipakai sebagai alamat perangkat";
    if (groups[0]! >> 8 === 0xff) return "Alamat multicast IPv6 tidak boleh dipakai sebagai alamat perangkat";
    // IPv4 yang disisipkan ke IPv6 (::ffff:a9fe:a9fe, ::ffff:169.254.169.254, ::169.254.169.254, 64:ff9b::a9fe:a9fe,
    // ::ffff:0:a9fe:a9fe) diperiksa sebagai IPv4-nya, apa pun bentuk penulisannya (dotted atau heksadesimal, panjang atau pendek).
    const embedded = embeddedIpv4(groups);
    if (embedded) return deviceHostIssue(embedded);
    return null;
  }

  if (BLOCKED_HOSTNAMES.has(host.replace(/\.$/, ""))) return "Nama host metadata cloud tidak boleh dipakai sebagai alamat perangkat";
  return null;
}
