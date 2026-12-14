import { describe, expect, it } from "vitest";
import {
  DRY_RUN_ID_PREFIX,
  DryRunExecutor,
  MikrotikApi,
  RouterOsArgumentError,
  runMikrotik,
  WriteRecorder,
  type MikrotikMode,
  type RouterOsExecutor,
} from "../src";
import { connectTo, settle, startSimulator, unusedPort } from "./helpers";

describe("DryRunExecutor (data sintetis)", () => {
  it("isolir dry-run: alur lengkap tercatat, hasil ditandai dry-run", async () => {
    const dry = new DryRunExecutor();
    const api = new MikrotikApi(dry);
    expect(api.dryRun).toBe(true);

    const result = await api.isolate("PLG-001", "ISOLIR");
    expect(result).toMatchObject({ status: "ok", dryRun: true, sessionsRemoved: 1, previousProfile: null });
    expect(result.detail.startsWith("Simulasi (dry-run): ")).toBe(true);

    expect(dry.preview()).toEqual([`/ppp/secret/set =.id=${DRY_RUN_ID_PREFIX}1 =profile=ISOLIR`, `/ppp/active/remove =.id=${DRY_RUN_ID_PREFIX}2`]);
    expect(dry.recorded.map((c) => [c.command.command, c.kind, c.forwarded])).toEqual([
      ["/ppp/secret/print", "read", false],
      ["/ppp/secret/set", "write", false],
      ["/ppp/active/print", "read", false],
      ["/ppp/active/remove", "write", false],
    ]);
  });

  it("restore dry-run", async () => {
    const dry = new DryRunExecutor();
    const result = await new MikrotikApi(dry).restore("PLG-001", "PAKET-10M");
    expect(result).toMatchObject({ action: "restore", status: "ok", dryRun: true });
    expect(dry.preview()[0]).toBe(`/ppp/secret/set =.id=${DRY_RUN_ID_PREFIX}1 =profile=PAKET-10M`);
  });

  it("buat secret (aktivasi): password disamarkan di rekaman & pratinjau", async () => {
    const dry = new DryRunExecutor();
    const api = new MikrotikApi(dry);
    const id = await api.pppSecret.add({
      name: "PLG-002",
      password: "sandi-rahasia-uji",
      profile: "PAKET-10M",
      comment: "Pelanggan Contoh",
    });
    expect(id.startsWith(DRY_RUN_ID_PREFIX)).toBe(true);
    expect(dry.preview()).toEqual([
      '/ppp/secret/add =name=PLG-002 =password=*** =service=pppoe =profile=PAKET-10M =comment="Pelanggan Contoh"',
    ]);
    expect(dry.recorded[0]?.command.attrs?.password).toBe("***");
    expect(JSON.stringify(dry.recorded)).not.toContain("sandi-rahasia-uji");
  });

  it("upsert tanpa data router: pratinjau 'add', bukan 'set' pada .id sintetis", async () => {
    const dry = new DryRunExecutor();
    const result = await new MikrotikApi(dry).pppSecret.upsert({ name: "PLG-BARU", password: "sandi-uji", profile: "PAKET-10M" });
    expect(result.created).toBe(true);
    expect(result.id.startsWith(DRY_RUN_ID_PREFIX)).toBe(true);
    expect(dry.preview()).toEqual(["/ppp/secret/add =name=PLG-BARU =password=*** =service=pppoe =profile=PAKET-10M"]);
  });

  it("validasi sama dengan mode live: perintah tidak valid ditolak & tidak tercatat", async () => {
    const dry = new DryRunExecutor();
    const api = new MikrotikApi(dry);
    expect(await settle(api.pppSecret.add({ name: "PLG\n003", password: "x", profile: "PAKET-10M" }))).toBeInstanceOf(
      RouterOsArgumentError,
    );
    expect(await settle(dry.execute({ command: "/ppp/secret/set", attrs: { "na me": "x" } }))).toBeInstanceOf(RouterOsArgumentError);
    expect(dry.recorded).toEqual([]);
  });

  it("baca tanpa data: list kosong, resource/identity kosong, traffic nol", async () => {
    const dry = new DryRunExecutor();
    const api = new MikrotikApi(dry);
    expect(await api.pppSecret.list()).toEqual([]);
    expect(await api.pppActive.list()).toEqual([]);
    expect(await api.system.resource()).toMatchObject({ cpuLoad: null, uptime: null, version: null });
    expect(await api.system.identity()).toBe("");
    expect(await api.interfaces.monitorTrafficOnce("ether1")).toEqual({ name: "ether1", rxBps: 0, txBps: 0, rxPps: 0, txPps: 0 });
    expect(dry.preview()).toEqual([]);
    expect(dry.recorded.every((c) => c.kind === "read")).toBe(true);
  });

  it("hotspot & enable/disable/remove juga hanya dicatat", async () => {
    const dry = new DryRunExecutor();
    const api = new MikrotikApi(dry);
    await api.hotspotUser.add({ name: "VCR-0001", password: "1234", limitUptime: "3h" });
    await api.hotspotUser.remove("VCR-0001");
    expect(await api.hotspotUser.remove("VCR-0002", "hotspot1")).toBe(true);
    expect(dry.recorded.at(-2)?.command.where).toEqual({ name: "VCR-0002", server: "hotspot1" });
    await api.pppSecret.disable("PLG-004");
    await api.pppSecret.enable("PLG-004");
    await api.pppSecret.remove("PLG-004");
    expect(dry.preview().map((line) => line.split(" ")[0])).toEqual([
      "/ip/hotspot/user/add",
      "/ip/hotspot/user/remove",
      "/ip/hotspot/user/remove",
      "/ppp/secret/disable",
      "/ppp/secret/enable",
      "/ppp/secret/remove",
    ]);
    expect(dry.preview()[0]).toContain("=password=***");
  });

  it("clear() mengosongkan rekaman", async () => {
    const dry = new DryRunExecutor();
    await new MikrotikApi(dry).isolate("PLG-001", "ISOLIR");
    dry.clear();
    expect(dry.recorded).toEqual([]);
    expect(dry.preview()).toEqual([]);
  });
});

