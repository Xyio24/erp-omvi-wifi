import { describe, expect, it } from "vitest";
import {
  addVouchers,
  DryRunExecutor,
  listVoucherUsers,
  MikrotikApi,
  readVoucherUsage,
  retireVoucher,
  verifyVouchers,
  type VoucherSpec,
} from "../src";
import type { RouterOsSimulator } from "../src/testing";
import { connectTo, startSimulator } from "./helpers";

async function setup() {
  const sim = await startSimulator();
  // User milik pihak lain di router: tidak boleh disentuh ERP
  sim.addHotspotUser({ name: "TAMU-LAMA", password: "x", profile: "default", comment: "tamu hotel" });
  sim.addHotspotUser({ name: "ABCD2345", password: "x", profile: "default", comment: "dibuat manual" });
  const client = await connectTo(sim, { commandTimeoutMs: 15_000 }) // longgar: batas pendek memutus perintah sehat saat mesin sibuk;
  return { sim, api: new MikrotikApi(client) };
}

const spec = (name: string, extra: Partial<VoucherSpec> = {}): VoucherSpec => ({
  name,
  password: name,
  profile: "default",
  server: null,
  limitUptime: "3h",
  limitBytesTotal: null,
  comment: "omvi-v:HV-2612-001",
  ...extra,
});

function writes(sim: RouterOsSimulator): string[] {
  return sim
    .commands()
    .map((w) => w[0] ?? "")
    .filter((path) => !path.endsWith("/print") && path !== "/login" && path !== "/quit");
}

describe("kirim voucher", () => {
  it("menambah voucher bertanda omvi-v: dan memverifikasi hasilnya", async () => {
    const { sim, api } = await setup();
    const specs = [spec("VCH22222"), spec("VCH33333", { limitBytesTotal: 500 * 1024 * 1024 })];
    const items = await addVouchers(api, specs, await listVoucherUsers(api));
    expect(items.map((i) => i.status)).toEqual(["added", "added"]);
    const verified = await verifyVouchers(api, specs);
    expect([...verified].sort()).toEqual(["VCH22222", "VCH33333"]);
    const stored = sim.items("/ip/hotspot/user").find((u) => u.name === "VCH33333");
    expect(stored).toMatchObject({ comment: "omvi-v:HV-2612-001", "limit-uptime": "3h", "limit-bytes-total": String(500 * 1024 * 1024), password: "VCH33333" });
  });

  it("dijalankan ulang aman: voucher yang sudah ada dilaporkan exists, tanpa tulis ganda", async () => {
    const { sim, api } = await setup();
    const specs = [spec("VCH22222")];
    await addVouchers(api, specs, await listVoucherUsers(api));
    const before = writes(sim).length;
    const again = await addVouchers(api, specs, await listVoucherUsers(api));
    expect(again[0]).toMatchObject({ status: "exists", verified: true });
    expect(writes(sim)).toHaveLength(before);
    expect(sim.items("/ip/hotspot/user").filter((u) => u.name === "VCH22222")).toHaveLength(1);
  });

  it("nama yang dipakai user non-ERP dilaporkan conflict dan user itu tidak disentuh", async () => {
    const { sim, api } = await setup();
    const items = await addVouchers(api, [spec("ABCD2345"), spec("TAMU-LAMA")], await api.hotspotUser.list());
    expect(items.map((i) => i.status)).toEqual(["conflict", "conflict"]);
    expect(items[0]!.detail).toContain("non-ERP");
    expect(writes(sim)).toEqual([]);
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "ABCD2345")).toMatchObject({ comment: "dibuat manual", password: "x" });
  });

  it("user ERP dengan isi berbeda (batas lain) dilaporkan conflict, tidak ditimpa", async () => {
    const { sim, api } = await setup();
    await addVouchers(api, [spec("VCH22222")], []);
    const items = await addVouchers(api, [spec("VCH22222", { limitUptime: "1d" })], await listVoucherUsers(api));
    expect(items[0]!.status).toBe("conflict");
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "VCH22222")?.["limit-uptime"]).toBe("3h");
  });

  it("dry-run: hanya mencatat rencana perintah (nama user tidak tertulis ke router)", async () => {
    const dry = new DryRunExecutor();
    const api = new MikrotikApi(dry);
    const items = await addVouchers(api, [spec("VCH22222"), spec("VCH33333")], await listVoucherUsers(api));
    expect(items.every((i) => i.status === "added" && !i.verified)).toBe(true);
    expect(dry.preview().map((l) => l.split(" ")[0])).toEqual(["/ip/hotspot/user/add", "/ip/hotspot/user/add"]);
    expect(dry.preview()[0]).toContain("=comment=omvi-v:HV-2612-001");
    expect(dry.preview()[0]).toContain("=password=***");
  });
});

