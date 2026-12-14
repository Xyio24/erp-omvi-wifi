/**
 * Uji sesi CLI terhadap simulator OLT di 127.0.0.1 (tidak pernah ke perangkat asli).
 */
import { createServer, type AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MASK, ZteCliError, renderProvisioningTemplate, showOnuStateCommand, type ProvisioningInput } from "../src";
import {
  ZteCliSession,
  ZteOlt,
  connectSsh,
  connectTelnet,
  executeCommands,
  openOltSession,
  provisionOnu,
  type CliLogEntry,
  type OltConnectionOptions,
} from "../src/client";
import {
  SIM_INVALID_INPUT,
  SIM_ONU_INDEX_USED,
  ZteOltSimulator,
  type SimulatedOnuInit,
  type ZteSimulatorOptions,
} from "../src/testing";

const PPPOE_PASSWORD = "Pppoe#Uji-777";

const SEED_ONUS: SimulatedOnuInit[] = [
  { pon: "1/1/1", onuIndex: 1, sn: "ZTEG00000001", name: "Pelanggan_Contoh", description: "TSTM-0001" },
  { pon: "1/1/1", onuIndex: 2, sn: "ZTEG00000002", phase: "LOS", onuRxDbm: null, onuTxDbm: null, oltRxDbm: null },
  {
    pon: "1/1/1",
    onuIndex: 4,
    sn: "ZTEG00000004",
    phase: "DyingGasp",
    history: [{ authpassAt: "2026-12-01 08:00:00", offlineAt: "2026-12-05 21:10:11", cause: "DyingGasp" }],
  },
  { pon: "1/1/2", onuIndex: 1, sn: "ZTEG00000011" },
];

const sims: ZteOltSimulator[] = [];

async function startSim(options: ZteSimulatorOptions = {}): Promise<ZteOltSimulator> {
  const sim = await ZteOltSimulator.start({
    onus: SEED_ONUS,
    uncfg: [
      { pon: "1/1/1", sn: "ZTEG00000101" },
      { pon: "1/1/2", sn: "ZTEG00000102" },
    ],
    ...options,
  });
  sims.push(sim);
  return sim;
}

afterEach(async () => {
  await Promise.all(sims.splice(0).map((s) => s.stop()));
});

const connOf = (sim: ZteOltSimulator, over: Partial<OltConnectionOptions> = {}): OltConnectionOptions => ({
  host: "127.0.0.1",
  port: sim.port,
  username: sim.username,
  password: sim.password,
  connectTimeoutMs: 2000,
  loginTimeoutMs: 3000,
  commandTimeoutMs: 2000,
  ...over,
});

const provisioningInput = (over: Partial<ProvisioningInput> = {}): ProvisioningInput => ({
  pon: "1.1.1",
  onuIndex: 3,
  sn: "ZTEG00000101",
  name: "Pelanggan_Contoh",
  description: "TSTM-0003",
  tcontProfile: "100M",
  pppoeVlan: 666,
  hotspotVlan: 999,
  pppoeUsername: "tstm0003",
  pppoePassword: PPPOE_PASSWORD,
  vlanProfile: "omvinet666",
  hotspotSsid: "OMVI-TSTM-0003",
  ...over,
});

async function expectCliError(promise: Promise<unknown>, code: ZteCliError["code"]): Promise<ZteCliError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ZteCliError);
    expect((err as ZteCliError).code).toBe(code);
    return err as ZteCliError;
  }
  throw new Error(`seharusnya gagal dengan ${code}`);
}

