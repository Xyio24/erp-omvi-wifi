import { describe, expect, it } from "vitest";
import {
  DRY_RUN_ID_PREFIX,
  DryRunExecutor,
  isTransientRouterError,
  kickPppSessions,
  MikrotikApi,
  runMikrotik,
  runPppAction,
  syncPppSecret,
  disablePppSecret,
} from "../src";
import type { RouterOsSimulator } from "../src/testing";
import { connectTo, startSimulator } from "./helpers";

async function setup() {
  const sim = await startSimulator();
  sim.addProfile({ name: "PAKET-10M", rateLimit: "10M/10M" });
  sim.addProfile({ name: "PAKET-20M", rateLimit: "20M/20M" });
  sim.addProfile({ name: "ISOLIR", rateLimit: "512k/512k" });
  sim.addSecret({ name: "PLG-001", password: "sandi-lama", profile: "PAKET-10M", comment: "PLG-001" });
  const client = await connectTo(sim, { commandTimeoutMs: 300 });
  return { sim, client, api: new MikrotikApi(client) };
}

/** Perintah tulis yang diterima simulator (tanpa login/print). */
function writes(sim: RouterOsSimulator): string[] {
  return sim
    .commands()
    .map((w) => w[0] ?? "")
    .filter((path) => !path.endsWith("/print") && path !== "/login" && path !== "/quit");
}

describe("syncPppSecret", () => {
  it("secret belum ada -> dibuat (service pppoe, komentar = ID pelanggan)", async () => {
    const { sim, api } = await setup();
    const result = await syncPppSecret(api, { username: "PLG-002", password: "sandi-baru", profile: "PAKET-20M", comment: "PLG-002" });
    expect(result).toMatchObject({ status: "created", previousProfile: null, sessionsRemoved: 0, dryRun: false });
    expect(result.detail).toBe("Secret 'PLG-002' dibuat dengan profil 'PAKET-20M'.");
    expect(sim.secret("PLG-002")).toMatchObject({ password: "sandi-baru", profile: "PAKET-20M", service: "pppoe", comment: "PLG-002", disabled: "false" });
  });

  it("ganti paket: profil diperbarui & sesi diputus agar kecepatan baru berlaku", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await syncPppSecret(api, { username: "PLG-001", password: "sandi-lama", profile: "PAKET-20M", comment: "PLG-001" });
    expect(result).toMatchObject({ status: "updated", previousProfile: "PAKET-10M", sessionReset: true, sessionsRemoved: 1 });
    expect(result.detail).toContain("profil 'PAKET-10M' -> 'PAKET-20M'");
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-20M");
    expect(sim.sessions()).toHaveLength(0);
  });

  it("ganti password saja: sesi TIDAK diputus", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await syncPppSecret(api, { username: "PLG-001", password: "sandi-baru", profile: "PAKET-10M" });
    expect(result).toMatchObject({ status: "updated", sessionReset: false, sessionsRemoved: 0 });
    expect(result.detail).toContain("password disamakan dengan ERP");
    expect(sim.secret("PLG-001")?.password).toBe("sandi-baru");
    expect(sim.sessions()).toHaveLength(1);
    expect(writes(sim)).toEqual(["/ppp/secret/set"]);
  });

  it("password tidak diketahui ERP: secret lama tetap dengan password router", async () => {
    const { sim, api } = await setup();
    const result = await syncPppSecret(api, { username: "PLG-001", password: null, profile: "PAKET-10M" });
    expect(result.status).toBe("updated");
    expect(result.detail).toContain("password tidak diubah");
    expect(sim.secret("PLG-001")?.password).toBe("sandi-lama");
  });

  it("secret baru tanpa password -> failed missing_password, tidak ada perintah tulis", async () => {
    const { sim, api } = await setup();
    const result = await syncPppSecret(api, { username: "PLG-003", password: null, profile: "PAKET-10M" });
    expect(result).toMatchObject({ status: "failed", failedStep: "create", errorCode: "missing_password" });
    expect(writes(sim)).toEqual([]);
  });

  it("layanan ditangguhkan: secret dinonaktifkan & sesi diputus", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await syncPppSecret(api, { username: "PLG-001", password: null, profile: "PAKET-10M", disabled: true });
    expect(result).toMatchObject({ status: "updated", sessionReset: true, sessionsRemoved: 1 });
    expect(result.detail).toContain("dinonaktifkan");
    expect(sim.secret("PLG-001")?.disabled).toBe("true");
  });

  it("dry-run tanpa data router: pratinjau 'add', password disamarkan", async () => {
    const dry = new DryRunExecutor();
    const result = await syncPppSecret(new MikrotikApi(dry), { username: "PLG-009", password: "sandi-rahasia-uji", profile: "PAKET-10M", comment: "PLG-009" });
    expect(result).toMatchObject({ status: "created", dryRun: true });
    expect(result.detail.startsWith("Simulasi (dry-run): ")).toBe(true);
    expect(dry.preview()).toEqual(["/ppp/secret/add =name=PLG-009 =password=*** =service=pppoe =profile=PAKET-10M =comment=PLG-009"]);
  });

  it("dry-run membaca router: pratinjau 'set' sesuai keadaan router, router tidak berubah", async () => {
    const { sim } = await setup();
    sim.connectSession("PLG-001");
    const { writes: preview, result } = await runMikrotik(sim.clientOptions(), { mode: "dry_run", readFromRouter: true }, (api) =>
      syncPppSecret(api, { username: "PLG-001", password: "sandi-baru", profile: "PAKET-20M" }),
    );
    expect(result).toMatchObject({ status: "updated", previousProfile: "PAKET-10M", dryRun: true });
    expect(preview[0]).toMatch(/^\/ppp\/secret\/set =\.id=\*[0-9A-F]+ =password=\*\*\* =service=pppoe =profile=PAKET-20M =disabled=no$/);
    expect(preview[1]).toMatch(/^\/ppp\/active\/remove =\.id=\*[0-9A-F]+$/);
    expect(sim.secret("PLG-001")).toMatchObject({ profile: "PAKET-10M", password: "sandi-lama" });
    expect(sim.sessions()).toHaveLength(1);
    expect(writes(sim)).toEqual([]);
  });

  it("koneksi putus -> failed dengan errorCode yang bisa dicoba ulang", async () => {
    const { sim, client, api } = await setup();
    sim.dropConnections();
    await client.closed;
    const result = await syncPppSecret(api, { username: "PLG-001", password: "x-uji", profile: "PAKET-10M" });
    expect(result).toMatchObject({ status: "failed", failedStep: "lookup", errorCode: "disconnected" });
    expect(isTransientRouterError(result.errorCode)).toBe(true);
  });
});

