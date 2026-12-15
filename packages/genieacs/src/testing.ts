/**
 * NBI GenieACS palsu untuk tes: server HTTP lokal di 127.0.0.1 (port acak) yang meniru endpoint
 * GET /devices, POST /devices/:id/tasks, DELETE /tasks/:id, GET /faults, GET /presets. Tidak pernah
 * menghubungi perangkat atau layanan sungguhan. Data fixture fiktif (SN ZTEG0000xxxx, SSID "Contoh-...").
 *
 *   const nbi = await startFakeNbi({ devices: [fixtureF609Tr098()] });
 *   const client = createGenieAcsClient({ baseUrl: nbi.url, timeoutMs: 2000 });
 *   ...
 *   await nbi.close();
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { nestParameters, type RawDevice, type Scalar } from "./device";

// ---------------------------------------------------------------------------
// Fixture perangkat
// ---------------------------------------------------------------------------

export interface FixtureOptions {
  serial?: string;
  pppoeUsername?: string;
  lastInform?: Date;
  /** Jumlah klien WiFi di fixture (maks 3). */
  clients?: number;
  softwareVersion?: string;
}

const meta = (oui: string, productClass: string, serial: string, manufacturer: string, lastInform: Date) => ({
  _id: `${oui}-${productClass}-${serial}`,
  _lastInform: lastInform.toISOString(),
  _registered: "2026-01-05T03:00:00.000Z",
  _tags: [],
  _deviceId: { _Manufacturer: manufacturer, _OUI: oui, _ProductClass: productClass, _SerialNumber: serial },
});

const CLIENT_ROWS = [
  { mac: "02:00:00:00:00:a1", ip: "192.168.1.10", name: "hp-contoh", wifi: true },
  { mac: "02:00:00:00:00:a2", ip: "192.168.1.11", name: "laptop-contoh", wifi: true },
  { mac: "02:00:00:00:00:a3", ip: "192.168.1.12", name: "tv-contoh", wifi: false },
];

/** ZTE F609 (TR-098, satu band 2.4 GHz, SSID utama di WLANConfiguration.1). */
export function fixtureF609Tr098(opts: FixtureOptions = {}): RawDevice {
  const serial = opts.serial ?? "ZTEG00000001";
  const user = opts.pppoeUsername ?? "contoh0001@omvi.test";
  const flat: Record<string, Scalar> = {
    "InternetGatewayDevice.DeviceInfo.Manufacturer": "ZTE",
    "InternetGatewayDevice.DeviceInfo.ProductClass": "F609",
    "InternetGatewayDevice.DeviceInfo.SerialNumber": serial,
    "InternetGatewayDevice.DeviceInfo.SoftwareVersion": opts.softwareVersion ?? "V3.0.0P3N14",
    "InternetGatewayDevice.DeviceInfo.HardwareVersion": "V3.0",
    "InternetGatewayDevice.DeviceInfo.UpTime": 86_400,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID": "Contoh-WiFi",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.Enable": true,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.Channel": 6,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.Standard": "n",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.TotalAssociations": 2,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase": "sandi-rahasia-contoh",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.SSID": "OMVI-6281200000000",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.Enable": false,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.Standard": "n",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.PreSharedKey.1.KeyPassphrase": "sandi-tamu-contoh",
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Name": "pppoe_internet",
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username": user,
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Password": "sandi-pppoe-contoh",
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ConnectionStatus": "Connected",
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ExternalIPAddress": "192.0.2.10",
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Uptime": 3_600,
    "InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.RXPower": -19.5,
    "InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.TXPower": 2.1,
  };
  CLIENT_ROWS.slice(0, opts.clients ?? 2).forEach((c, i) => {
    const base = `InternetGatewayDevice.LANDevice.1.Hosts.Host.${i + 1}`;
    flat[`${base}.PhysAddress`] = c.mac;
    flat[`${base}.IPAddress`] = c.ip;
    flat[`${base}.HostName`] = c.name;
    flat[`${base}.Active`] = true;
    flat[`${base}.InterfaceType`] = c.wifi ? "802.11" : "Ethernet";
  });
  return nestParameters(flat, meta("00259E", "F609", serial, "ZTE", opts.lastInform ?? new Date()));
}

