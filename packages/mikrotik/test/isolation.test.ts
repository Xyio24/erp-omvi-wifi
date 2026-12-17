import { describe, expect, it } from "vitest";
import { MikrotikApi, type ProfileChangeResult, type RouterOsClient } from "../src";
import type { RouterOsSimulator, RouterOsSimulatorOptions } from "../src/testing";
import { connectTo, startSimulator } from "./helpers";

interface Setup {
  sim: RouterOsSimulator;
  client: RouterOsClient;
  api: MikrotikApi;
}

/**
 * Batas waktu perintah sengaja longgar: saat mesin sibuk, event loop bisa macet ratusan milidetik dan batas pendek
 * memutus perintah yang sebenarnya sehat. Hanya tes yang memang menguji timeout memakai batas pendek.
 */
async function setup(options: RouterOsSimulatorOptions = { autoReconnect: true }, commandTimeoutMs = 15_000): Promise<Setup> {
  const sim = await startSimulator(options);
  sim.addProfile({ name: "PAKET-10M", rateLimit: "10M/10M" });
  sim.addProfile({ name: "PAKET-20M", rateLimit: "20M/20M" });
  sim.addProfile({ name: "ISOLIR", rateLimit: "512k/512k" });
  sim.addSecret({ name: "PLG-001", password: "sandi-uji", profile: "PAKET-10M", comment: "Pelanggan Contoh" });
  const client = await connectTo(sim, { commandTimeoutMs });
  return { sim, client, api: new MikrotikApi(client) };
}

/** Perintah tulis yang diterima simulator (tanpa login/print). */
function writes(sim: RouterOsSimulator): string[] {
  return sim
    .commands()
    .map((w) => w[0] ?? "")
    .filter((path) => !path.endsWith("/print") && path !== "/login");
}

