import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GenieAcsError, createGenieAcsClient, isGenieAcsError, type GenieAcsClient } from "../src";
import { fixtureF609Tr098, fixtureF670lTr098, fixtureF672yTr181, startFakeNbi, type FakeNbi } from "../src/testing";

let nbi: FakeNbi;
let client: GenieAcsClient;
const F609 = "00259E-F609-ZTEG00000001";

beforeAll(async () => {
  nbi = await startFakeNbi({ devices: [fixtureF609Tr098(), fixtureF670lTr098(), fixtureF672yTr181()], auth: { username: "acs-contoh", password: "sandi-contoh" } });
  client = createGenieAcsClient({ baseUrl: nbi.url, username: "acs-contoh", password: "sandi-contoh", timeoutMs: 1500 });
});
afterAll(async () => {
  await nbi.close();
});
beforeEach(() => nbi.reset());

describe("membaca perangkat", () => {
  it("daftar perangkat dengan proyeksi dan kredensial Basic", async () => {
    const list = await client.listDevices();
    expect(list.map((d) => d._id).sort()).toEqual(["00259E-F609-ZTEG00000001", "00259E-F670L-ZTEG00000002", "00259E-F672Y-ZTEG00000003"]);
    const req = nbi.requests[0]!;
    expect(req.method).toBe("GET");
    expect(req.url).toContain("/devices?");
    expect(req.url).toContain("projection=");
    expect(req.authorization).toMatch(/^Basic /);
  });

  it("filter query dikirim sebagai JSON", async () => {
    const list = await client.listDevices({ query: { "_deviceId._SerialNumber": "ZTEG00000002" } });
    expect(list).toHaveLength(1);
    expect(list[0]!._id).toBe("00259E-F670L-ZTEG00000002");
    expect(decodeURIComponent(nbi.requests[0]!.url)).toContain('"_deviceId._SerialNumber":"ZTEG00000002"');
  });

  it("getDevice mengembalikan satu dokumen atau null", async () => {
    expect((await client.getDevice(F609))?._id).toBe(F609);
    expect(await client.getDevice("tidak-ada")).toBeNull();
  });

  it("faults dan presets", async () => {
    nbi.faults = [{ _id: "f1", device: F609, channel: "default", code: "cwmp.9002", message: "Internal error", timestamp: "2026-03-01T00:00:00.000Z" }];
    nbi.presets = [{ _id: "inform", channel: "default", weight: 0, precondition: "" }];
    expect(await client.listFaults()).toEqual([{ id: "f1", device: F609, channel: "default", code: "cwmp.9002", message: "Internal error", timestamp: "2026-03-01T00:00:00.000Z" }]);
    expect(await client.listPresets()).toEqual([{ id: "inform", channel: "default", weight: 0, precondition: null }]);
  });
});

describe("tugas", () => {
  it("getParameterValues dan refreshObject tidak dianggap permintaan tulis", async () => {
    await client.getParameterValues(F609, ["InternetGatewayDevice.DeviceInfo.UpTime"]);
    await client.refreshObject(F609, "InternetGatewayDevice.LANDevice.1.Hosts");
    expect(nbi.tasks.map((t) => t.body.name)).toEqual(["getParameterValues", "refreshObject"]);
    expect(nbi.writeRequests()).toHaveLength(0);
  });

  it("reboot dan setParameterValues dikirim ke NBI dengan connection_request", async () => {
    const r = await client.reboot(F609);
    expect(r).toEqual({ status: "done", taskId: null });
    const w = await client.setParameterValues(F609, [["InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID", "Baru-Contoh", "xsd:string"]]);
    expect(w.status).toBe("done");
    expect(nbi.requests.at(-1)!.url).toContain("connection_request");
    expect(nbi.tasks.map((t) => t.body.name)).toEqual(["reboot", "setParameterValues"]);
    const doc = nbi.devices.get(F609) as Record<string, any>;
    expect(doc.InternetGatewayDevice.LANDevice["1"].WLANConfiguration["1"].SSID._value).toBe("Baru-Contoh");
  });

  it("perangkat tidak terjangkau: tugas mengantre (202) dan dapat dibatalkan", async () => {
    nbi.unreachable.add(F609);
    const r = await client.reboot(F609);
    expect(r.status).toBe("queued");
    expect(r.taskId).toBeTruthy();
    await client.deleteTask(r.taskId!);
    expect(nbi.tasks).toHaveLength(0);
  });

  it("factoryReset dan download diblokir tanpa satu pun permintaan jaringan", async () => {
    nbi.reset();
    await expect(client.factoryReset(F609)).rejects.toMatchObject({ kind: "blocked" });
    await expect(client.download(F609, { fileType: "1 Firmware Upgrade Image", fileName: "fw.bin" })).rejects.toMatchObject({ kind: "blocked" });
    expect(nbi.requests).toHaveLength(0);
  });

  it("factoryReset hanya terbuka bila dibuka eksplisit", async () => {
    const open = createGenieAcsClient({ baseUrl: nbi.url, username: "acs-contoh", password: "sandi-contoh", timeoutMs: 1500, unblock: ["factoryReset"] });
    await open.factoryReset(F609);
    expect(nbi.tasks[0]!.body.name).toBe("factoryReset");
    await expect(open.download(F609, { fileType: "x", fileName: "y" })).rejects.toMatchObject({ kind: "blocked" });
  });

  it("setParameterValues hanya untuk SSID/password WiFi (daftar putih)", async () => {
    for (const name of [
      "InternetGatewayDevice.ManagementServer.URL",
      "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Password",
      "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.Enable",
      "Device.ManagementServer.Password",
      "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID.evil",
    ]) {
      await expect(client.setParameterValues(F609, [[name, "x", "xsd:string"]])).rejects.toMatchObject({ kind: "blocked" });
    }
    // satu parameter buruk menggagalkan seluruh tugas
    await expect(
      client.setParameterValues(F609, [
        ["InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID", "ok", "xsd:string"],
        ["InternetGatewayDevice.ManagementServer.URL", "http://evil.test", "xsd:string"],
      ]),
    ).rejects.toMatchObject({ kind: "blocked" });
    expect(nbi.requests).toHaveLength(0);
    await client.setParameterValues(F609, [["Device.WiFi.AccessPoint.1.Security.KeyPassphrase", "sandi-contoh-1", "xsd:string"]]);
    expect(nbi.tasks).toHaveLength(1);
  });

  it("klien hanya-baca menolak SEMUA tugas tulis sebelum ada permintaan jaringan", async () => {
    const ro = createGenieAcsClient({ baseUrl: nbi.url, username: "acs-contoh", password: "sandi-contoh", timeoutMs: 1500, readOnly: true, unblock: ["factoryReset", "download"] });
    await expect(ro.reboot(F609)).rejects.toMatchObject({ kind: "read_only" });
    await expect(ro.setParameterValues(F609, [["InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID", "x", "xsd:string"]])).rejects.toMatchObject({ kind: "read_only" });
    await expect(ro.factoryReset(F609)).rejects.toMatchObject({ kind: "read_only" });
    await expect(ro.download(F609, { fileType: "x", fileName: "y" })).rejects.toMatchObject({ kind: "read_only" });
    await expect(ro.deleteTask("5f0000000000000000000001")).rejects.toMatchObject({ kind: "read_only" });
    expect(nbi.requests).toHaveLength(0);
    // pembacaan tetap jalan
    expect(await ro.listDevices()).toHaveLength(3);
  });

  it("ID perangkat di-URL-encode di path", async () => {
    nbi.devices.set("00259E-F609-ZTEG 0001/x", fixtureF609Tr098({ serial: "x" }));
    await expect(client.reboot("00259E-F609-ZTEG 0001/x")).resolves.toMatchObject({ status: "done" });
    expect(nbi.requests.at(-1)!.url).toContain("/devices/00259E-F609-ZTEG%200001%2Fx/tasks");
  });

  it("ID tugas tidak valid ditolak", async () => {
    await expect(client.deleteTask("../devices")).rejects.toMatchObject({ kind: "blocked" });
  });
});