describe("sesi telnet: login & scan read-only", () => {
  it("login, mematikan paging, lalu membaca ONU baru, nomor terpakai, status, redaman, detail", async () => {
    const sim = await startSim();
    const olt = await ZteOlt.connect(connOf(sim));
    try {
      expect(olt.session.hostname).toBe("ZXAN");
      expect(olt.session.prompt).toBe("ZXAN#");
      expect(olt.session.mode).toBe("exec");
      expect(sim.commandLog[0]).toBe("terminal length 0");

      expect(await olt.unconfiguredOnus()).toEqual([
        { pon: "1/1/1", tempIndex: 1, sn: "ZTEG00000101", model: null, state: "unknown" },
        { pon: "1/1/2", tempIndex: 1, sn: "ZTEG00000102", model: null, state: "unknown" },
      ]);
      expect((await olt.unconfiguredOnus("1.1.2")).map((u) => u.sn)).toEqual(["ZTEG00000102"]);

      const configured = await olt.configuredOnus("1.1.1");
      expect(configured.map((o) => [o.onuIndex, o.sn])).toEqual([
        [1, "ZTEG00000001"],
        [2, "ZTEG00000002"],
        [4, "ZTEG00000004"],
      ]);
      expect(await olt.usedOnuIndexes("1/1/1")).toEqual([1, 2, 4]);
      expect(await olt.nextFreeOnuIndex("1.1.1")).toBe(3);
      expect(await olt.nextFreeOnuIndex("1.1.5")).toBe(1);

      const states = await olt.onuStates("1.1.1");
      expect(states.map((s) => [s.onuIndex, s.phase])).toEqual([
        [1, "working"],
        [2, "los"],
        [4, "dying_gasp"],
      ]);

      expect(await olt.onuAttenuation("1.1.1", 1)).toEqual({
        up: { oltRxDbm: -21.3, onuTxDbm: 2.1, attenuationDb: 23.4 },
        down: { oltTxDbm: 5.2, onuRxDbm: -19.5, attenuationDb: 24.7 },
      });
      expect((await olt.onuAttenuation("1.1.1", 2))?.down.onuRxDbm).toBeNull();

      const detail = await olt.onuDetail("1.1.1", 4);
      expect(detail).toMatchObject({ onuIndex: 4, sn: "ZTEG00000004", phase: "dying_gasp" });
      expect(detail.history).toEqual([{ authpassAt: "2026-12-01 08:00:00", offlineAt: "2026-12-05 21:10:11", cause: "DyingGasp" }]);
      expect((await olt.onuDetail("1.1.1", 1)).name).toBe("Pelanggan_Contoh");
    } finally {
      await olt.close();
    }
    expect(olt.session.isClosed).toBe(true);
  });

  it("tidak ada ONU baru: '%Code ... No related information' bukan error", async () => {
    const sim = await startSim({ uncfg: [] });
    const olt = await ZteOlt.connect(connOf(sim));
    try {
      expect(await olt.unconfiguredOnus()).toEqual([]);
    } finally {
      await olt.close();
    }
  });

  it("password login salah -> LOGIN_FAILED, password tidak muncul di log", async () => {
    const sim = await startSim();
    const logs: CliLogEntry[] = [];
    const err = await expectCliError(
      openOltSession(connOf(sim, { password: "sandi-salah-uji" }), { onLog: (e) => logs.push(e) }),
      "LOGIN_FAILED",
    );
    expect(err.message).toMatch(/ditolak/);
    expect(JSON.stringify(logs)).not.toContain("sandi-salah-uji");
    expect(sim.commandLog).toEqual([]);
  });

  it("login berakhir di '>' lalu masuk mode enable", async () => {
    const sim = await startSim({ enablePassword: "enable-uji" });
    const session = await openOltSession(connOf(sim, { enablePassword: "enable-uji" }));
    try {
      expect(session.prompt).toBe("ZXAN#");
      expect(session.mode).toBe("exec");
    } finally {
      await session.close();
    }
    await expectCliError(openOltSession(connOf(sim, { enablePassword: "enable-salah" })), "LOGIN_FAILED");
  });

  it("paging --More-- dijawab otomatis bila 'terminal length 0' tidak berlaku", async () => {
    const many: SimulatedOnuInit[] = Array.from({ length: 40 }, (_, i) => ({
      pon: "1/1/3",
      onuIndex: i + 1,
      sn: `ZTEG${(0x300 + i).toString(16).toUpperCase().padStart(8, "0")}`,
    }));
    const sim = await startSim({ onus: many, pageSize: 5, honorTerminalLength: false });
    const olt = await ZteOlt.connect(connOf(sim));
    try {
      const raw = await olt.session.exec("show running-config interface gpon-olt_1/1/3");
      expect(raw).not.toContain("--More--");
      expect(await olt.usedOnuIndexes("1/1/3")).toEqual(many.map((o) => o.onuIndex));
      expect(await olt.nextFreeOnuIndex("1/1/3")).toBe(41);
      expect(await olt.onuStates("1/1/3")).toHaveLength(40);
    } finally {
      await olt.close();
    }
  });

  it("paging juga ditangani saat disablePaging dimatikan", async () => {
    const sim = await startSim({ pageSize: 3 });
    const olt = await ZteOlt.connect(connOf(sim, { disablePaging: false }));
    try {
      expect(sim.commandLog).not.toContain("terminal length 0");
      expect(await olt.usedOnuIndexes("1/1/1")).toEqual([1, 2, 4]);
    } finally {
      await olt.close();
    }
  });
});