describe("isolate", () => {
  it("set profil isolir lalu putus sesi: pelanggan dial ulang dengan profil isolir", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001", { address: "192.0.2.31" });
    expect(sim.sessions()).toMatchObject([{ name: "PLG-001", profile: "PAKET-10M" }]);

    const result = await api.isolate("PLG-001", "ISOLIR");
    expect(result).toEqual<ProfileChangeResult>({
      action: "isolate",
      status: "ok",
      username: "PLG-001",
      profile: "ISOLIR",
      previousProfile: "PAKET-10M",
      alreadyApplied: false,
      sessionsRemoved: 1,
      dryRun: false,
      detail:
        "Secret 'PLG-001' dipindah ke profil isolir 'ISOLIR' (sebelumnya 'PAKET-10M'); " +
        "1 sesi aktif diputus agar tersambung ulang dengan profil baru.",
    });
    expect(sim.secret("PLG-001")?.profile).toBe("ISOLIR");
    // Modem tersambung ulang (autoReconnect) dan kini memakai profil isolir.
    expect(sim.sessions()).toMatchObject([{ name: "PLG-001", profile: "ISOLIR", address: "192.0.2.31" }]);
    // Urutan: set profil DULU, baru putus sesi.
    expect(writes(sim)).toEqual(["/ppp/secret/set", "/ppp/active/remove"]);
  });

  it("tanpa sesi aktif: profil tetap diganti, sessionsRemoved = 0", async () => {
    const { sim, api } = await setup();
    const result = await api.isolate("PLG-001", "ISOLIR");
    expect(result.status).toBe("ok");
    expect(result.sessionsRemoved).toBe(0);
    expect(result.detail).toContain("tidak ada sesi aktif");
    expect(sim.secret("PLG-001")?.profile).toBe("ISOLIR");
  });

  it("sudah terisolir: profil tidak di-set ulang, sesi tetap diputus", async () => {
    const { sim, api } = await setup();
    await api.isolate("PLG-001", "ISOLIR");
    sim.connectSession("PLG-001");
    const before = sim.commands("/ppp/secret/set").length;

    const again = await api.isolate("PLG-001", "ISOLIR");
    expect(again).toMatchObject({ status: "ok", alreadyApplied: true, previousProfile: "ISOLIR", sessionsRemoved: 1 });
    expect(again.detail).toContain("sudah memakai profil isolir 'ISOLIR'");
    expect(sim.commands("/ppp/secret/set").length).toBe(before);
  });

  it("secret tidak ada -> not_found, tidak ada perintah tulis", async () => {
    const { sim, api } = await setup();
    const result = await api.isolate("PLG-999", "ISOLIR");
    expect(result).toMatchObject({ status: "not_found", username: "PLG-999", sessionsRemoved: 0, dryRun: false });
    expect(result.detail).toBe("Secret PPPoE 'PLG-999' tidak ditemukan di router");
    expect(writes(sim)).toEqual([]);
  });

  it("nama berisi koma/filter tidak mengenai secret lain", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-002", profile: "PAKET-10M" });
    for (const name of ["PLG-001,PLG-002", "PLG-001 ?name=PLG-002", "*1"]) {
      expect((await api.isolate(name, "ISOLIR")).status).toBe("not_found");
    }
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect(sim.secret("PLG-002")?.profile).toBe("PAKET-10M");
    expect(writes(sim)).toEqual([]);
  });

  it("profil isolir tidak ada di router -> failed di langkah set_profile, secret tidak berubah", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await api.isolate("PLG-001", "PROFIL-SALAH");
    expect(result).toMatchObject({
      status: "failed",
      failedStep: "set_profile",
      errorCode: "trap",
      previousProfile: "PAKET-10M",
      sessionsRemoved: 0,
    });
    expect(result.detail).toContain("Gagal mengganti profil secret 'PLG-001' ke 'PROFIL-SALAH'");
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect(sim.sessions()).toHaveLength(1);
  });

  it("gagal memutus sesi -> failed di remove_session; profil sudah berganti", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    sim.failNext("/ppp/active/remove", "simulated failure");
    const result = await api.isolate("PLG-001", "ISOLIR");
    expect(result).toMatchObject({ status: "failed", failedStep: "remove_session", errorCode: "trap" });
    expect(result.detail).toContain("sudah 'ISOLIR', tetapi sesi aktif gagal diputus");
    expect(sim.secret("PLG-001")?.profile).toBe("ISOLIR");

    // Percobaan ulang menyelesaikan langkah yang tertinggal.
    const retry = await api.isolate("PLG-001", "ISOLIR");
    expect(retry).toMatchObject({ status: "ok", alreadyApplied: true, sessionsRemoved: 1 });
  });

  it("router tidak membalas -> failed dengan errorCode timeout (tidak melempar)", async () => {
    const { sim, api } = await setup({ autoReconnect: true }, 300);
    sim.hang("/ppp/secret/print");
    const result = await api.isolate("PLG-001", "ISOLIR");
    expect(result).toMatchObject({ status: "failed", failedStep: "lookup", errorCode: "timeout" });
    expect(result.detail).toContain("Gagal membaca secret 'PLG-001' dari router");
  });

  it("koneksi putus -> failed dengan errorCode disconnected", async () => {
    const { sim, client, api } = await setup();
    sim.dropConnections();
    await client.closed;
    const result = await api.isolate("PLG-001", "ISOLIR");
    expect(result).toMatchObject({ status: "failed", failedStep: "lookup", errorCode: "disconnected" });
  });

  it("username/profil kosong -> failed invalid_argument tanpa menghubungi router", async () => {
    const { sim, api } = await setup();
    const before = sim.received.length;
    for (const [user, profile] of [
      ["", "ISOLIR"],
      ["PLG-001", " "],
    ] as const) {
      expect(await api.isolate(user, profile)).toMatchObject({ status: "failed", errorCode: "invalid_argument" });
    }
    expect(sim.received.length).toBe(before);
  });

  it("karakter kontrol pada nama -> failed invalid_argument (tidak dikirim)", async () => {
    const { sim, api } = await setup();
    const before = sim.received.length;
    const result = await api.isolate("PLG-001\n", "ISOLIR");
    expect(result).toMatchObject({ status: "failed", failedStep: "lookup", errorCode: "invalid_argument" });
    expect(sim.received.length).toBe(before);
  });
});

describe("restore", () => {
  it("kembalikan profil paket lalu putus sesi agar tersambung ulang", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    await api.isolate("PLG-001", "ISOLIR");
    expect(sim.sessions()[0]?.profile).toBe("ISOLIR");

    const result = await api.restore("PLG-001", "PAKET-10M");
    expect(result).toMatchObject({
      action: "restore",
      status: "ok",
      profile: "PAKET-10M",
      previousProfile: "ISOLIR",
      alreadyApplied: false,
      sessionsRemoved: 1,
    });
    expect(result.detail).toBe(
      "Secret 'PLG-001' dikembalikan ke profil 'PAKET-10M' (sebelumnya 'ISOLIR'); " +
        "1 sesi aktif diputus agar tersambung ulang dengan profil baru.",
    );
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect(sim.sessions()).toMatchObject([{ name: "PLG-001", profile: "PAKET-10M" }]);
  });

  it("restore ke paket lain (ganti paket saat buka isolir)", async () => {
    const { sim, api } = await setup();
    await api.isolate("PLG-001", "ISOLIR");
    const result = await api.restore("PLG-001", "PAKET-20M");
    expect(result.status).toBe("ok");
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-20M");
  });

  it("restore secret yang tidak ada -> not_found", async () => {
    const { api } = await setup();
    expect(await api.restore("PLG-404", "PAKET-10M")).toMatchObject({ action: "restore", status: "not_found" });
  });
});