describe("kegagalan", () => {
  it("kredensial salah = http 401 dengan pesan jelas", async () => {
    const bad = createGenieAcsClient({ baseUrl: nbi.url, username: "acs-contoh", password: "salah", timeoutMs: 1500 });
    const e = await bad.listDevices().catch((x: unknown) => x);
    expect(isGenieAcsError(e)).toBe(true);
    expect(e).toMatchObject({ kind: "http", status: 401 });
    expect((e as GenieAcsError).message).toMatch(/Kredensial/);
  });

  it("status 500 = http, tidak aman diulang", async () => {
    nbi.failNext(500);
    const e = (await client.listDevices().catch((x: unknown) => x)) as GenieAcsError;
    expect(e).toMatchObject({ kind: "http", status: 500, retryable: false });
  });

  it("NBI mati = unreachable (pasti belum diproses, aman diulang)", async () => {
    // port bebas yang baru ditutup (bukan port 9: fetch menolaknya sebagai "bad port")
    const free = await new Promise<number>((resolve) => {
      const srv = createServer();
      srv.listen(0, "127.0.0.1", () => {
        const { port } = srv.address() as AddressInfo;
        srv.close(() => resolve(port));
      });
    });
    const dead = createGenieAcsClient({ baseUrl: `http://127.0.0.1:${free}`, timeoutMs: 1500 });
    const e = (await dead.reboot(F609).catch((x: unknown) => x)) as GenieAcsError;
    expect(e).toMatchObject({ kind: "unreachable", retryable: true, uncertain: false });
  });

  it("tidak dijawab = timeout (hasil tidak pasti)", async () => {
    const quick = createGenieAcsClient({ baseUrl: nbi.url, username: "acs-contoh", password: "sandi-contoh", timeoutMs: 200 });
    nbi.hangNext();
    const e = (await quick.reboot(F609).catch((x: unknown) => x)) as GenieAcsError;
    expect(e).toMatchObject({ kind: "timeout", uncertain: true, retryable: false });
  });

  it("jawaban bukan daftar = invalid_response", async () => {
    const odd = createGenieAcsClient({ baseUrl: "http://x.invalid", timeoutMs: 1000 }, { fetch: (async () => new Response('{"a":1}', { status: 200 })) as unknown as typeof fetch } as never);
    await expect(odd.listDevices()).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("redirect ditolak (tidak mengikuti ke alamat lain)", async () => {
    let seen: RequestInit | undefined;
    const spy = createGenieAcsClient({ baseUrl: "http://127.0.0.1:1", timeoutMs: 500 }, {
      fetch: (async (_u: unknown, init: RequestInit) => {
        seen = init;
        return new Response("[]", { status: 200 });
      }) as unknown as typeof fetch,
    });
    await spy.listDevices();
    expect(seen?.redirect).toBe("error");
  });
});