/** ZTE F670L (TR-098, dual band: 2.4 GHz di WLANConfiguration.1, 5 GHz di .5). */
export function fixtureF670lTr098(opts: FixtureOptions = {}): RawDevice {
  const serial = opts.serial ?? "ZTEG00000002";
  const user = opts.pppoeUsername ?? "contoh0002@omvi.test";
  const flat: Record<string, Scalar> = {
    "InternetGatewayDevice.DeviceInfo.Manufacturer": "ZTE",
    "InternetGatewayDevice.DeviceInfo.ProductClass": "F670L",
    "InternetGatewayDevice.DeviceInfo.SerialNumber": serial,
    "InternetGatewayDevice.DeviceInfo.SoftwareVersion": opts.softwareVersion ?? "V9.0.10P2N8",
    "InternetGatewayDevice.DeviceInfo.HardwareVersion": "V9.0",
    "InternetGatewayDevice.DeviceInfo.UpTime": 7_200,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID": "Contoh-2G",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.Enable": true,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.Channel": 1,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.Standard": "b,g,n",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.TotalAssociations": 1,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase": "sandi-2g-contoh",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID": "Contoh-5G",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.Enable": true,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.Channel": 36,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.Standard": "a,n,ac",
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.TotalAssociations": 1,
    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.KeyPassphrase": "sandi-5g-contoh",
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username": user,
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ConnectionStatus": "Disconnected",
    "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.LastConnectionError": "ERROR_AUTHENTICATION_FAILURE",
    "InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.RXPower": -2050,
    "InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.TXPower": 215,
    "InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.Temperature": 41,
  };
  CLIENT_ROWS.slice(0, opts.clients ?? 2).forEach((c, i) => {
    const base = `InternetGatewayDevice.LANDevice.1.Hosts.Host.${i + 1}`;
    flat[`${base}.PhysAddress`] = c.mac;
    flat[`${base}.IPAddress`] = c.ip;
    flat[`${base}.HostName`] = c.name;
    flat[`${base}.Active`] = true;
    flat[`${base}.Layer2Interface`] = c.wifi ? "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1" : "InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1";
  });
  return nestParameters(flat, meta("00259E", "F670L", serial, "ZTE", opts.lastInform ?? new Date()));
}

/** ZTE F672Y (TR-181, akar "Device"). */
export function fixtureF672yTr181(opts: FixtureOptions = {}): RawDevice {
  const serial = opts.serial ?? "ZTEG00000003";
  const user = opts.pppoeUsername ?? "contoh0003@omvi.test";
  const flat: Record<string, Scalar> = {
    "Device.DeviceInfo.Manufacturer": "ZTE",
    "Device.DeviceInfo.ProductClass": "F672Y",
    "Device.DeviceInfo.SerialNumber": serial,
    "Device.DeviceInfo.SoftwareVersion": opts.softwareVersion ?? "V9.0.11P1N2",
    "Device.DeviceInfo.HardwareVersion": "V1.0",
    "Device.DeviceInfo.UpTime": 172_800,
    "Device.WiFi.Radio.1.OperatingFrequencyBand": "2.4GHz",
    "Device.WiFi.Radio.1.Channel": 11,
    "Device.WiFi.Radio.1.OperatingStandards": "b,g,n",
    "Device.WiFi.Radio.2.OperatingFrequencyBand": "5GHz",
    "Device.WiFi.Radio.2.Channel": 149,
    "Device.WiFi.Radio.2.OperatingStandards": "a,n,ac",
    "Device.WiFi.SSID.1.SSID": "Contoh-2G",
    "Device.WiFi.SSID.1.Enable": true,
    "Device.WiFi.SSID.1.LowerLayers": "Device.WiFi.Radio.1.",
    "Device.WiFi.SSID.5.SSID": "Contoh-5G",
    "Device.WiFi.SSID.5.Enable": true,
    "Device.WiFi.SSID.5.LowerLayers": "Device.WiFi.Radio.2.",
    "Device.WiFi.AccessPoint.1.SSIDReference": "Device.WiFi.SSID.1.",
    "Device.WiFi.AccessPoint.1.AssociatedDeviceNumberOfEntries": 2,
    "Device.WiFi.AccessPoint.1.Security.KeyPassphrase": "sandi-2g-contoh",
    "Device.WiFi.AccessPoint.5.SSIDReference": "Device.WiFi.SSID.5.",
    "Device.WiFi.AccessPoint.5.AssociatedDeviceNumberOfEntries": 0,
    "Device.WiFi.AccessPoint.5.Security.KeyPassphrase": "sandi-5g-contoh",
    "Device.PPP.Interface.1.Name": "ppp_internet",
    "Device.PPP.Interface.1.Username": user,
    "Device.PPP.Interface.1.Password": "sandi-pppoe-contoh",
    "Device.PPP.Interface.1.Status": "Up",
    "Device.PPP.Interface.1.LastChange": 5_400,
    "Device.IP.Interface.1.Name": "ip_wan_internet",
    "Device.IP.Interface.1.LowerLayers": "Device.PPP.Interface.1.",
    "Device.IP.Interface.1.Status": "Up",
    "Device.IP.Interface.1.IPv4Address.1.IPAddress": "192.0.2.20",
    "Device.IP.Interface.2.Name": "br0",
    "Device.IP.Interface.2.Status": "Up",
    "Device.IP.Interface.2.IPv4Address.1.IPAddress": "192.168.1.1",
    "Device.Optical.Interface.1.OpticalSignalLevel": -21_300,
    "Device.Optical.Interface.1.TransmitOpticalLevel": 2_300,
  };
  CLIENT_ROWS.slice(0, opts.clients ?? 2).forEach((c, i) => {
    const base = `Device.Hosts.Host.${i + 1}`;
    flat[`${base}.PhysAddress`] = c.mac;
    flat[`${base}.IPAddress`] = c.ip;
    flat[`${base}.HostName`] = c.name;
    flat[`${base}.Active`] = true;
    flat[`${base}.Layer1Interface`] = c.wifi ? "Device.WiFi.SSID.1." : "Device.Ethernet.Interface.1.";
  });
  return nestParameters(flat, meta("00259E", "F672Y", serial, "ZTE", opts.lastInform ?? new Date()));
}