describe("disablePppSecret", () => {
  it("nonaktifkan + putus sesi; kedua kali tetap aman (idempoten)", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const first = await disablePppSecret(api, "PLG-001");
    expect(first).toMatchObject({ status: "ok", alreadyDisabled: false, sessionsRemoved: 1 });
    expect(sim.secret("PLG-001")?.disabled).toBe("true");
    const again = await disablePppSecret(api, "PLG-001");
    expect(again).toMatchObject({ status: "ok", alreadyDisabled: true, sessionsRemoved: 0 });
    expect(again.detail).toContain("sudah nonaktif");
  });

  it("secret tidak ada -> not_found", async () => {
    const { api } = await setup();
    expect(await disablePppSecret(api, "PLG-404")).toMatchObject({ status: "not_found" });
  });

  it("dry-run: pratinjau set disabled + remove sesi", async () => {
    const dry = new DryRunExecutor();
    await disablePppSecret(new MikrotikApi(dry), "PLG-001");
    expect(dry.preview()).toEqual([`/ppp/secret/set =.id=${DRY_RUN_ID_PREFIX}1 =disabled=yes`, `/ppp/active/remove =.id=${DRY_RUN_ID_PREFIX}2`]);
  });
});

describe("kickPppSessions & runPppAction", () => {
  it("putus sesi aktif saja; secret tidak berubah", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await kickPppSessions(api, "PLG-001");
    expect(result).toMatchObject({ status: "ok", sessionsRemoved: 1 });
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect((await kickPppSessions(api, "PLG-001")).detail).toBe("Tidak ada sesi aktif 'PLG-001' di router.");
  });

  it("runPppAction meneruskan ke isolir/buka isolir/sinkron/nonaktif/putus sesi", async () => {
    const { sim, api } = await setup();
    expect(await runPppAction(api, "isolate", { username: "PLG-001", profile: "ISOLIR" })).toMatchObject({ kind: "isolate", status: "ok" });
    expect(sim.secret("PLG-001")?.profile).toBe("ISOLIR");
    expect(await runPppAction(api, "restore", { username: "PLG-001", profile: "PAKET-10M" })).toMatchObject({ status: "ok" });
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect(await runPppAction(api, "sync_secret", { username: "PLG-005", profile: "PAKET-10M", password: "sandi-uji" })).toMatchObject({ status: "ok" });
    expect(sim.secret("PLG-005")).toBeTruthy();
    expect(await runPppAction(api, "disable_secret", { username: "PLG-005" })).toMatchObject({ status: "ok" });
    expect(await runPppAction(api, "kick_session", { username: "PLG-005" })).toMatchObject({ status: "ok", sessionsRemoved: 0 });
    expect(await runPppAction(api, "isolate", { username: "PLG-404", profile: "ISOLIR" })).toMatchObject({ status: "not_found" });
  });

  it("isTransientRouterError hanya untuk error koneksi", () => {
    for (const code of ["connection_failed", "timeout", "disconnected", "fatal"] as const) expect(isTransientRouterError(code)).toBe(true);
    for (const code of ["auth_failed", "tls_failed", "trap", "invalid_argument", "missing_password", undefined] as const) {
      expect(isTransientRouterError(code)).toBe(false);
    }
  });
});