describe("DryRunExecutor dengan baca dari router (pratinjau akurat)", () => {
  async function setup() {
    const sim = await startSimulator();
    sim.addProfile({ name: "PAKET-10M" });
    sim.addProfile({ name: "ISOLIR" });
    const secretId = sim.addSecret({ name: "PLG-001", profile: "PAKET-10M" });
    const sessionId = sim.connectSession("PLG-001");
    const client = await connectTo(sim);
    return { sim, client, secretId, sessionId };
  }

  it("baca diteruskan ke router; tulis TIDAK PERNAH dikirim", async () => {
    const { sim, client, secretId, sessionId } = await setup();
    const dry = new DryRunExecutor({ reads: client });
    const result = await new MikrotikApi(dry).isolate("PLG-001", "ISOLIR");

    expect(result).toMatchObject({ status: "ok", dryRun: true, previousProfile: "PAKET-10M", sessionsRemoved: 1 });
    expect(result.detail).toContain("(sebelumnya 'PAKET-10M')");
    // Pratinjau memakai .id asli dari router.
    expect(dry.preview()).toEqual([`/ppp/secret/set =.id=${secretId} =profile=ISOLIR`, `/ppp/active/remove =.id=${sessionId}`]);
    expect(dry.recorded.filter((c) => c.forwarded).map((c) => c.command.command)).toEqual([
      "/ppp/secret/print",
      "/ppp/active/print",
    ]);

    // Router tidak berubah sama sekali.
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect(sim.sessions()).toHaveLength(1);
    const sentPaths = sim.commands().map((w) => w[0]);
    expect(sentPaths.filter((p) => p !== "/login" && !p?.endsWith("/print"))).toEqual([]);
  });

  it("upsert memakai keadaan router: 'set' dengan .id asli bila ada, 'add' bila belum", async () => {
    const { sim, client, secretId } = await setup();
    const dry = new DryRunExecutor({ reads: client });
    const api = new MikrotikApi(dry);
    expect(await api.pppSecret.upsert({ name: "PLG-001", password: "sandi-uji", profile: "PAKET-10M" })).toEqual({
      id: secretId,
      created: false,
    });
    const created = await api.pppSecret.upsert({ name: "PLG-002", password: "sandi-uji", profile: "PAKET-10M" });
    expect(created.created).toBe(true);
    expect(dry.preview()).toEqual([
      `/ppp/secret/set =.id=${secretId} =password=*** =service=pppoe =profile=PAKET-10M`,
      "/ppp/secret/add =name=PLG-002 =password=*** =service=pppoe =profile=PAKET-10M",
    ]);
    expect(sim.items("/ppp/secret").map((s) => s.name)).toEqual(["PLG-001"]);
  });

  it("pratinjau mendeteksi secret yang tidak ada", async () => {
    const { client } = await setup();
    const dry = new DryRunExecutor({ reads: client });
    const result = await new MikrotikApi(dry).isolate("PLG-404", "ISOLIR");
    expect(result.status).toBe("not_found");
    expect(dry.preview()).toEqual([]);
  });

  it("perintah tulis tidak diteruskan walau `reads` adalah koneksi live", async () => {
    const calls: string[] = [];
    const spy: RouterOsExecutor = {
      mode: "live",
      async execute(command) {
        calls.push(command.command);
        return { records: [], done: {} };
      },
    };
    const dry = new DryRunExecutor({ reads: spy });
    const api = new MikrotikApi(dry);
    await api.pppSecret.add({ name: "PLG-005", password: "x", profile: "PAKET-10M" });
    await dry.execute({ command: "/system/reboot" });
    await dry.execute({ command: "/ppp/secret/print", attrs: { file: "ekspor" } });
    await dry.execute({ command: "/interface/monitor-traffic", attrs: { interface: "ether1" } });
    expect(calls).toEqual([]);
    expect(dry.recorded.map((c) => c.kind)).toEqual(["write", "write", "write", "write"]);
  });
});