// ---------------------------------------------------------------------------
// Simulator NBI
// ---------------------------------------------------------------------------

export interface FakeNbiRequest {
  method: string;
  /** Path + query apa adanya. */
  url: string;
  authorization: string | undefined;
  body: unknown;
}

export interface FakeNbiTask {
  /** ID tugas (ObjectId palsu). */
  id: string;
  deviceId: string;
  body: Record<string, unknown>;
  /** done = dijalankan seketika; queued = perangkat tidak terjangkau, menunggu. */
  state: "done" | "queued";
}

export interface FakeNbi {
  readonly url: string;
  /** Dokumen perangkat saat ini (tugas setParameterValues mengubahnya). */
  readonly devices: Map<string, RawDevice>;
  readonly requests: FakeNbiRequest[];
  readonly tasks: FakeNbiTask[];
  faults: Record<string, unknown>[];
  presets: Record<string, unknown>[];
  /** Perangkat yang tidak terjangkau connection request (id). Tugasnya mengantre dan dijawab 202. */
  unreachable: Set<string>;
  /** Status HTTP untuk permintaan berikutnya (sekali pakai), mis. 500. */
  failNext(status: number): void;
  /** Permintaan berikutnya tidak pernah dijawab (uji timeout). */
  hangNext(): void;
  /** Permintaan tulis yang masuk (POST tasks selain getParameterValues/refreshObject, DELETE). */
  writeRequests(): FakeNbiRequest[];
  reset(): void;
  close(): Promise<void>;
}

