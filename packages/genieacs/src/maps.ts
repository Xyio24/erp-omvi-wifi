/**
 * Peta parameter TR-069 untuk ONT milik pelanggan (ZTE F609 V1-V3, F670L, F672Y, dan ZTE lain):
 *   - TR-098: akar "InternetGatewayDevice" (F609, F670L, banyak firmware ZTE)
 *   - TR-181: akar "Device" (firmware ZTE yang lebih baru, mis. F672Y)
 * Dari dokumen perangkat mentah NBI dibuat ringkasan (AcsSnapshot). Ringkasan TIDAK PERNAH memuat password
 * WiFi/PPPoE walau NBI mengembalikannya.
 *
 * Catatan lapangan: nama parameter vendor (daya optik) berbeda antar firmware. Pemetaan optik di sini hanya
 * "bila ONT menampilkannya" dan wajib diverifikasi pada ONT nyata (docs/genieacs.md).
 */
import type { AcsBand, AcsDataModel, AcsHost, AcsOptical, AcsSnapshot, AcsWanEntry, AcsWifiEntry } from "@omvi/core";
import { ACS_MAX_HOSTS } from "@omvi/core";
import { boolAt, instanceIndexes, nodeAt, numberAt, parseDateField, textAt, type RawDevice } from "./device";
import { GenieAcsError } from "./errors";

export const TR098_ROOT = "InternetGatewayDevice";
export const TR181_ROOT = "Device";

/** Kolom metadata NBI yang selalu diminta. */
export const METADATA_PROJECTION = ["_id", "_lastInform", "_registered", "_lastBoot", "_tags", "_deviceId"] as const;

/** Subpohon yang dibaca untuk ringkasan (NBI mengembalikan seluruh turunannya). */
export const PARAMETER_PROJECTION = {
  tr098: [`${TR098_ROOT}.DeviceInfo`, `${TR098_ROOT}.LANDevice`, `${TR098_ROOT}.WANDevice`],
  tr181: [`${TR181_ROOT}.DeviceInfo`, `${TR181_ROOT}.WiFi`, `${TR181_ROOT}.PPP`, `${TR181_ROOT}.IP`, `${TR181_ROOT}.Hosts`, `${TR181_ROOT}.Optical`],
} as const;

/** Proyeksi lengkap untuk daftar/ringkasan perangkat (kedua model data). */
export const DEVICE_PROJECTION: readonly string[] = [...METADATA_PROJECTION, ...PARAMETER_PROJECTION.tr098, ...PARAMETER_PROJECTION.tr181];

/**
 * Daftar putih parameter yang BOLEH ditulis klien: hanya SSID dan password WiFi. Nama parameter lain
 * (WAN, PPPoE, ACS URL, kredensial, dll.) ditolak walau diminta.
 */
export const WRITABLE_PARAMETER_PATTERNS: readonly RegExp[] = [
  /^InternetGatewayDevice\.LANDevice\.\d+\.WLANConfiguration\.\d+\.SSID$/,
  /^InternetGatewayDevice\.LANDevice\.\d+\.WLANConfiguration\.\d+\.KeyPassphrase$/,
  /^InternetGatewayDevice\.LANDevice\.\d+\.WLANConfiguration\.\d+\.PreSharedKey\.\d+\.KeyPassphrase$/,
  /^Device\.WiFi\.SSID\.\d+\.SSID$/,
  /^Device\.WiFi\.AccessPoint\.\d+\.Security\.KeyPassphrase$/,
];

export function isWritableParameter(path: string, patterns: readonly RegExp[] = WRITABLE_PARAMETER_PATTERNS): boolean {
  return patterns.some((p) => p.test(path));
}

export function detectDataModel(device: RawDevice): AcsDataModel {
  if (nodeAt(device, TR098_ROOT)) return "tr098";
  if (nodeAt(device, `${TR181_ROOT}.DeviceInfo`) || nodeAt(device, `${TR181_ROOT}.WiFi`)) return "tr181";
  return "unknown";
}

// ---------------------------------------------------------------------------
// Normalisasi nilai
// ---------------------------------------------------------------------------

const DBM_MIN = -60;
const DBM_MAX = 10;

