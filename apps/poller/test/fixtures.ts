/**
 * Data uji fiktif di database <db>_poller_test: OLT & PON, router, pelanggan "Pelanggan Contoh",
 * layanan dengan pon_port + onu_index / username PPPoE. Semua perangkat menunjuk ke 127.0.0.1.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createSecretBox, eq, inArray, type Db } from "@omvi/db";
import {
  customers,
  networkDevices,
  olts,
  onuOptical,
  onuStateSamples,
  packages,
  ponPorts,
  settings,
  subscriptions,
  trafficSamples,
} from "@omvi/db/schema";
import { DEFAULT_NOC_SETTINGS, type NocSettings } from "@omvi/core";

/** Kunci enkripsi acak sekali pakai (bukan kunci dari .env). */
export const testBox = createSecretBox(randomBytes(32).toString("base64"));

export async function setNocSettings(db: Db, patch: Partial<NocSettings>): Promise<void> {
  const value = { ...DEFAULT_NOC_SETTINGS, ...patch };
  await db.insert(settings).values({ key: "noc", value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

export async function makeOlt(db: Db, opts: { host: string; community: string; ports: [number, number, number][] }) {
  const [olt] = await db
    .insert(olts)
    .values({ name: `OLT-UJI-${randomUUID().slice(0, 8)}`, mgmtHost: opts.host, snmpCommunityEnc: testBox.encrypt(opts.community) })
    .returning();
  const ports = opts.ports.length
    ? await db
        .insert(ponPorts)
        .values(opts.ports.map(([shelf, slot, port]) => ({ oltId: olt!.id, shelf, slot, port, code: `${shelf}.${slot}.${port}` })))
        .returning()
    : [];
  const port = (code: string) => ports.find((p) => `${p.shelf}/${p.slot}/${p.port}` === code)!.id;
  return { olt: olt!, port };
}

export async function makeRouter(db: Db, opts: { port: number; username: string; password: string; tls?: boolean; tlsFingerprint?: string | null }) {
  const [router] = await db
    .insert(networkDevices)
    .values({
      name: `R-UJI-${randomUUID().slice(0, 8)}`,
      host: "127.0.0.1",
      apiPort: opts.port,
      apiTls: opts.tls ?? false,
      tlsFingerprint: opts.tlsFingerprint ?? null,
      username: opts.username,
      passwordEnc: testBox.encrypt(opts.password),
    })
    .returning();
  return router!;
}

let seq = 0;

export async function makeSubscription(
  db: Db,
  opts: { pppoe?: string; ponPortId?: string | null; onuIndex?: number | null; status?: "active" | "isolated" | "suspended" | "terminated" | "pending_install" },
) {
  const [pkg] = await db.select().from(packages).limit(1);
  seq += 1;
  const [customer] = await db
    .insert(customers)
    .values({ code: `UJI${Date.now()}${seq}`, name: `Pelanggan Contoh ${seq}`, phone: `0812-0000-${String(1000 + seq).slice(-4)}` })
    .returning();
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status: opts.status ?? "active",
      pppoeUsername: opts.pppoe ?? `uji-${randomUUID().slice(0, 8)}`,
      ponPortId: opts.ponPortId ?? null,
      onuIndex: opts.onuIndex ?? null,
    })
    .returning();
  return sub!;
}

/** Hapus semua data uji (time-series, layanan, pelanggan, perangkat). */
export async function cleanup(db: Db): Promise<void> {
  await db.delete(onuStateSamples);
  await db.delete(onuOptical);
  await db.delete(trafficSamples);
  const subs = await db.select({ id: subscriptions.id, customerId: subscriptions.customerId }).from(subscriptions);
  if (subs.length) {
    await db.delete(subscriptions).where(inArray(subscriptions.id, subs.map((s) => s.id)));
    await db.delete(customers).where(inArray(customers.id, subs.map((s) => s.customerId)));
  }
  await db.delete(ponPorts);
  await db.delete(olts);
  await db.delete(networkDevices);
  await db.delete(settings).where(eq(settings.key, "noc"));
}
