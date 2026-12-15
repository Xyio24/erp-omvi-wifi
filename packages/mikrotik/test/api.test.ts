import { describe, expect, it } from "vitest";
import {
  MikrotikApi,
  pppoeInterfaceName,
  RouterOsArgumentError,
  RouterOsDisconnectedError,
  RouterOsSafetyError,
  RouterOsTrapError,
  withRouterOs,
} from "../src";
import type { RouterOsSimulator } from "../src/testing";
import { connectTo, settle, startSimulator, waitFor } from "./helpers";

async function setup(): Promise<{ sim: RouterOsSimulator; api: MikrotikApi }> {
  const sim = await startSimulator();
  sim.addProfile({ name: "PAKET-10M", rateLimit: "10M/10M", remoteAddress: "pool-pelanggan" });
  sim.addProfile({ name: "ISOLIR", rateLimit: "512k/512k", comment: "Pelanggan menunggak" });
  const client = await connectTo(sim);
  return { sim, api: new MikrotikApi(client) };
}

describe("pppSecret", () => {
  it("add -> get -> list (password tidak pernah diminta dari router)", async () => {
    const { sim, api } = await setup();
    expect(api.dryRun).toBe(false);
    const id = await api.pppSecret.add({
      name: "PLG-001",
      password: "sandi-uji-001",
      profile: "PAKET-10M",
      comment: "Pelanggan Contoh",
    });
    expect(id).toMatch(/^\*[0-9A-F]+$/);
    expect(sim.secret("PLG-001")).toMatchObject({ password: "sandi-uji-001", service: "pppoe", profile: "PAKET-10M" });

    const secret = await api.pppSecret.get("PLG-001");
    expect(secret).toEqual({
      id,
      name: "PLG-001",
      service: "pppoe",
      profile: "PAKET-10M",
      localAddress: null,
      remoteAddress: null,
      callerId: null,
      disabled: false,
      comment: "Pelanggan Contoh",
      lastLoggedOut: null,
      lastCallerId: null,
      lastDisconnectReason: null,
    });
    expect(JSON.stringify(secret)).not.toContain("sandi-uji-001");

    const list = await api.pppSecret.list();
    expect(list.map((s) => s.name)).toEqual(["PLG-001"]);
    for (const words of sim.commands("/ppp/secret/print")) {
      const proplist = words.find((w) => w.startsWith("=.proplist="));
      expect(proplist).toBeDefined();
      expect(proplist).not.toContain("password");
    }
  });

  it("get nama yang tidak ada -> null", async () => {
    const { api } = await setup();
    expect(await api.pppSecret.get("TIDAK-ADA")).toBeNull();
  });

  it("add nama ganda / profil tidak ada -> RouterOsTrapError", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-002", profile: "PAKET-10M" });
    const duplicate = await settle(api.pppSecret.add({ name: "PLG-002", password: "x", profile: "PAKET-10M" }));
    expect(duplicate).toBeInstanceOf(RouterOsTrapError);
    const noProfile = await settle(api.pppSecret.add({ name: "PLG-003", password: "x", profile: "TIDAK-ADA" }));
    expect((noProfile as RouterOsTrapError).trapMessage).toContain("profile");
  });

  it("validasi input sebelum dikirim", async () => {
    const { sim, api } = await setup();
    const before = sim.received.length;
    expect(await settle(api.pppSecret.add({ name: " ", password: "x", profile: "PAKET-10M" }))).toBeInstanceOf(
      RouterOsArgumentError,
    );
    expect(await settle(api.pppSecret.add({ name: "PLG-004", password: "x", profile: "" }))).toBeInstanceOf(RouterOsArgumentError);
    expect(
      await settle(api.pppSecret.add({ name: "PLG-004", password: undefined as unknown as string, profile: "PAKET-10M" })),
    ).toBeInstanceOf(RouterOsArgumentError);
    expect(await settle(api.pppSecret.get(""))).toBeInstanceOf(RouterOsArgumentError);
    expect(await settle(api.pppSecret.setById("*1", {}))).toBeInstanceOf(RouterOsArgumentError);
    expect(sim.received.length).toBe(before);
  });

  it("set (berdasarkan nama) & setById; false bila tidak ada", async () => {
    const { sim, api } = await setup();
    const id = sim.addSecret({ name: "PLG-005", profile: "PAKET-10M" });
    expect(await api.pppSecret.set("PLG-005", { profile: "ISOLIR", comment: "Isolir uji" })).toBe(true);
    expect(sim.secret("PLG-005")).toMatchObject({ profile: "ISOLIR", comment: "Isolir uji" });

    await api.pppSecret.setById(id, { password: "sandi-baru-uji", comment: "" });
    expect(sim.secret("PLG-005")).toMatchObject({ password: "sandi-baru-uji", comment: "" });

    expect(await api.pppSecret.set("TIDAK-ADA", { profile: "ISOLIR" })).toBe(false);
  });

  it("setById menolak .id daftar (koma) atau bukan .id", async () => {
    const { sim, api } = await setup();
    const a = sim.addSecret({ name: "PLG-006" });
    const b = sim.addSecret({ name: "PLG-007" });
    for (const bad of [`${a},${b}`, "PLG-006", "", "*1 *2"]) {
      expect(await settle(api.pppSecret.setById(bad, { disabled: true }))).toBeInstanceOf(RouterOsArgumentError);
    }
    expect(sim.secret("PLG-006")?.disabled).toBe("false");
    expect(sim.secret("PLG-007")?.disabled).toBe("false");
  });

  it("ganti nama dan ubah alamat secret ditolak lapisan pengaman (router tidak berubah)", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-008" });
    expect(await settle(api.pppSecret.set("PLG-008", { name: "PLG-008B" }))).toBeInstanceOf(RouterOsSafetyError);
    expect(await settle(api.pppSecret.set("PLG-008", { remoteAddress: "192.0.2.21" }))).toBeInstanceOf(RouterOsSafetyError);
    expect(await settle(api.pppSecret.add({ name: "PLG-008C", password: "x-uji", profile: "PAKET-10M", localAddress: "192.0.2.1" }))).toBeInstanceOf(RouterOsSafetyError);
    expect(sim.secret("PLG-008")).toBeDefined();
    expect(sim.secret("PLG-008B")).toBeUndefined();
    expect(sim.secret("PLG-008C")).toBeUndefined();
    expect(sim.secret("PLG-008")?.["remote-address"]).toBeUndefined();
  });

  it("disable / enable (secret tidak pernah dihapus)", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-009" });
    expect(await api.pppSecret.disable("PLG-009")).toBe(true);
    expect((await api.pppSecret.get("PLG-009"))?.disabled).toBe(true);
    expect(await api.pppSecret.enable("PLG-009")).toBe(true);
    expect(sim.secret("PLG-009")?.disabled).toBe("false");
    expect(sim.secret("PLG-009")).toBeDefined();
    expect(await api.pppSecret.enable("TIDAK-ADA")).toBe(false);
    expect(await api.pppSecret.disable("TIDAK-ADA")).toBe(false);
  });

  it("nama berisi koma tidak pernah mengenai beberapa secret (bukan =numbers=)", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-010" });
    sim.addSecret({ name: "PLG-011" });
    expect(await api.pppSecret.disable("PLG-010,PLG-011")).toBe(false);
    expect(await api.pppSecret.disable("PLG-010,PLG-011")).toBe(false);
    expect(sim.items("/ppp/secret").map((s) => [s.name, s.disabled])).toEqual([
      ["PLG-010", "false"],
      ["PLG-011", "false"],
    ]);
    expect(sim.commands().some((w) => w.includes("=numbers=PLG-010,PLG-011"))).toBe(false);
  });

  it("upsert: buat bila belum ada, perbarui bila sudah ada", async () => {
    const { sim, api } = await setup();
    const created = await api.pppSecret.upsert({ name: "PLG-012", password: "sandi-1", profile: "PAKET-10M" });
    expect(created.created).toBe(true);
    const updated = await api.pppSecret.upsert({ name: "PLG-012", password: "sandi-2", profile: "ISOLIR", comment: "baru" });
    expect(updated).toEqual({ id: created.id, created: false });
    expect(sim.secret("PLG-012")).toMatchObject({ password: "sandi-2", profile: "ISOLIR", comment: "baru", service: "pppoe" });
    expect(sim.items("/ppp/secret")).toHaveLength(1);
  });
});