/**
 * Daya optik ke dBm. `scale` bila satuan pasti diketahui (TR-181 Device.Optical: 0.001 dBm). Tanpa scale:
 * nilai di rentang dBm dipakai apa adanya; bilangan bulat besar (mis. -2050) dianggap sepersekian dBm.
 */
export function normalizeOpticalDbm(raw: number | null, scale?: number): number | null {
  if (raw === null || !Number.isFinite(raw)) return null;
  const inRange = (n: number) => n >= DBM_MIN && n <= DBM_MAX;
  if (scale !== undefined) {
    const n = raw * scale;
    return inRange(n) ? Math.round(n * 100) / 100 : null;
  }
  if (inRange(raw)) return Math.round(raw * 100) / 100;
  if (Number.isInteger(raw) && Math.abs(raw) >= 100) {
    const n = raw / 100;
    if (inRange(n)) return Math.round(n * 100) / 100;
  }
  return null;
}

function normalizeTemperature(raw: number | null): number | null {
  return raw !== null && raw >= -40 && raw <= 125 ? Math.round(raw * 10) / 10 : null;
}

function normalizeMac(raw: string | null): string | null {
  if (!raw) return null;
  const hex = raw.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  return hex.length === 12 ? hex.match(/../g)!.join(":") : raw.trim().toUpperCase();
}

function bandFromFrequency(raw: string | null): AcsBand | null {
  if (!raw) return null;
  if (/^2[.,]4/.test(raw.trim())) return "2.4";
  if (/^5/.test(raw.trim())) return "5";
  return null;
}

/** Band dari standar 802.11 bila frekuensi tidak ditampilkan: a/ac/ax(5GHz) vs b/g/n. "n" saja ambigu. */
function bandFromStandard(standard: string | null): AcsBand | null {
  if (!standard) return null;
  const s = standard.toLowerCase().replace(/[^a-z]/g, "");
  if (s === "") return null;
  if (s.includes("ac") || s === "a" || s === "an") return "5";
  if (/^(b|g|bg|gn|bgn|ng)$/.test(s)) return "2.4";
  return null;
}

function isConnectedStatus(status: string | null): boolean {
  return status !== null && ["connected", "up"].includes(status.trim().toLowerCase());
}

function hostMedium(...hints: (string | null)[]): AcsHost["medium"] {
  const text = hints.filter(Boolean).join(" ");
  if (/802\.11|wi-?fi|wlan/i.test(text)) return "wifi";
  if (/ethernet|usb|lan/i.test(text)) return "ethernet";
  return "other";
}

// ---------------------------------------------------------------------------
// TR-098
// ---------------------------------------------------------------------------

function wifiTr098(device: RawDevice): AcsWifiEntry[] {
  const out: AcsWifiEntry[] = [];
  for (const lan of instanceIndexes(device, `${TR098_ROOT}.LANDevice`)) {
    for (const i of instanceIndexes(device, `${TR098_ROOT}.LANDevice.${lan}.WLANConfiguration`)) {
      const base = `${TR098_ROOT}.LANDevice.${lan}.WLANConfiguration.${i}`;
      const ssid = textAt(device, `${base}.SSID`);
      if (!ssid) continue;
      const standard = textAt(device, `${base}.Standard`);
      // Nomor entri unik lintas LANDevice: LANDevice 1 memakai nomor aslinya (kasus umum)
      out.push({
        index: lan === 1 ? i : lan * 100 + i,
        band: bandFromFrequency(textAt(device, `${base}.OperatingFrequencyBand`)) ?? bandFromStandard(standard) ?? (i >= 5 ? "5" : "2.4"),
        ssid,
        enabled: boolAt(device, `${base}.Enable`),
        channel: numberAt(device, `${base}.Channel`),
        standard,
        clientCount: numberAt(device, `${base}.TotalAssociations`),
      });
    }
  }
  return out;
}