describe("sesi telnet: error, batas waktu, putus koneksi", () => {
  it("pesan error ZTE dilempar sebagai COMMAND_FAILED beserta barisnya", async () => {
    const sim = await startSim();
    const session = await openOltSession(connOf(sim));
    try {
      const err = await expectCliError(session.exec("show gpon onu salah"), "COMMAND_FAILED");
      expect(err.cliLine).toBe(SIM_INVALID_INPUT);
      expect(err.command).toBe("show gpon onu salah");
      // allowError: output dikembalikan apa adanya
      expect(await session.exec("show gpon onu salah", { allowError: true })).toContain("%Error 20200");
      // sesi tetap bisa dipakai
      expect(await session.exec("show version")).toContain("C320");
    } finally {
      await session.close();
    }
  });

  it("batas waktu per perintah, lalu sesi tetap bisa dipakai", async () => {
    const sim = await startSim({ faults: [{ match: /^show gpon onu state/, action: "hang", once: true }] });
    const olt = await ZteOlt.connect(connOf(sim));
    try {
      const started = Date.now();
      const err = await expectCliError(olt.session.exec(showOnuStateCommand("1/1/1"), { timeoutMs: 300 }), "TIMEOUT");
      expect(Date.now() - started).toBeLessThan(2000);
      expect(err.message).toMatch(/300 ms/);
      expect(await olt.usedOnuIndexes("1/1/1")).toEqual([1, 2, 4]);
    } finally {
      await olt.close();
    }
  });

  it("koneksi diputus OLT -> CONNECTION_CLOSED", async () => {
    const sim = await startSim({ faults: [{ match: /^show gpon onu state/, action: "drop" }] });
    const session = await openOltSession(connOf(sim));
    await expectCliError(session.exec(showOnuStateCommand("1/1/1")), "CONNECTION_CLOSED");
    expect(session.isClosed).toBe(true);
    await expectCliError(session.exec("show version"), "CONNECTION_CLOSED");
    await session.close();
  });

  it("permintaan konfirmasi [yes/no] dijawab 'no' dan dilaporkan gagal", async () => {
    const sim = await startSim();
    const session = await openOltSession(connOf(sim));
    try {
      const err = await expectCliError(session.exec("reboot"), "COMMAND_FAILED");
      expect(err.message).toMatch(/konfirmasi/);
      expect(await session.exec("show version")).toContain("C320");
      expect(session.isClosed).toBe(false);
    } finally {
      await session.close();
    }
  });

  it("perintah multi-baris / '?' / kosong ditolak sebelum dikirim", async () => {
    const sim = await startSim();
    const session = await openOltSession(connOf(sim));
    try {
      await expectCliError(session.exec("show version\nreboot"), "INVALID_COMMAND");
      await expectCliError(session.exec("show ?"), "INVALID_COMMAND");
      await expectCliError(session.exec("   "), "INVALID_COMMAND");
      await expectCliError(session.exec(`show ${"x".repeat(400)}`), "INVALID_COMMAND");
      expect(sim.commandLog).toEqual(["terminal length 0"]);
    } finally {
      await session.close();
    }
  });

  it("port tertutup -> CONNECT_FAILED", async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    await expectCliError(connectTelnet({ host: "127.0.0.1", port, connectTimeoutMs: 2000 }), "CONNECT_FAILED");
  });

  it("runScript dengan stopOnError false melanjutkan perintah berikutnya", async () => {
    const sim = await startSim();
    const transport = await connectTelnet({ host: "127.0.0.1", port: sim.port });
    const session = await ZteCliSession.open(transport, { username: sim.username, password: sim.password });
    try {
      const r = await session.runScript(["show version", "perintah-salah", "show version"], { stopOnError: false });
      expect(r.ok).toBe(false);
      expect(r.executed).toBe(3);
      expect(r.steps.map((s) => s.ok)).toEqual([true, false, true]);
      expect(r.failed).toMatchObject({ index: 1, lineNo: 2, command: "perintah-salah", code: "COMMAND_FAILED" });
    } finally {
      await session.close();
    }
  });
});