describe("pppActive & pppProfile", () => {
  it("list & findByName", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-020", profile: "PAKET-10M" });
    sim.addSecret({ name: "PLG-021", profile: "PAKET-10M" });
    sim.connectSession("PLG-020", { address: "192.0.2.50", uptime: "1h2m3s" });
    sim.connectSession("PLG-021");

    const sessions = await api.pppActive.list();
    expect(sessions.map((s) => s.name)).toEqual(["PLG-020", "PLG-021"]);
    const [first] = await api.pppActive.findByName("PLG-020");
    expect(first).toMatchObject({ name: "PLG-020", service: "pppoe", address: "192.0.2.50", uptime: "1h2m3s" });
    expect(first?.uptimeSeconds).toBe(3_723);
    expect(first?.radius).toBe(false);
    expect(await api.pppActive.findByName("TIDAK-ADA")).toEqual([]);
  });

  it("removeByName memutus semua sesi milik nama itu saja", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-022" });
    sim.addSecret({ name: "PLG-023" });
    sim.connectSession("PLG-022");
    sim.connectSession("PLG-022");
    sim.connectSession("PLG-023");

    expect(await api.pppActive.removeByName("PLG-022")).toBe(2);
    expect(sim.sessions().map((s) => s.name)).toEqual(["PLG-023"]);
    expect(sim.items("/interface").map((i) => i.name)).toEqual(["ether1", "<pppoe-PLG-023>"]);
    expect(await api.pppActive.removeByName("PLG-022")).toBe(0);
  });

  it("removeByName: sesi yang keburu hilang ('no such item') tidak dianggap error", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-024" });
    sim.connectSession("PLG-024");
    sim.failNext("/ppp/active/remove", "no such item");
    expect(await api.pppActive.removeByName("PLG-024")).toBe(0);

    sim.failNext("/ppp/active/remove", "simulated failure");
    expect(await settle(api.pppActive.removeByName("PLG-024"))).toBeInstanceOf(RouterOsTrapError);
  });

  it("pppProfile.list", async () => {
    const { api } = await setup();
    const profiles = await api.pppProfile.list();
    expect(profiles.map((p) => [p.name, p.isDefault])).toEqual([
      ["default", true],
      ["default-encryption", true],
      ["PAKET-10M", false],
      ["ISOLIR", false],
    ]);
    expect(profiles[2]).toMatchObject({ rateLimit: "10M/10M", remoteAddress: "pool-pelanggan", onlyOne: "default" });
    expect(profiles[3]?.comment).toBe("Pelanggan menunggak");
  });
});