function wanTr098(device: RawDevice): AcsWanEntry[] {
  const out: AcsWanEntry[] = [];
  for (const w of instanceIndexes(device, `${TR098_ROOT}.WANDevice`)) {
    for (const c of instanceIndexes(device, `${TR098_ROOT}.WANDevice.${w}.WANConnectionDevice`)) {
      const conn = `${TR098_ROOT}.WANDevice.${w}.WANConnectionDevice.${c}`;
      for (const kind of ["pppoe", "ip"] as const) {
        const group = kind === "pppoe" ? "WANPPPConnection" : "WANIPConnection";
        for (const p of instanceIndexes(device, `${conn}.${group}`)) {
          const base = `${conn}.${group}.${p}`;
          const status = textAt(device, `${base}.ConnectionStatus`);
          const ip = textAt(device, `${base}.ExternalIPAddress`);
          out.push({
            name: textAt(device, `${base}.Name`),
            kind,
            status,
            connected: isConnectedStatus(status),
            username: kind === "pppoe" ? textAt(device, `${base}.Username`) : null,
            externalIp: ip && ip !== "0.0.0.0" ? ip : null,
            uptimeSec: numberAt(device, `${base}.Uptime`),
            lastError: kind === "pppoe" ? textAt(device, `${base}.LastConnectionError`) : null,
          });
        }
      }
    }
  }
  return out;
}

function hostsTr098(device: RawDevice): AcsHost[] {
  const out: AcsHost[] = [];
  for (const lan of instanceIndexes(device, `${TR098_ROOT}.LANDevice`)) {
    const hosts = `${TR098_ROOT}.LANDevice.${lan}.Hosts.Host`;
    for (const i of instanceIndexes(device, hosts)) {
      const base = `${hosts}.${i}`;
      out.push({
        mac: normalizeMac(textAt(device, `${base}.PhysAddress`) ?? textAt(device, `${base}.MACAddress`)),
        ip: textAt(device, `${base}.IPAddress`),
        name: textAt(device, `${base}.HostName`),
        medium: hostMedium(textAt(device, `${base}.InterfaceType`), textAt(device, `${base}.Layer2Interface`), textAt(device, `${base}.X_ZTE-COM_InterfaceType`)),
        active: boolAt(device, `${base}.Active`),
      });
    }
  }
  return out;
}

/** Daya optik ZTE GPON pada TR-098 (nama bervariasi antar firmware; yang ada pertama dipakai). */
const TR098_OPTICAL_BASES = [
  `${TR098_ROOT}.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig`,
  `${TR098_ROOT}.WANDevice.1.X_GponInterafceConfig`,
  `${TR098_ROOT}.WANDevice.1.X_GponInterfaceConfig`,
];

function opticalTr098(device: RawDevice): AcsOptical | null {
  for (const base of TR098_OPTICAL_BASES) {
    if (!nodeAt(device, base)) continue;
    const rx = normalizeOpticalDbm(numberAt(device, `${base}.RXPower`));
    const tx = normalizeOpticalDbm(numberAt(device, `${base}.TXPower`));
    const temp = normalizeTemperature(numberAt(device, `${base}.TransceiverTemperature`) ?? numberAt(device, `${base}.Temperature`));
    if (rx !== null || tx !== null || temp !== null) return { rxDbm: rx, txDbm: tx, temperatureC: temp };
  }
  return null;
}

// ---------------------------------------------------------------------------
// TR-181
// ---------------------------------------------------------------------------

/** Nomor instans terakhir dari referensi objek ("Device.WiFi.SSID.2." -> 2). */
function refIndex(ref: string | null, segment: string): number | null {
  if (!ref) return null;
  const m = new RegExp(`(?:^|\\.)${segment}\\.(\\d+)\\.?$`).exec(ref.trim());
  return m ? Number(m[1]) : null;
}

function accessPointFor(device: RawDevice, ssidIndex: number): number | null {
  for (const ap of instanceIndexes(device, `${TR181_ROOT}.WiFi.AccessPoint`)) {
    if (refIndex(textAt(device, `${TR181_ROOT}.WiFi.AccessPoint.${ap}.SSIDReference`), "SSID") === ssidIndex) return ap;
  }
  return null;
}