describe("provisioning ONU", () => {
  it("DEFAULT DRY-RUN: tidak membuka koneksi, password disamarkan", async () => {
    const sim = await startSim();
    const rendered = renderProvisioningTemplate(provisioningInput());
    const result = await provisionOnu(connOf(sim), rendered);
    expect(result.dryRun).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.steps).toEqual([]);
    expect(result.commands).toEqual(rendered.preview);
    expect(result.commands[14]).toContain(`password ${MASK}`);
    expect(JSON.stringify(result)).not.toContain(PPPOE_PASSWORD);
    expect(sim.connections).toBe(0);

    // Tanpa data koneksi pun pratinjau tetap bisa dibuat.
    expect((await executeCommands(null, ["show version"])).commands).toEqual(["show version"]);
    await expectCliError(executeCommands(null, ["show version"], { dryRun: false }), "CONNECT_FAILED");
    // Perintah tidak aman ditolak juga saat dry-run.
    await expectCliError(executeCommands(null, ["show version\nreboot"]), "INVALID_COMMAND");
  });

  it("eksekusi nyata ke simulator: ONU terdaftar & terkonfigurasi, log tanpa password", async () => {
    const sim = await startSim();
    const logs: CliLogEntry[] = [];
    const rendered = renderProvisioningTemplate(provisioningInput());
    const result = await provisionOnu(connOf(sim), rendered, { dryRun: false, onLog: (e) => logs.push(e) });

    expect(result.dryRun).toBe(false);
    expect(result.failed).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.steps).toHaveLength(21);
    expect(result.steps.every((s) => s.ok)).toBe(true);

    const onu = sim.getOnu("1/1/1", 3);
    expect(onu).toMatchObject({ sn: "ZTEG00000101", type: "ALL", name: "Pelanggan_Contoh", description: "TSTM-0003" });
    expect(onu!.config).toContain("service-port 1 vport 1 user-vlan 666 vlan 666");
    expect(onu!.config).toContain(
      `wan-ip 1 mode pppoe username tstm0003 password ${PPPOE_PASSWORD} vlan-profile omvinet666 host 1`,
    );
    expect(onu!.config).toContain("ssid ctrl wifi_0/4 name OMVI-TSTM-0003");
    expect(sim.uncfg.map((u) => u.sn)).toEqual(["ZTEG00000102"]);

    // Hasil & log tidak pernah berisi password PPPoE maupun password login OLT.
    const dump = JSON.stringify({ result, logs });
    expect(dump).not.toContain(PPPOE_PASSWORD);
    expect(dump).not.toContain(sim.password);
    expect(logs.some((l) => l.direction === "send" && l.text.includes(`password ${MASK}`))).toBe(true);

    // Sesi baru melihat ONU yang baru didaftarkan.
    const olt = await ZteOlt.connect(connOf(sim));
    try {
      expect(await olt.usedOnuIndexes("1.1.1")).toEqual([1, 2, 3, 4]);
      expect(await olt.nextFreeOnuIndex("1.1.1")).toBe(5);
      expect(await olt.unconfiguredOnus("1.1.1")).toEqual([]);
    } finally {
      await olt.close();
    }
  });

  it("gagal di tengah: berhenti di baris yang gagal, laporkan pesan OLT, kembali ke mode exec", async () => {
    const sim = await startSim();
    const rendered = renderProvisioningTemplate(provisioningInput({ onuIndex: 1 }));
    const result = await provisionOnu(connOf(sim), rendered, { dryRun: false });

    expect(result.ok).toBe(false);
    expect(result.failed).toEqual({
      index: 2,
      lineNo: 3,
      command: "onu 1 type ALL sn ZTEG00000101",
      code: "COMMAND_FAILED",
      message: `OLT menolak perintah "onu 1 type ALL sn ZTEG00000101": ${SIM_ONU_INDEX_USED}`,
      cliLine: SIM_ONU_INDEX_USED,
    });
    expect(result.steps).toHaveLength(3);
    // Setelah gagal: "end" dikirim (kembali ke exec), perintah sisanya tidak dikirim.
    const afterFail = sim.commandLog.slice(sim.commandLog.indexOf("onu 1 type ALL sn ZTEG00000101") + 1);
    expect(afterFail[0]).toBe("end");
    expect(sim.commandLog).not.toContain("interface gpon-onu_1/1/1:1");
    expect(sim.getOnu("1/1/1", 1)?.sn).toBe("ZTEG00000001");
  });

  it("prompt pon-onu-mng berisi spasi + port (sebagian firmware) tetap dikenali", async () => {
    const sim = await startSim({ onuMngPromptWithPort: true });
    const session = await openOltSession(connOf(sim, { commandTimeoutMs: 1000 }));
    try {
      await session.exec("conf t");
      expect(session.mode).toBe("config");
      await session.exec("pon-onu-mng gpon-onu_1/1/1:1");
      expect(session.prompt).toBe("ZXAN(gpon-onu-mng 1/1/1:1)#");
      expect(session.mode).toBe("gpon-onu-mng");
      await session.exec("service pppoe gemport 1 vlan 666");
      await session.exec("end");
      expect(session.mode).toBe("exec");
    } finally {
      await session.close();
    }

    // Provisioning penuh tidak berhenti (TIMEOUT) di baris pon-onu-mng.
    const rendered = renderProvisioningTemplate(provisioningInput());
    const result = await provisionOnu(connOf(sim, { commandTimeoutMs: 1000 }), rendered, { dryRun: false });
    expect(result.failed).toBeNull();
    expect(result.steps).toHaveLength(21);
    expect(sim.getOnu("1/1/1", 3)!.config).toContain("ssid ctrl wifi_0/4 name OMVI-TSTM-0003");
  });

  it("runScript yang gagal di mode konfigurasi mengembalikan sesi ke mode exec", async () => {
    const sim = await startSim();
    const session = await openOltSession(connOf(sim));
    try {
      const r = await session.runScript(["conf t", "interface gpon-olt_1/1/1", "onu 2 type ALL sn ZTEG00000101"]);
      expect(r.failed?.lineNo).toBe(3);
      expect(session.mode).toBe("exec");
      expect(session.prompt).toBe("ZXAN#");
    } finally {
      await session.close();
    }
  });
});

