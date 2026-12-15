import { describe, expect, it } from "vitest";
import {
  GenieAcsError,
  WRITABLE_PARAMETER_PATTERNS,
  detectDataModel,
  isWritableParameter,
  normalizeOpticalDbm,
  planWifiChange,
  pppoeUsernamesOf,
  primaryWifiEntries,
  refreshParameterNames,
  summarizeDevice,
} from "../src";
import { fixtureF609Tr098, fixtureF670lTr098, fixtureF672yTr181 } from "../src/testing";

const f609 = () => summarizeDevice(fixtureF609Tr098())!;
const f670 = () => summarizeDevice(fixtureF670lTr098())!;
const f672 = () => summarizeDevice(fixtureF672yTr181())!;

describe("model data", () => {
  it("TR-098 (InternetGatewayDevice) dan TR-181 (Device) dikenali", () => {
    expect(detectDataModel(fixtureF609Tr098())).toBe("tr098");
    expect(detectDataModel(fixtureF670lTr098())).toBe("tr098");
    expect(detectDataModel(fixtureF672yTr181())).toBe("tr181");
    expect(detectDataModel({ _id: "x" })).toBe("unknown");
  });
  it("dokumen tanpa _id tidak diringkas", () => {
    expect(summarizeDevice({})).toBeNull();
  });
});

describe("ZTE F609 (TR-098, satu band)", () => {
  it("info perangkat", () => {
    const s = f609();
    expect(s.acsId).toBe("00259E-F609-ZTEG00000001");
    expect(s.snapshot).toMatchObject({ dataModel: "tr098", manufacturer: "ZTE", productClass: "F609", serialNumber: "ZTEG00000001", softwareVersion: "V3.0.0P3N14", hardwareVersion: "V3.0", uptimeSec: 86_400 });
    expect(s.lastInformAt).toBeInstanceOf(Date);
  });
  it("SSID per band; band dari standar bila frekuensi tidak ada", () => {
    const wifi = f609().snapshot.wifi;
    expect(wifi).toHaveLength(2);
    expect(wifi[0]).toMatchObject({ index: 1, band: "2.4", ssid: "Contoh-WiFi", enabled: true, channel: 6, clientCount: 2 });
    expect(wifi[1]).toMatchObject({ index: 2, ssid: "OMVI-6281200000000", enabled: false });
  });
  it("WAN PPPoE: username, status, IP, uptime", () => {
    expect(f609().snapshot.wan).toEqual([
      { name: "pppoe_internet", kind: "pppoe", status: "Connected", connected: true, username: "contoh0001@omvi.test", externalIp: "192.0.2.10", uptimeSec: 3600, lastError: null },
    ]);
    expect(pppoeUsernamesOf(f609().snapshot)).toEqual(["contoh0001@omvi.test"]);
  });
  it("klien terhubung, medium WiFi vs kabel, MAC dinormalkan", () => {
    const { hosts, hostCount } = f609().snapshot;
    expect(hostCount).toBe(2);
    expect(hosts[0]).toEqual({ mac: "02:00:00:00:00:A1", ip: "192.168.1.10", name: "hp-contoh", medium: "wifi", active: true });
  });
  it("daya optik dBm langsung", () => {
    expect(f609().snapshot.optical).toEqual({ rxDbm: -19.5, txDbm: 2.1, temperatureC: null });
  });
});

describe("ZTE F670L (TR-098, dual band)", () => {
  it("dua band terpisah", () => {
    const wifi = f670().snapshot.wifi;
    expect(wifi.map((w) => [w.index, w.band, w.ssid])).toEqual([
      [1, "2.4", "Contoh-2G"],
      [5, "5", "Contoh-5G"],
    ]);
  });
  it("WAN terputus beserta alasan", () => {
    expect(f670().snapshot.wan[0]).toMatchObject({ connected: false, status: "Disconnected", lastError: "ERROR_AUTHENTICATION_FAILURE", externalIp: null });
  });
  it("optik dalam persepuluh dBm (-2050) dinormalkan; suhu terbaca", () => {
    expect(f670().snapshot.optical).toEqual({ rxDbm: -20.5, txDbm: 2.15, temperatureC: 41 });
  });
  it("klien kabel (Layer2Interface LAN) tidak dihitung klien WiFi", () => {
    expect(f670().snapshot.hosts.map((h) => h.medium)).toEqual(["wifi", "wifi"]);
    const three = summarizeDevice(fixtureF670lTr098({ clients: 3 }))!;
    expect(three.snapshot.hosts.map((h) => h.medium)).toEqual(["wifi", "wifi", "ethernet"]);
  });
});

describe("ZTE F672Y (TR-181)", () => {
  it("info dan band dari Radio.OperatingFrequencyBand", () => {
    const s = f672().snapshot;
    expect(s).toMatchObject({ dataModel: "tr181", productClass: "F672Y", serialNumber: "ZTEG00000003", softwareVersion: "V9.0.11P1N2", uptimeSec: 172_800 });
    expect(s.wifi.map((w) => [w.index, w.band, w.ssid, w.channel])).toEqual([
      [1, "2.4", "Contoh-2G", 11],
      [5, "5", "Contoh-5G", 149],
    ]);
    expect(s.wifi[0]!.clientCount).toBe(2);
  });
  it("WAN PPP + IP lewat IP.Interface; antarmuka LAN (br0) bukan WAN", () => {
    const wan = f672().snapshot.wan;
    expect(wan).toHaveLength(1);
    expect(wan[0]).toMatchObject({ kind: "pppoe", username: "contoh0003@omvi.test", connected: true, status: "Up", externalIp: "192.0.2.20", uptimeSec: 5400 });
  });
  it("klien (Hosts) dan optik 0,001 dBm", () => {
    expect(f672().snapshot.hostCount).toBe(2);
    expect(f672().snapshot.hosts.map((h) => h.medium)).toEqual(["wifi", "wifi"]);
    expect(f672().snapshot.optical).toEqual({ rxDbm: -21.3, txDbm: 2.3, temperatureC: null });
  });
});