describe("interface & system (NOC)", () => {
  it("list & stats", async () => {
    const { sim, api } = await setup();
    sim.addInterface({ name: "sfp-uplink", type: "ether", comment: "Uplink uji" });
    sim.updateInterface("sfp-uplink", { "rx-byte": "123456789", "tx-byte": "987654321", "rx-error": "2" });

    const list = await api.interfaces.list();
    expect(list.map((i) => i.name)).toEqual(["ether1", "sfp-uplink"]);
    const stats = await api.interfaces.stats("sfp-uplink");
    expect(stats).toMatchObject({
      name: "sfp-uplink",
      type: "ether",
      running: true,
      disabled: false,
      comment: "Uplink uji",
      rxBytes: 123_456_789,
      txBytes: 987_654_321,
      rxErrors: 2,
      txErrors: 0,
    });
    expect(await api.interfaces.stats("TIDAK-ADA")).toBeNull();
  });

  it("monitorTrafficOnce: rx/tx bps & pps, termasuk interface PPPoE pelanggan", async () => {
    const { sim, api } = await setup();
    sim.setTraffic("ether1", { rxBps: 250_000_000, txBps: 40_000_000, rxPps: 21_000, txPps: 9_000 });
    expect(await api.interfaces.monitorTrafficOnce("ether1")).toEqual({
      name: "ether1",
      rxBps: 250_000_000,
      txBps: 40_000_000,
      rxPps: 21_000,
      txPps: 9_000,
    });
    const sent = sim.commands("/interface/monitor-traffic")[0] ?? [];
    expect(sent).toContain("=once=");
    expect(sent).toContain("=interface=ether1");

    sim.addSecret({ name: "PLG-030" });
    sim.connectSession("PLG-030");
    const iface = pppoeInterfaceName("PLG-030");
    expect(iface).toBe("<pppoe-PLG-030>");
    sim.setTraffic(iface, { rxBps: 1_000_000, txBps: 9_500_000 });
    expect(await api.interfaces.monitorTrafficOnce(iface)).toMatchObject({ rxBps: 1_000_000, txBps: 9_500_000, rxPps: 0 });
  });

  it("monitorTrafficOnce: koma ditolak, interface tidak ada -> trap", async () => {
    const { api } = await setup();
    expect(await settle(api.interfaces.monitorTrafficOnce("ether1,ether2"))).toBeInstanceOf(RouterOsArgumentError);
    expect(await settle(api.interfaces.monitorTrafficOnce(""))).toBeInstanceOf(RouterOsArgumentError);
    expect(await settle(api.interfaces.monitorTrafficOnce("TIDAK-ADA"))).toBeInstanceOf(RouterOsTrapError);
  });

  it("system resource (cpu, uptime, versi) & identity", async () => {
    const { sim, api } = await setup();
    sim.setResource({ "cpu-load": "42", uptime: "2d3h", version: "7.18.2 (stable)" });
    sim.setIdentity("RTR-UJI");
    const resource = await api.system.resource();
    expect(resource).toMatchObject({
      cpuLoad: 42,
      cpuCount: 4,
      uptime: "2d3h",
      uptimeSeconds: 2 * 86_400 + 3 * 3_600,
      version: "7.18.2 (stable)",
      boardName: "OMVI Simulator",
      totalMemory: 1024 * 1024 * 1024,
    });
    expect(await api.system.identity()).toBe("RTR-UJI");
  });
});

