/**
 * Poller memin sidik jari TLS router self-signed (keputusan owner #66), sama seperti API dan worker:
 * network_devices.tls_fingerprint -> opsi fingerprint256. Router, sertifikat, dan kunci semuanya fiktif
 * dan dibuat saat tes berjalan di 127.0.0.1.
 */
import { createDb } from "@omvi/db";
import { createTestCertificate, RouterOsSimulator, SIMULATOR_DEFAULT_USER } from "@omvi/mikrotik/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDevices, routerTls } from "../src/devices";
import { SecretRedactor } from "../src/log";
import { readRouter } from "../src/router";
import { cleanup, makeRouter, testBox } from "./fixtures";

const { db, pool } = createDb({ max: 3, applicationName: "omvi-poller-router-tls-test" });
const cert = createTestCertificate();
let sim: RouterOsSimulator | undefined;

beforeEach(async () => {
  await cleanup(db);
});
afterEach(async () => {
  await sim?.close();
  sim = undefined;
  await cleanup(db);
});
afterAll(async () => {
  await pool.end();
});

const readOptions = { connectTimeoutMs: 3000, commandTimeoutMs: 3000 };

async function routerTarget(tlsFingerprint: string | null, tls = true) {
  sim = await RouterOsSimulator.start({ tls: { key: cert.key, cert: cert.cert } });
  const router = await makeRouter(db, { port: sim.port, username: SIMULATOR_DEFAULT_USER.name, password: SIMULATOR_DEFAULT_USER.password, tls, tlsFingerprint });
  const inventory = await loadDevices(db, testBox, new SecretRedactor());
  return inventory.routers.find((r) => r.id === router.id)!;
}

describe("pin sidik jari TLS router di poller", () => {
  it("routerTls: mati, CA standar, atau pin sidik jari", () => {
    expect(routerTls({ apiTls: false, tlsFingerprint: null })).toBe(false);
    expect(routerTls({ apiTls: false, tlsFingerprint: "AA:BB" })).toBe(false);
    expect(routerTls({ apiTls: true, tlsFingerprint: null })).toBe(true);
    expect(routerTls({ apiTls: true, tlsFingerprint: "AA:BB" })).toEqual({ fingerprint256: "AA:BB" });
  });

  it("loadDevices meneruskan tls_fingerprint sebagai fingerprint256", async () => {
    const target = await routerTarget(cert.fingerprint256);
    expect(target.connection.tls).toEqual({ fingerprint256: cert.fingerprint256 });
  });

  it("sertifikat self-signed dengan sidik jari yang cocok dibaca; tanpa pin atau pin salah ditolak", async () => {
    const pinned = await routerTarget(cert.fingerprint256);
    const reading = await readRouter(pinned, readOptions);
    expect(reading.health.version).toBeTruthy();

    // tanpa pin: CA standar menolak sertifikat self-signed (aman)
    await cleanup(db);
    await sim!.close();
    const unpinned = await routerTarget(null);
    expect(unpinned.connection.tls).toBe(true);
    await expect(readRouter(unpinned, readOptions)).rejects.toThrow();

    // pin salah: ditolak
    await cleanup(db);
    await sim!.close();
    const wrong = createTestCertificate().fingerprint256;
    const mismatch = await routerTarget(wrong);
    await expect(readRouter(mismatch, readOptions)).rejects.toThrow();
  });
});