describe("ringkasan tidak membocorkan rahasia", () => {
  it("tidak ada password WiFi/PPPoE di snapshot", () => {
    for (const s of [f609(), f670(), f672()]) {
      const text = JSON.stringify(s.snapshot);
      expect(text).not.toMatch(/sandi-/);
      expect(text).not.toMatch(/KeyPassphrase|Password/i);
    }
  });
  it("jumlah klien dipotong, hostCount tetap jumlah sebenarnya", () => {
    const flat = fixtureF609Tr098({ clients: 3 }) as Record<string, any>;
    const hosts = flat.InternetGatewayDevice.LANDevice["1"].Hosts.Host;
    for (let i = 4; i <= 100; i++) hosts[String(i)] = { ...hosts["1"] };
    const s = summarizeDevice(flat)!;
    expect(s.snapshot.hostCount).toBe(100);
    expect(s.snapshot.hosts).toHaveLength(64);
  });
});

describe("normalizeOpticalDbm", () => {
  it("rentang dan skala", () => {
    expect(normalizeOpticalDbm(-19.5)).toBe(-19.5);
    expect(normalizeOpticalDbm(-2050)).toBe(-20.5);
    expect(normalizeOpticalDbm(-21_300, 0.001)).toBe(-21.3);
    expect(normalizeOpticalDbm(0)).toBe(0);
    expect(normalizeOpticalDbm(-99_999)).toBeNull();
    expect(normalizeOpticalDbm(null)).toBeNull();
    expect(normalizeOpticalDbm(Number.NaN)).toBeNull();
  });
});

describe("daftar putih parameter tulis", () => {
  it("hanya SSID dan password WiFi", () => {
    expect(WRITABLE_PARAMETER_PATTERNS.length).toBeGreaterThan(0);
    expect(isWritableParameter("InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID")).toBe(true);
    expect(isWritableParameter("InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase")).toBe(true);
    expect(isWritableParameter("Device.WiFi.SSID.1.SSID")).toBe(true);
    expect(isWritableParameter("Device.WiFi.AccessPoint.1.Security.KeyPassphrase")).toBe(true);
    expect(isWritableParameter("InternetGatewayDevice.ManagementServer.URL")).toBe(false);
    expect(isWritableParameter("InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username")).toBe(false);
    expect(isWritableParameter("Device.PPP.Interface.1.Password")).toBe(false);
    expect(isWritableParameter("Device.WiFi.SSID.1.Enable")).toBe(false);
  });
});

describe("planWifiChange", () => {
  it("F609: SSID + password pada entri aktif 2.4 GHz (jalur PreSharedKey)", () => {
    const plan = planWifiChange(fixtureF609Tr098(), { ssid: "Baru-Contoh", password: "sandi-baru-1", band: "all" });
    expect(plan.values).toEqual([
      ["InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID", "Baru-Contoh", "xsd:string"],
      ["InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase", "sandi-baru-1", "xsd:string"],
    ]);
    expect(plan.verifyPaths).toEqual([{ path: "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID", expected: "Baru-Contoh" }]);
    for (const [name] of plan.values) expect(isWritableParameter(name)).toBe(true);
  });
  it("F670L: kedua band bila 'all', satu band bila dipilih; SSID tamu (nonaktif) tidak disentuh", () => {
    const all = planWifiChange(fixtureF670lTr098(), { ssid: "Baru", band: "all" });
    expect(all.targets.map((t) => [t.band, t.index])).toEqual([["2.4", 1], ["5", 5]]);
    const five = planWifiChange(fixtureF670lTr098(), { password: "sandi-baru-5g", band: "5" });
    expect(five.values.map((v) => v[0])).toEqual(["InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.KeyPassphrase"]);
  });
  it("F672Y (TR-181): SSID.n.SSID dan AccessPoint.n.Security.KeyPassphrase lewat SSIDReference", () => {
    const plan = planWifiChange(fixtureF672yTr181(), { ssid: "Baru", password: "sandi-baru-1", band: "5" });
    expect(plan.values.map((v) => v[0])).toEqual(["Device.WiFi.SSID.5.SSID", "Device.WiFi.AccessPoint.5.Security.KeyPassphrase"]);
  });
  it("band yang tidak ada di ONT = unsupported", () => {
    expect(() => planWifiChange(fixtureF609Tr098(), { ssid: "x", band: "5" })).toThrowError(GenieAcsError);
    try {
      planWifiChange(fixtureF609Tr098(), { ssid: "x", band: "5" });
    } catch (e) {
      expect(e).toMatchObject({ kind: "unsupported" });
    }
  });
  it("model data tidak dikenal = unsupported", () => {
    expect(() => planWifiChange({ _id: "x" }, { ssid: "x", band: "all" })).toThrowError(/tidak dikenali/);
  });
  it("primaryWifiEntries memilih nomor terkecil yang aktif", () => {
    const p = primaryWifiEntries(f609().snapshot.wifi);
    expect(p["2.4"]?.index).toBe(1);
    expect(p["5"]).toBeUndefined();
  });
  it("nama parameter segar per model", () => {
    expect(refreshParameterNames("tr181")[0]).toMatch(/^Device\./);
    expect(refreshParameterNames("tr098")[0]).toMatch(/^InternetGatewayDevice\./);
  });
});