export interface StartFakeNbiOptions {
  devices?: RawDevice[];
  /** Bila diisi, permintaan wajib memakai Basic auth ini (selain itu 401). */
  auth?: { username: string; password: string };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Ambil subpohon proyeksi ("A.B,C") dari dokumen; metadata "_" yang diminta ikut. */
function project(doc: RawDevice, projection: string[]): RawDevice {
  if (projection.length === 0) return doc;
  const out: Record<string, unknown> = {};
  for (const p of projection) {
    const segs = p.split(".");
    let src: unknown = doc;
    for (const s of segs) {
      src = src && typeof src === "object" ? (src as Record<string, unknown>)[s] : undefined;
    }
    if (src === undefined) continue;
    let dst = out;
    segs.forEach((s, i) => {
      if (i === segs.length - 1) dst[s] = src;
      else {
        const next = dst[s];
        if (next && typeof next === "object") dst = next as Record<string, unknown>;
        else {
          const created: Record<string, unknown> = {};
          dst[s] = created;
          dst = created;
        }
      }
    });
  }
  return out;
}

function matches(doc: RawDevice, query: Record<string, unknown>): boolean {
  return Object.entries(query).every(([path, expected]) => {
    let cur: unknown = doc;
    for (const s of path.split(".")) cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[s] : undefined;
    const actual = cur && typeof cur === "object" && "_value" in (cur as object) ? (cur as { _value: unknown })._value : cur;
    return actual === expected;
  });
}

function setValue(doc: RawDevice, path: string, value: unknown): void {
  let cur: unknown = doc;
  for (const s of path.split(".")) cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[s] : undefined;
  if (cur && typeof cur === "object") {
    (cur as Record<string, unknown>)._value = value;
    (cur as Record<string, unknown>)._timestamp = new Date().toISOString();
  }
}

export async function startFakeNbi(options: StartFakeNbiOptions = {}): Promise<FakeNbi> {
  const devices = new Map<string, RawDevice>();
  const initial = (options.devices ?? []).map((d) => structuredClone(d));
  const load = () => {
    devices.clear();
    for (const d of initial) devices.set(String(d._id), structuredClone(d));
  };
  load();
  const requests: FakeNbiRequest[] = [];
  const tasks: FakeNbiTask[] = [];
  const failures: number[] = [];
  let hang = false;
  let taskSeq = 0;
  const unreachable = new Set<string>();
  const expectedAuth = options.auth ? `Basic ${Buffer.from(`${options.auth.username}:${options.auth.password}`).toString("base64")}` : null;

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    requests.push({ method: req.method ?? "GET", url: req.url ?? "", authorization: req.headers.authorization, body });
    if (hang) {
      hang = false;
      return; // tidak pernah dijawab
    }
    if (expectedAuth && req.headers.authorization !== expectedAuth) return json(res, 401, { error: "unauthorized" });
    const fail = failures.shift();
    if (fail) return json(res, fail, { error: "gagal sengaja" });

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

    if (req.method === "GET" && parts[0] === "devices" && parts.length === 1) {
      const query = url.searchParams.get("query");
      const projection = (url.searchParams.get("projection") ?? "").split(",").filter(Boolean);
      const limit = Number(url.searchParams.get("limit") ?? 0);
      const skip = Number(url.searchParams.get("skip") ?? 0);
      let docs = [...devices.values()].filter((d) => (query ? matches(d, JSON.parse(query) as Record<string, unknown>) : true));
      docs = docs.slice(skip, limit > 0 ? skip + limit : undefined);
      return json(res, 200, docs.map((d) => project(d, projection)));
    }
    if (req.method === "POST" && parts[0] === "devices" && parts[2] === "tasks") {
      const id = parts[1]!;
      const device = devices.get(id);
      if (!device) return json(res, 404, { error: "perangkat tidak ditemukan" });
      const task = body as Record<string, unknown>;
      const taskId = `5f${(++taskSeq).toString(16).padStart(22, "0")}`;
      const reachable = !unreachable.has(id) && url.searchParams.has("connection_request");
      if (!reachable) {
        tasks.push({ id: taskId, deviceId: id, body: task, state: "queued" });
        return json(res, 202, { ...task, _id: taskId, device: id });
      }
      if (task.name === "setParameterValues" && Array.isArray(task.parameterValues)) {
        for (const [name, value] of task.parameterValues as [string, unknown][]) setValue(device, name, value);
      }
      if (task.name === "reboot") setValue(device, "InternetGatewayDevice.DeviceInfo.UpTime", 5);
      tasks.push({ id: taskId, deviceId: id, body: task, state: "done" });
      return json(res, 200, { ...task, _id: taskId, device: id });
    }
    if (req.method === "DELETE" && parts[0] === "tasks" && parts[1]) {
      const idx = tasks.findIndex((t) => t.id === parts[1]);
      if (idx < 0) return json(res, 404, { error: "tugas tidak ditemukan" });
      tasks.splice(idx, 1);
      res.writeHead(200);
      return res.end();
    }
    if (req.method === "GET" && parts[0] === "faults") return json(res, 200, nbi.faults);
    if (req.method === "GET" && parts[0] === "presets") return json(res, 200, nbi.presets);
    return json(res, 404, { error: "tidak ditemukan" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  const nbi: FakeNbi = {
    url: `http://127.0.0.1:${port}`,
    devices,
    requests,
    tasks,
    faults: [],
    presets: [],
    unreachable,
    failNext: (status) => void failures.push(status),
    hangNext: () => {
      hang = true;
    },
    writeRequests: () =>
      requests.filter((r) => {
        if (r.method === "DELETE") return true;
        if (r.method !== "POST") return false;
        const name = (r.body as { name?: string } | undefined)?.name;
        return name !== "getParameterValues" && name !== "refreshObject";
      }),
    reset() {
      requests.length = 0;
      tasks.length = 0;
      failures.length = 0;
      unreachable.clear();
      hang = false;
      nbi.faults = [];
      nbi.presets = [];
      load();
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return nbi;
}