function wifiTr181(device: RawDevice): AcsWifiEntry[] {
  const out: AcsWifiEntry[] = [];
  for (const i of instanceIndexes(device, `${TR181_ROOT}.WiFi.SSID`)) {
    const base = `${TR181_ROOT}.WiFi.SSID.${i}`;
    const ssid = textAt(device, `${base}.SSID`);
    if (!ssid) continue;
    const radio = refIndex(textAt(device, `${base}.LowerLayers`), "Radio");
    const radioBase = radio !== null ? `${TR181_ROOT}.WiFi.Radio.${radio}` : null;
    const standard = radioBase ? textAt(device, `${radioBase}.OperatingStandards`) : null;
    const ap = accessPointFor(device, i);
    out.push({
      index: i,
      band: (radioBase && bandFromFrequency(textAt(device, `${radioBase}.OperatingFrequencyBand`))) || bandFromStandard(standard) || (radio !== null && radio >= 2 ? "5" : "2.4"),
      ssid,
      enabled: boolAt(device, `${base}.Enable`),
      channel: radioBase ? numberAt(device, `${radioBase}.Channel`) : null,
      standard,
      clientCount: ap !== null ? numberAt(device, `${TR181_ROOT}.WiFi.AccessPoint.${ap}.AssociatedDeviceNumberOfEntries`) : null,
    });
  }
  return out;
}

function wanTr181(device: RawDevice): AcsWanEntry[] {
  const out: AcsWanEntry[] = [];
  const ipOfPpp = new Map<number, string>();
  const pppCarriers = new Set<number>();
  for (const j of instanceIndexes(device, `${TR181_ROOT}.IP.Interface`)) {
    const base = `${TR181_ROOT}.IP.Interface.${j}`;
    const lower = refIndex(textAt(device, `${base}.LowerLayers`), "Interface");
    const lowerIsPpp = /PPP\.Interface/i.test(textAt(device, `${base}.LowerLayers`) ?? "");
    if (lowerIsPpp && lower !== null) {
      pppCarriers.add(j);
      const ip = textAt(device, `${base}.IPv4Address.1.IPAddress`);
      if (ip && ip !== "0.0.0.0") ipOfPpp.set(lower, ip);
    }
  }
  for (const i of instanceIndexes(device, `${TR181_ROOT}.PPP.Interface`)) {
    const base = `${TR181_ROOT}.PPP.Interface.${i}`;
    const status = textAt(device, `${base}.Status`);
    out.push({
      name: textAt(device, `${base}.Name`) ?? textAt(device, `${base}.Alias`),
      kind: "pppoe",
      status,
      connected: isConnectedStatus(status),
      username: textAt(device, `${base}.Username`),
      externalIp: ipOfPpp.get(i) ?? textAt(device, `${base}.IPCP.LocalIPAddress`),
      uptimeSec: numberAt(device, `${base}.LastChange`),
      lastError: textAt(device, `${base}.LastConnectionError`),
    });
  }
  for (const j of instanceIndexes(device, `${TR181_ROOT}.IP.Interface`)) {
    if (pppCarriers.has(j)) continue;
    const base = `${TR181_ROOT}.IP.Interface.${j}`;
    const name = textAt(device, `${base}.Name`) ?? textAt(device, `${base}.Alias`);
    if (!name || !/wan|internet|ipoe|dhcp/i.test(name)) continue; // antarmuka LAN/loopback bukan WAN
    const status = textAt(device, `${base}.Status`);
    const ip = textAt(device, `${base}.IPv4Address.1.IPAddress`);
    out.push({ name, kind: "ip", status, connected: isConnectedStatus(status), username: null, externalIp: ip && ip !== "0.0.0.0" ? ip : null, uptimeSec: null, lastError: null });
  }
  return out;
}

function hostsTr181(device: RawDevice): AcsHost[] {
  const out: AcsHost[] = [];
  for (const i of instanceIndexes(device, `${TR181_ROOT}.Hosts.Host`)) {
    const base = `${TR181_ROOT}.Hosts.Host.${i}`;
    out.push({
      mac: normalizeMac(textAt(device, `${base}.PhysAddress`)),
      ip: textAt(device, `${base}.IPAddress`),
      name: textAt(device, `${base}.HostName`),
      medium: hostMedium(textAt(device, `${base}.Layer1Interface`), textAt(device, `${base}.InterfaceType`), textAt(device, `${base}.AssociatedDevice`)),
      active: boolAt(device, `${base}.Active`),
    });
  }
  return out;
}

