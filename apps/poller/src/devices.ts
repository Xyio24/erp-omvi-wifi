/**
 * Daftar perangkat yang di-poll, dibaca dari database:
 * - OLT dengan alamat manajemen (mgmtHost) dan SNMP community (terenkripsi);
 * - router MikroTik aktif (network_devices) dengan username & password API (terenkripsi).
 * Kredensial dibuka dengan kunci yang sama dengan API dan didaftarkan ke redactor supaya tidak
 * pernah muncul di log maupun status perangkat.
 */
import type { NocDeviceKind } from "@omvi/core";
import { and, asc, eq, inArray, type Db, type SecretBox } from "@omvi/db";
import { networkDevices, olts, ponPorts } from "@omvi/db/schema";
import type { RouterOsConnectOptions } from "@omvi/mikrotik";
import type { SecretRedactor } from "./log";

export const DEFAULT_SNMP_PORT = 161;

export interface PonPortRef {
  id: string;
  shelf: number;
  slot: number;
  port: number;
}

export interface OltTarget {
  kind: "olt";
  id: string;
  name: string;
  model: string;
  host: string;
  port: number;
  community: string;
  ponPorts: PonPortRef[];
}

export interface RouterTarget {
  kind: "router";
  id: string;
  name: string;
  connection: RouterOsConnectOptions;
}

/** Perangkat yang terdaftar tetapi tidak bisa di-poll (konfigurasi belum lengkap). */
export interface DeviceProblem {
  kind: NocDeviceKind;
  id: string;
  name: string;
  message: string;
}

export interface DeviceInventory {
  olts: OltTarget[];
  routers: RouterTarget[];
  problems: DeviceProblem[];
}

/**
 * "host", "host:port", "[ipv6]" atau "[ipv6]:port" -> { host, port }. null bila tidak valid
 * (spasi, karakter kontrol, port di luar 1-65535).
 */
export function parseHostPort(input: string, defaultPort: number): { host: string; port: number } | null {
  const s = input.trim();
  if (s === "" || /[\s\u0000-\u001f/\\@]/.test(s)) return null;
  let host = s;
  let portText: string | undefined;
  const v6 = /^\[([0-9a-fA-F:.]+)\](?::(\d+))?$/.exec(s);
  if (v6) {
    host = v6[1]!;
    portText = v6[2];
  } else if ((s.match(/:/g) ?? []).length === 1) {
    [host, portText] = s.split(":") as [string, string];
  } else if (s.includes(":")) {
    return null; // IPv6 tanpa kurung siku: ambigu dengan host:port
  }
  if (host === "") return null;
  if (portText === undefined) return { host, port: defaultPort };
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  return port >= 1 && port <= 65_535 ? { host, port } : null;
}

export interface LoadDevicesOptions {
  /** Hanya perangkat dengan id/nama ini (mode poll sekali). */
  oltFilter?: string;
  routerFilter?: string;
}

const matches = (filter: string | undefined, row: { id: string; name: string }) =>
  filter === undefined || row.id === filter || row.name.toLowerCase() === filter.toLowerCase();

export async function loadDevices(
  db: Db,
  box: SecretBox,
  redactor: SecretRedactor,
  options: LoadDevicesOptions = {},
): Promise<DeviceInventory> {
  const inventory: DeviceInventory = { olts: [], routers: [], problems: [] };

  const oltRows = await db.select().from(olts).orderBy(asc(olts.name));
  const oltIds = oltRows.map((o) => o.id);
  const ports = oltIds.length
    ? await db
        .select({ id: ponPorts.id, oltId: ponPorts.oltId, shelf: ponPorts.shelf, slot: ponPorts.slot, port: ponPorts.port })
        .from(ponPorts)
        .where(inArray(ponPorts.oltId, oltIds))
        .orderBy(asc(ponPorts.shelf), asc(ponPorts.slot), asc(ponPorts.port))
    : [];

  for (const o of oltRows) {
    if (!matches(options.oltFilter, o)) continue;
    // OLT tanpa alamat manajemen / community memang belum disiapkan untuk NOC: dilewati diam-diam
    if (!o.mgmtHost || !o.snmpCommunityEnc) continue;
    const problem = (message: string) => inventory.problems.push({ kind: "olt", id: o.id, name: o.name, message });
    if ((o.snmpVersion ?? "2c") !== "2c") {
      problem("SNMP v3 belum didukung poller; gunakan v2c");
      continue;
    }
    const address = parseHostPort(o.mgmtHost, DEFAULT_SNMP_PORT);
    if (!address) {
      problem("Alamat manajemen OLT tidak valid");
      continue;
    }
    let community: string;
    try {
      community = box.decrypt(o.snmpCommunityEnc);
    } catch {
      problem("SNMP community tidak bisa dibuka (kunci enkripsi berbeda?)");
      continue;
    }
    redactor.add(community);
    inventory.olts.push({
      kind: "olt",
      id: o.id,
      name: o.name,
      model: o.model,
      host: address.host,
      port: address.port,
      community,
      ponPorts: ports.filter((p) => p.oltId === o.id).map(({ oltId: _o, ...p }) => p),
    });
  }

  const routerRows = await db
    .select()
    .from(networkDevices)
    .where(and(eq(networkDevices.active, true), eq(networkDevices.kind, "mikrotik")))
    .orderBy(asc(networkDevices.name));
  for (const r of routerRows) {
    if (!matches(options.routerFilter, r)) continue;
    const problem = (message: string) => inventory.problems.push({ kind: "router", id: r.id, name: r.name, message });
    if (!r.username || !r.passwordEnc) {
      problem("Username/password API router belum diisi");
      continue;
    }
    const address = parseHostPort(r.host, r.apiPort);
    if (!address || address.port !== r.apiPort) {
      // Port API diatur lewat kolom apiPort, bukan di host
      problem("Alamat router tidak valid");
      continue;
    }
    let password: string;
    try {
      password = box.decrypt(r.passwordEnc);
    } catch {
      problem("Password API router tidak bisa dibuka (kunci enkripsi berbeda?)");
      continue;
    }
    redactor.add(password);
    inventory.routers.push({
      kind: "router",
      id: r.id,
      name: r.name,
      connection: {
        host: address.host,
        port: r.apiPort,
        // TLS (api-ssl) diverifikasi dengan CA standar. Sertifikat self-signed butuh pin sidik jari,
        // yang belum ada kolomnya di network_devices: router seperti itu akan gagal TLS (aman).
        tls: r.apiTls,
        username: r.username,
        password,
      },
    });
  }

  return inventory;
}