describe("sesi SSH (ssh2) ke simulator", () => {
  it("login SSH, pin sidik jari host key, scan", { timeout: 20_000 }, async () => {
    const sim = await startSim();
    const port = await sim.startSsh();
    const fingerprint = sim.sshHostFingerprint!;
    expect(fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);

    const transport = await connectSsh({ host: "127.0.0.1", port, username: sim.username, password: sim.password });
    expect(transport.hostFingerprint).toBe(fingerprint);
    transport.close();

    const olt = await ZteOlt.connect(connOf(sim, { protocol: "ssh", port, ssh: { hostFingerprint: fingerprint } }));
    try {
      expect(olt.session.prompt).toBe("ZXAN#");
      expect(await olt.usedOnuIndexes("1/1/1")).toEqual([1, 2, 4]);
    } finally {
      await olt.close();
    }
  });

  it("host key tidak cocok -> CONNECT_FAILED; password salah -> LOGIN_FAILED", { timeout: 20_000 }, async () => {
    const sim = await startSim();
    const port = await sim.startSsh();
    const wrongFp = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const err = await expectCliError(
      openOltSession(connOf(sim, { protocol: "ssh", port, ssh: { hostFingerprint: wrongFp } })),
      "CONNECT_FAILED",
    );
    expect(err.message).toMatch(/sidik jari|Host key/i);
    await expectCliError(openOltSession(connOf(sim, { protocol: "ssh", port, password: "sandi-salah-uji" })), "LOGIN_FAILED");
  });
});
