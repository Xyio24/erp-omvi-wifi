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
    if (host === "::" || host === "::0") return "Alamat :: tidak boleh dipakai sebagai alamat perangkat";
    if (/^fe[89ab][0-9a-f]:/.test(host)) return "Alamat link-local IPv6 (fe80::/10) tidak boleh dipakai sebagai alamat perangkat";
    if (/^ff[0-9a-f]{2}:/.test(host)) return "Alamat multicast IPv6 tidak boleh dipakai sebagai alamat perangkat";
    // IPv4 yang dipetakan ke IPv6 (::ffff:169.254.169.254) harus diperiksa sebagai IPv4-nya
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
    if (mapped) return deviceHostIssue(mapped[1]!);
    return null;
  }

  if (BLOCKED_HOSTNAMES.has(host.replace(/\.$/, ""))) return "Nama host metadata cloud tidak boleh dipakai sebagai alamat perangkat";
  return null;
}