describe("hotspotUser", () => {
  it("add / list / get / disable", async () => {
    const { sim, api } = await setup();
    const id = await api.hotspotUser.add({
      name: "VCR-0001",
      password: "1234",
      profile: "default",
      limitUptime: "3h",
      limitBytesTotal: 1_073_741_824,
      comment: "omvi-v:HV-2612-001",
    });
    expect(id).toMatch(/^\*/);
    const users = await api.hotspotUser.list();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id,
      name: "VCR-0001",
      server: "all",
      profile: "default",
      limitUptime: "3h",
      limitBytesTotal: 1_073_741_824,
      disabled: false,
      comment: "omvi-v:HV-2612-001",
    });
    expect(Object.keys(users[0] ?? {})).not.toContain("password");
    expect(sim.commands("/ip/hotspot/user/print")[0]?.find((w) => w.startsWith("=.proplist="))).not.toContain("password");
    expect((await api.hotspotUser.get("VCR-0001"))?.id).toBe(id);
    expect(await api.hotspotUser.get("TIDAK-ADA")).toBeNull();

    expect(await settle(api.hotspotUser.add({ name: "VCR-0001", comment: "omvi-v:HV-2612-001" }))).toBeInstanceOf(RouterOsTrapError);
    expect(await settle(api.hotspotUser.add({ name: "VCR-0002", limitBytesTotal: -1, comment: "omvi-v:HV-2612-001" }))).toBeInstanceOf(RouterOsArgumentError);

    expect(await api.hotspotUser.disable("VCR-0001")).toBe(true);
    expect(await api.hotspotUser.disable("TIDAK-ADA")).toBe(false);
    expect(sim.items("/ip/hotspot/user")).toHaveLength(1);
    expect((await api.hotspotUser.get("VCR-0001"))?.disabled).toBe(true);
    expect(sim.commands().some((w) => w[0] === "/ip/hotspot/user/remove")).toBe(false);

    expect(await api.hotspotUser.remove("VCR-0001")).toBe(true);
    expect(await api.hotspotUser.remove("VCR-0001")).toBe(false);
    expect(sim.items("/ip/hotspot/user")).toHaveLength(0);
  });

  it("nama unik per server: nama ganda tanpa server ditolak, dengan server tepat sasaran", async () => {
    const { sim, api } = await setup();
    const site1 = sim.addHotspotUser({ name: "VCR-0001", server: "hotspot1" });
    const site2 = sim.addHotspotUser({ name: "VCR-0001", server: "hotspot2" });
    // Simulator mengikuti RouterOS: nama yang sama di server yang sama tetap ditolak.
    expect(await settle(api.hotspotUser.add({ name: "VCR-0001", server: "hotspot1", comment: "omvi-v:HV-2612-001" }))).toBeInstanceOf(RouterOsTrapError);

    expect(await settle(api.hotspotUser.get("VCR-0001"))).toBeInstanceOf(RouterOsArgumentError);
    expect(await settle(api.hotspotUser.disable("VCR-0001"))).toBeInstanceOf(RouterOsArgumentError);
    expect(sim.items("/ip/hotspot/user")).toHaveLength(2);

    expect(await api.hotspotUser.get("VCR-0001", "hotspot2")).toMatchObject({ id: site2, server: "hotspot2" });
    expect(await api.hotspotUser.get("VCR-0001", "hotspot3")).toBeNull();
    expect(await api.hotspotUser.disable("VCR-0001", "hotspot2")).toBe(true);
    expect(sim.items("/ip/hotspot/user").map((u) => [u[".id"], u.server, u.disabled])).toEqual([
      [site1, "hotspot1", "false"],
      [site2, "hotspot2", "true"],
    ]);

    // Server hotspot1 tidak tersentuh oleh aksi di hotspot2
    expect((await api.hotspotUser.get("VCR-0001", "hotspot1"))?.disabled).toBe(false);
  });
});

describe("withRouterOs", () => {
  it("membuka koneksi, menjalankan fungsi, lalu menutup koneksi", async () => {
    const sim = await startSimulator();
    const identity = await withRouterOs(sim.clientOptions(), (api) => api.system.identity());
    expect(identity).toBe("MikroTik");
    await waitFor(() => sim.connectionCount === 0);
    expect(sim.commands("/quit")).toHaveLength(1);
  });

  it("koneksi tetap ditutup bila fungsi gagal; error diteruskan", async () => {
    const sim = await startSimulator();
    const error = await settle(
      withRouterOs(sim.clientOptions(), async (api) => {
        await api.system.identity();
        throw new Error("gagal di tengah");
      }),
    );
    expect((error as Error).message).toBe("gagal di tengah");
    await waitFor(() => sim.connectionCount === 0);
  });

  it("perintah setelah koneksi putus -> RouterOsDisconnectedError", async () => {
    const sim = await startSimulator();
    const error = await settle(
      withRouterOs(sim.clientOptions(), async (api) => {
        sim.dropConnections();
        await api.executor.execute({ command: "/system/identity/print" }).catch(() => undefined);
        return api.system.identity();
      }),
    );
    expect(error).toBeInstanceOf(RouterOsDisconnectedError);
  });
});