function opticalTr181(device: RawDevice): AcsOptical | null {
  const base = `${TR181_ROOT}.Optical.Interface`;
  for (const i of instanceIndexes(device, base)) {
    // TR-181: OpticalSignalLevel & TransmitOpticalLevel dalam satuan 0,001 dBm
    const rx = normalizeOpticalDbm(numberAt(device, `${base}.${i}.OpticalSignalLevel`), 0.001);
    const tx = normalizeOpticalDbm(numberAt(device, `${base}.${i}.TransmitOpticalLevel`), 0.001);
    if (rx !== null || tx !== null) return { rxDbm: rx, txDbm: tx, temperatureC: null };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ringkasan
// ---------------------------------------------------------------------------

export interface AcsDeviceSummary {
  /** _id GenieACS (biasanya "<OUI>-<ProductClass>-<SerialNumber>", di-URL-encode saat dipakai di path). */
  acsId: string;
  lastInformAt: Date | null;
  registeredAt: Date | null;
  tags: string[];
  snapshot: AcsSnapshot;
}

/** Ringkas dokumen perangkat NBI. Mengembalikan null bila dokumen tidak punya _id. */
export function summarizeDevice(device: RawDevice): AcsDeviceSummary | null {
  const acsId = typeof device._id === "string" && device._id ? device._id : null;
  if (!acsId) return null;
  const model = detectDataModel(device);
  const root = model === "tr181" ? TR181_ROOT : TR098_ROOT;
  const id = (typeof device._deviceId === "object" && device._deviceId !== null ? device._deviceId : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

  const hostsAll = model === "tr181" ? hostsTr181(device) : model === "tr098" ? hostsTr098(device) : [];
  const info = `${root}.DeviceInfo`;
  const snapshot: AcsSnapshot = {
    dataModel: model,
    manufacturer: str(id._Manufacturer) ?? textAt(device, `${info}.Manufacturer`),
    oui: str(id._OUI) ?? textAt(device, `${info}.ManufacturerOUI`),
    productClass: str(id._ProductClass) ?? textAt(device, `${info}.ProductClass`) ?? textAt(device, `${info}.ModelName`),
    serialNumber: str(id._SerialNumber) ?? textAt(device, `${info}.SerialNumber`),
    softwareVersion: textAt(device, `${info}.SoftwareVersion`),
    hardwareVersion: textAt(device, `${info}.HardwareVersion`),
    uptimeSec: numberAt(device, `${info}.UpTime`),
    wifi: model === "tr181" ? wifiTr181(device) : model === "tr098" ? wifiTr098(device) : [],
    wan: model === "tr181" ? wanTr181(device) : model === "tr098" ? wanTr098(device) : [],
    hosts: hostsAll.slice(0, ACS_MAX_HOSTS),
    hostCount: hostsAll.length,
    optical: model === "tr181" ? opticalTr181(device) : model === "tr098" ? opticalTr098(device) : null,
  };
  const tags = Array.isArray(device._tags) ? device._tags.filter((t): t is string => typeof t === "string").slice(0, 20) : [];
  return {
    acsId,
    lastInformAt: parseDateField(device._lastInform),
    registeredAt: parseDateField(device._registered),
    tags,
    snapshot,
  };
}

/** Username PPPoE yang terbaca di WAN ONT (untuk penautan). */
export function pppoeUsernamesOf(snapshot: Pick<AcsSnapshot, "wan">): string[] {
  return [...new Set(snapshot.wan.filter((w) => w.kind === "pppoe" && w.username).map((w) => w.username!))];
}

// ---------------------------------------------------------------------------
// Rencana ganti WiFi
// ---------------------------------------------------------------------------

export type ParameterValue = [name: string, value: string | number | boolean, type: string];

export interface WifiWriteTarget {
  band: AcsBand;
  index: number;
  ssidPath: string;
  keyPath: string | null;
}

export interface WifiWritePlan {
  values: ParameterValue[];
  targets: WifiWriteTarget[];
  /** Parameter yang dibaca ulang untuk verifikasi SSID. */
  verifyPaths: { path: string; expected: string }[];
}

interface WifiChangeInput {
  ssid?: string | null;
  password?: string | null;
  band: "all" | "2.4" | "5";
}

/** Entri utama per band: nomor terkecil yang aktif (atau terkecil bila semuanya nonaktif). */
export function primaryWifiEntries(wifi: readonly AcsWifiEntry[]): Partial<Record<"2.4" | "5", AcsWifiEntry>> {
  const out: Partial<Record<"2.4" | "5", AcsWifiEntry>> = {};
  for (const band of ["2.4", "5"] as const) {
    const inBand = wifi.filter((w) => w.band === band).sort((a, b) => a.index - b.index);
    const pick = inBand.find((w) => w.enabled !== false) ?? inBand[0];
    if (pick) out[band] = pick;
  }
  return out;
}

function tr098Base(device: RawDevice, index: number): string | null {
  // index > 100 berarti LANDevice kedua (lihat wifiTr098)
  const lan = index > 100 ? Math.floor(index / 100) : 1;
  const i = index > 100 ? index % 100 : index;
  const base = `${TR098_ROOT}.LANDevice.${lan}.WLANConfiguration.${i}`;
  return nodeAt(device, base) ? base : null;
}

/**
 * Susun parameter yang harus ditulis untuk mengganti SSID/password WiFi utama di band yang dipilih.
 * Hanya SSID dan KeyPassphrase yang disentuh. Mengubah Enable, keamanan, atau SSID tamu/hotspot tidak mungkin.
 * Melempar GenieAcsError("unsupported") bila ONT tidak punya target yang cocok.
 */
export function planWifiChange(device: RawDevice, input: WifiChangeInput): WifiWritePlan {
  const summary = summarizeDevice(device);
  if (!summary || summary.snapshot.dataModel === "unknown") throw new GenieAcsError("unsupported", "Model data ONT tidak dikenali (bukan TR-098/TR-181)");
  const { snapshot } = summary;
  const primary = primaryWifiEntries(snapshot.wifi);
  const bands = input.band === "all" ? (["2.4", "5"] as const) : ([input.band] as const);
  const values: ParameterValue[] = [];
  const targets: WifiWriteTarget[] = [];
  const verifyPaths: { path: string; expected: string }[] = [];

  for (const band of bands) {
    const entry = primary[band];
    if (!entry) {
      if (input.band === "all") continue; // ONT satu band: lewati yang tidak ada
      throw new GenieAcsError("unsupported", `ONT tidak punya SSID ${band} GHz`);
    }
    let ssidPath: string;
    let keyPath: string | null = null;
    if (snapshot.dataModel === "tr098") {
      const base = tr098Base(device, entry.index);
      if (!base) continue;
      ssidPath = `${base}.SSID`;
      const candidates = [`${base}.PreSharedKey.1.KeyPassphrase`, `${base}.KeyPassphrase`];
      keyPath = candidates.find((p) => nodeAt(device, p)) ?? null;
    } else {
      ssidPath = `${TR181_ROOT}.WiFi.SSID.${entry.index}.SSID`;
      const ap = accessPointFor(device, entry.index);
      const p = ap !== null ? `${TR181_ROOT}.WiFi.AccessPoint.${ap}.Security.KeyPassphrase` : null;
      keyPath = p && nodeAt(device, p) ? p : null;
    }
    if (input.ssid) {
      values.push([ssidPath, input.ssid, "xsd:string"]);
      verifyPaths.push({ path: ssidPath, expected: input.ssid });
    }
    if (input.password) {
      if (!keyPath) throw new GenieAcsError("unsupported", `ONT tidak menyediakan parameter password WiFi untuk ${band} GHz`);
      values.push([keyPath, input.password, "xsd:string"]);
    }
    targets.push({ band, index: entry.index, ssidPath, keyPath });
  }
  if (targets.length === 0 || values.length === 0) throw new GenieAcsError("unsupported", "Tidak ada SSID WiFi yang bisa diubah pada ONT ini");
  return { values, targets, verifyPaths };
}

/** Parameter yang dibaca ulang (getParameterValues) untuk menyegarkan data WiFi/klien/WAN satu ONT. */
export function refreshParameterNames(model: AcsDataModel): string[] {
  if (model === "tr181") return [`${TR181_ROOT}.WiFi.SSID.`, `${TR181_ROOT}.Hosts.Host.`, `${TR181_ROOT}.PPP.Interface.`, `${TR181_ROOT}.DeviceInfo.UpTime`];
  return [
    `${TR098_ROOT}.LANDevice.1.WLANConfiguration.`,
    `${TR098_ROOT}.LANDevice.1.Hosts.Host.`,
    `${TR098_ROOT}.WANDevice.1.WANConnectionDevice.`,
    `${TR098_ROOT}.DeviceInfo.UpTime`,
  ];
}