describe("runMikrotik: dry-run adalah bawaan", () => {
  async function setup() {
    const sim = await startSimulator();
    sim.addProfile({ name: "PAKET-10M" });
    sim.addProfile({ name: "ISOLIR" });
    const secretId = sim.addSecret({ name: "PLG-001", password: "sandi-uji", profile: "PAKET-10M" });
    sim.connectSession("PLG-001");
    return { sim, secretId };
  }

  it("tanpa mode: dry-run tanpa koneksi sama sekali", async () => {
    // Port tertutup: bila ada upaya koneksi, pemanggilan ini akan gagal.
    const connection = { host: "127.0.0.1", port: await unusedPort(), tls: false, username: "api-uji", password: "x" };
    const run = await runMikrotik(connection, {}, (api) => api.isolate("PLG-001", "ISOLIR"));
    expect(run.mode).toBe("dry_run");
    expect(run.result).toMatchObject({ status: "ok", dryRun: true });
    expect(run.writes).toEqual([`/ppp/secret/set =.id=${DRY_RUN_ID_PREFIX}1 =profile=ISOLIR`, `/ppp/active/remove =.id=${DRY_RUN_ID_PREFIX}2`]);
  });

  it("dry-run + readFromRouter: pratinjau dengan .id asli, router tidak berubah, koneksi ditutup", async () => {
    const { sim, secretId } = await setup();
    const run = await runMikrotik(sim.clientOptions(), { readFromRouter: true }, (api) => api.isolate("PLG-001", "ISOLIR"));
    expect(run.mode).toBe("dry_run");
    expect(run.result).toMatchObject({ status: "ok", dryRun: true, previousProfile: "PAKET-10M" });
    expect(run.writes[0]).toBe(`/ppp/secret/set =.id=${secretId} =profile=ISOLIR`);
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect(sim.sessions()).toHaveLength(1);
    expect(sim.commands("/quit")).toHaveLength(1);
  });

  it("live: perintah dikirim & dicatat (password disamarkan)", async () => {
    const { sim, secretId } = await setup();
    const run = await runMikrotik(sim.clientOptions(), { mode: "live" }, async (api) => {
      await api.pppSecret.set("PLG-001", { password: "sandi-baru-uji" });
      return api.isolate("PLG-001", "ISOLIR");
    });
    expect(run.mode).toBe("live");
    expect(run.result).toMatchObject({ status: "ok", dryRun: false, sessionsRemoved: 1 });
    expect(sim.secret("PLG-001")).toMatchObject({ profile: "ISOLIR", password: "sandi-baru-uji" });
    expect(run.writes).toEqual([
      `/ppp/secret/set =.id=${secretId} =password=***`,
      `/ppp/secret/set =.id=${secretId} =profile=ISOLIR`,
      expect.stringMatching(/^\/ppp\/active\/remove =\.id=\*[0-9A-F]+$/),
    ]);
    expect(run.writes.join("\n")).not.toContain("sandi-baru-uji");
  });

  it("mode tidak dikenal ditolak", async () => {
    const connection = { host: "127.0.0.1", tls: false, username: "api-uji", password: "x" };
    const error = await settle(runMikrotik(connection, { mode: "langsung" as MikrotikMode }, async () => 1));
    expect(error).toBeInstanceOf(RouterOsArgumentError);
  });

  it("WriteRecorder meneruskan semua perintah, hanya mencatat yang tulis", async () => {
    const calls: string[] = [];
    const inner: RouterOsExecutor = {
      mode: "live",
      async execute(command) {
        calls.push(command.command);
        return { records: [], done: {} };
      },
    };
    const recorder = new WriteRecorder(inner);
    expect(recorder.mode).toBe("live");
    await recorder.execute({ command: "/ppp/secret/print" });
    await recorder.execute({ command: "/ppp/secret/add", attrs: { name: "PLG-009", password: "rahasia" } });
    expect(calls).toEqual(["/ppp/secret/print", "/ppp/secret/add"]);
    expect(recorder.writes).toEqual(["/ppp/secret/add =name=PLG-009 =password=***"]);
  });
});