describe("tarik voucher", () => {
  it("belum terjual & belum dipakai: dihapus; terjual: dinonaktifkan; user non-ERP tidak disentuh", async () => {
    const { sim, api } = await setup();
    sim.addHotspotUser({ name: "VCH11111", comment: "omvi-v:HV-2612-001" });
    sim.addHotspotUser({ name: "VCH22222", comment: "omvi-v:HV-2612-001" });
    sim.addHotspotUser({ name: "VCH33333", comment: "omvi-v:HV-2612-001", uptime: "20m", bytesIn: 1000, bytesOut: 5000 });

    const removed = await retireVoucher(api, { name: "VCH11111", server: null, unsold: true });
    expect(removed).toMatchObject({ status: "removed", verified: true });

    const disabledSold = await retireVoucher(api, { name: "VCH22222", server: null, unsold: false });
    expect(disabledSold).toMatchObject({ status: "disabled", verified: true });

    // belum terjual tetapi sudah dipakai (bocor): tidak dihapus, hanya dinonaktifkan
    const disabledUsed = await retireVoucher(api, { name: "VCH33333", server: null, unsold: true });
    expect(disabledUsed.status).toBe("disabled");

    const foreign = await retireVoucher(api, { name: "ABCD2345", server: null, unsold: true });
    expect(foreign.status).toBe("not_managed");
    const foreign2 = await retireVoucher(api, { name: "TAMU-LAMA", server: null, unsold: false });
    expect(foreign2.status).toBe("not_managed");

    const missing = await retireVoucher(api, { name: "TIDAKADA", server: null, unsold: true });
    expect(missing).toMatchObject({ status: "not_found", verified: true });

    const left = sim.items("/ip/hotspot/user").map((u) => [u.name, u.disabled]);
    expect(left).toEqual(
      expect.arrayContaining([
        ["TAMU-LAMA", "false"],
        ["ABCD2345", "false"],
        ["VCH22222", "true"],
        ["VCH33333", "true"],
      ]),
    );
    expect(left.find(([n]) => n === "VCH11111")).toBeUndefined();
    // Hanya satu remove, dan hanya untuk user ERP
    expect(sim.commands("/ip/hotspot/user/remove")).toHaveLength(1);
  });

  it("menarik dua kali aman (sudah nonaktif -> unchanged)", async () => {
    const { api, sim } = await setup();
    sim.addHotspotUser({ name: "VCH22222", comment: "omvi-v:HV-2612-001", uptime: "5m", bytesIn: 1 });
    expect((await retireVoucher(api, { name: "VCH22222", server: null, unsold: false })).status).toBe("disabled");
    expect((await retireVoucher(api, { name: "VCH22222", server: null, unsold: false })).status).toBe("unchanged");
  });

  it("server sama nama dilindungi: hanya server yang disebut yang disentuh", async () => {
    const { api, sim } = await setup();
    sim.addHotspotUser({ name: "VCH22222", server: "hs1", comment: "omvi-v:HV-2612-001" });
    sim.addHotspotUser({ name: "VCH22222", server: "hs2", comment: "tamu" });
    expect((await retireVoucher(api, { name: "VCH22222", server: "hs2", unsold: true })).status).toBe("not_managed");
    expect((await retireVoucher(api, { name: "VCH22222", server: "hs1", unsold: true })).status).toBe("removed");
    expect(sim.items("/ip/hotspot/user").filter((u) => u.name === "VCH22222").map((u) => u.server)).toEqual(["hs2"]);
  });

  it("dry-run (data sintetis): hanya dicatat, tidak pernah tulis ke router", async () => {
    const dry = new DryRunExecutor();
    const api = new MikrotikApi(dry);
    const r = await retireVoucher(api, { name: "VCH11111", server: null, unsold: true });
    expect(r.status).toBe("removed");
    expect(r.detail).toContain("dry-run");
    expect(dry.preview().map((l) => l.split(" ")[0])).toEqual(["/ip/hotspot/user/remove"]);
  });
});

describe("pemakaian voucher", () => {
  it("hanya user bertanda ERP yang dibaca (uptime & byte)", async () => {
    const { sim, api } = await setup();
    sim.addHotspotUser({ name: "VCH11111", comment: "omvi-v:HV-2612-001", uptime: "1h30m", bytesIn: 1000, bytesOut: 2000 });
    sim.addHotspotUser({ name: "VCH22222", comment: "omvi-v:HV-2612-001" });
    const usage = await readVoucherUsage(api);
    expect(usage.map((u) => u.name).sort()).toEqual(["VCH11111", "VCH22222"]);
    expect(usage.find((u) => u.name === "VCH11111")).toMatchObject({ uptimeSec: 5400, bytes: 3000, disabled: false });
    expect(sim.commands().every((w) => w[0]!.endsWith("/print") || w[0] === "/login" || w[0] === "/quit")).toBe(true);
  });
});
