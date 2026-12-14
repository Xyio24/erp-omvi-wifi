/**
 * Template provisioning ONU ZTE C320/C300, porting dari sheet lama (disanitasi).
 *
 * - Parameter ditulis {{nama_parameter}}; daftar lengkap di PROVISIONING_PARAMS.
 * - Per model ONT bisa memakai template sendiri (kolom ont_models.provisioningTemplate);
 *   null/kosong = DEFAULT_PROVISIONING_TEMPLATE.
 * - Semua nilai divalidasi ketat (lihat validation.ts) sehingga nilai berisi baris baru, "?",
 *   spasi, atau karakter kontrol tidak bisa menyisipkan perintah CLI lain.
 * - Password PPPoE disamarkan di `preview`; `commands` berisi nilai asli dan hanya boleh
 *   dikirim ke OLT, tidak boleh di-log atau dikirim ke browser.
 */
import { ZteValidationError, type ParamIssue } from "./errors";
import { MASK } from "./redact";
import {
  MAX_CLI_LINE_LENGTH,
  PROVISIONING_PARAMS,
  describeChar,
  findUnsafeCliChar,
  isProvisioningParamKey,
  validateParam,
  type ProvisioningParamKey,
} from "./validation";

export const DEFAULT_PROVISIONING_TEMPLATE = [
  "conf t",
  "interface gpon-olt_{{pon}}",
  "onu {{onu_index}} type {{onu_type}} sn {{sn}}",
  "exit",
  "interface gpon-onu_{{pon}}:{{onu_index}}",
  "name {{name}}",
  "description {{description}}",
  "tcont 1 profile {{tcont_profile}}",
  "gemport 1 tcont 1",
  "service-port 1 vport 1 user-vlan {{pppoe_vlan}} vlan {{pppoe_vlan}}",
  "service-port 2 vport 1 user-vlan {{hotspot_vlan}} vlan {{hotspot_vlan}}",
  "exit",
  "pon-onu-mng gpon-onu_{{pon}}:{{onu_index}}",
  "service pppoe gemport 1 vlan {{pppoe_vlan}}",
  "wan-ip 1 mode pppoe username {{pppoe_username}} password {{pppoe_password}} vlan-profile {{vlan_profile}} host 1",
  "service hotspot gemport 1 vlan {{hotspot_vlan}}",
  "vlan port wifi_0/4 mode tag vlan {{hotspot_vlan}}",
  "ssid auth wep wifi_0/4 open-system",
  "ssid ctrl wifi_0/4 name {{hotspot_ssid}}",
  "security-mgmt 1 state enable mode forward protocol web",
  "end",
].join("\n");

/** Default lama: tipe ONU "ALL" (profil ONU generik di OLT). */
export const DEFAULT_ONU_TYPE = "ALL";

/** Batas wajar supaya template rusak/berbahaya dari editor tidak dikirim ke OLT. */
const MAX_TEMPLATE_LENGTH = 10_000;
const MAX_TEMPLATE_LINES = 200;

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/**
 * Perintah yang tidak boleh ada di template provisioning (template override bisa diedit dari
 * aplikasi): restart/hapus konfigurasi, ubah akun & akses OLT, koneksi keluar dari OLT, dan
 * penghapusan ONU/interface. Dicocokkan dengan KATA pertama (mis. "ip" tidak mengenai "ip-host"),
 * tanpa membedakan huruf besar/kecil.
 */
export const FORBIDDEN_TEMPLATE_COMMANDS: readonly RegExp[] = [
  /^(reboot|reload|erase|delete|format|copy|rename|mkdir|rmdir|move|clear)(\s|$)/i,
  /^write\s+erase(\s|$)/i,
  /^(telnet|ssh|ping|traceroute|tftp|ftp|sftp)(\s|$)/i,
  /^(username|password|enable|aaa|snmp-server|line|ip|ipv6|card|system-name)(\s|$)/i,
  /^no\s+(onu|interface|username|aaa|snmp-server|ip|card|vlan)(\s|$)/i,
  /^(shutdown|debug)(\s|$)/i,
];

export interface ProvisioningInput {
  /** Port PON: "1/1/1" atau kode PON ERP "1.1.1". */
  pon: string;
  onuIndex: number;
  /** Default DEFAULT_ONU_TYPE ("ALL"). */
  onuType?: string;
  sn: string;
  /** Nama ONU tanpa spasi (pakai toOnuName untuk nama pelanggan). */
  name: string;
  /** Default lama: ID pelanggan. */
  description: string;
  tcontProfile: string;
  pppoeVlan: number;
  hotspotVlan: number;
  pppoeUsername: string;
  pppoePassword: string;
  vlanProfile: string;
  hotspotSsid: string;
}

const INPUT_FIELD: Record<ProvisioningParamKey, keyof ProvisioningInput> = {
  pon: "pon",
  onu_index: "onuIndex",
  onu_type: "onuType",
  sn: "sn",
  name: "name",
  description: "description",
  tcont_profile: "tcontProfile",
  pppoe_vlan: "pppoeVlan",
  hotspot_vlan: "hotspotVlan",
  pppoe_username: "pppoeUsername",
  pppoe_password: "pppoePassword",
  vlan_profile: "vlanProfile",
  hotspot_ssid: "hotspotSsid",
};

export interface TemplateInspection {
  ok: boolean;
  /** Pesan error per baris (bahasa Indonesia). */
  errors: string[];
  /** Variabel yang dipakai template, urut kemunculan pertama. */
  variables: ProvisioningParamKey[];
  /** Baris perintah (sudah di-trim, baris kosong dibuang). */
  lines: string[];
}

/** Periksa template (untuk editor template per model ONT dan sebelum render). */
export function validateProvisioningTemplate(template: string): TemplateInspection {
  const errors: string[] = [];
  const variables: ProvisioningParamKey[] = [];
  if (typeof template !== "string" || template.trim() === "") {
    return { ok: false, errors: ["Template kosong"], variables, lines: [] };
  }
  if (template.length > MAX_TEMPLATE_LENGTH) {
    return { ok: false, errors: [`Template terlalu panjang (maksimal ${MAX_TEMPLATE_LENGTH} karakter)`], variables, lines: [] };
  }

  const lines: string[] = [];
  template.split(/\r?\n/).forEach((rawLine, i) => {
    const line = rawLine.trim();
    if (line === "") return;
    const no = i + 1;
    const bad = findUnsafeCliChar(line);
    if (bad !== null) errors.push(`Baris ${no}: mengandung ${describeChar(bad)} yang tidak diizinkan`);
    for (const re of FORBIDDEN_TEMPLATE_COMMANDS) {
      const forbidden = re.exec(line);
      if (forbidden) {
        errors.push(`Baris ${no}: perintah "${forbidden[0].trim().replace(/\s+/g, " ")}" tidak diizinkan di template provisioning`);
        break;
      }
    }
    if (line.length > MAX_CLI_LINE_LENGTH) errors.push(`Baris ${no}: terlalu panjang (maksimal ${MAX_CLI_LINE_LENGTH} karakter)`);
    for (const m of line.matchAll(PLACEHOLDER)) {
      const key = m[1]!;
      if (!isProvisioningParamKey(key)) errors.push(`Baris ${no}: variabel tidak dikenal {{${key}}}`);
      else if (!variables.includes(key)) variables.push(key);
    }
    const rest = line.replace(PLACEHOLDER, "");
    if (rest.includes("{{") || rest.includes("}}")) errors.push(`Baris ${no}: penulisan variabel tidak lengkap (format {{nama}})`);
    lines.push(line);
  });

  if (lines.length > MAX_TEMPLATE_LINES) errors.push(`Template terlalu panjang (maksimal ${MAX_TEMPLATE_LINES} baris)`);
  return { ok: errors.length === 0, errors, variables, lines };
}

/** Template override per model ONT (ont_models.provisioningTemplate); kosong = template default. */
export function resolveProvisioningTemplate(override?: string | null): string {
  return typeof override === "string" && override.trim() !== "" ? override : DEFAULT_PROVISIONING_TEMPLATE;
}

export interface RenderedProvisioning {
  /** Perintah ASLI (berisi password). Hanya untuk dikirim ke OLT: jangan di-log/dikirim ke browser. */
  commands: string[];
  /** Perintah dengan password disamarkan: untuk pratinjau, audit, dan log. */
  preview: string[];
  /** Nilai rahasia yang harus disamarkan dari transcript sesi CLI. */
  secrets: string[];
  /** Nilai parameter yang dipakai (sudah dinormalisasi), rahasia disamarkan. */
  values: Partial<Record<ProvisioningParamKey, string>>;
  /** Sumber template. */
  source: "default" | "override";
}

export interface RenderOptions {
  /** Template override per model ONT; null/kosong = default. */
  template?: string | null;
}

/**
 * Render template provisioning. Melempar ZteValidationError (dengan daftar `issues`) bila
 * template rusak atau ada parameter yang tidak valid; tidak ada perintah yang dihasilkan sebagian.
 */
export function renderProvisioningTemplate(input: ProvisioningInput, options: RenderOptions = {}): RenderedProvisioning {
  const source = typeof options.template === "string" && options.template.trim() !== "" ? "override" : "default";
  const inspection = validateProvisioningTemplate(resolveProvisioningTemplate(options.template));
  if (!inspection.ok) {
    throw new ZteValidationError(inspection.errors.map((message) => ({ param: "template", message })));
  }

  const values: Partial<Record<ProvisioningParamKey, string>> = {};
  const issues: ParamIssue[] = [];
  for (const key of inspection.variables) {
    const raw = key === "onu_type" ? (input.onuType ?? DEFAULT_ONU_TYPE) : input[INPUT_FIELD[key]];
    const check = validateParam(key, raw);
    if (check.ok) values[key] = check.value;
    else issues.push({ param: key, message: check.message });
  }
  if (issues.length > 0) throw new ZteValidationError(issues);

  const fill = (masked: boolean) => (line: string) =>
    line.replace(PLACEHOLDER, (_m, key: string) => {
      const k = key as ProvisioningParamKey;
      return masked && PROVISIONING_PARAMS[k].secret ? MASK : values[k]!;
    });
  const commands = inspection.lines.map(fill(false));
  const preview = inspection.lines.map(fill(true));

  // Lapisan kedua: hasil akhir tetap harus satu baris aman per perintah.
  commands.forEach((cmd, i) => {
    if (findUnsafeCliChar(cmd) !== null || cmd.length > MAX_CLI_LINE_LENGTH) {
      throw new ZteValidationError([{ param: "template", message: `Perintah ke-${i + 1} tidak aman atau terlalu panjang` }]);
    }
  });

  const secrets: string[] = [];
  const shownValues: Partial<Record<ProvisioningParamKey, string>> = {};
  for (const key of inspection.variables) {
    const v = values[key]!;
    if (PROVISIONING_PARAMS[key].secret) {
      secrets.push(v);
      shownValues[key] = MASK;
    } else {
      shownValues[key] = v;
    }
  }
  return { commands, preview, secrets, values: shownValues, source };
}

/**
 * Nama pelanggan -> nama ONU tanpa spasi ("Pelanggan Contoh" -> "Pelanggan_Contoh").
 * Aksen dibuang, karakter selain huruf/angka/_ . - dihapus, maksimal 32 karakter.
 * Bila hasilnya kosong dipakai `fallback` (biasanya ID pelanggan).
 */
export function toOnuName(text: string, fallback = ""): string {
  const cleaned = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_.-]/g, "")
    .replace(/_{2,}/g, "_")
    .replace(/^[_.-]+/, "")
    .slice(0, 32)
    .replace(/[_.-]+$/, "");
  return cleaned || fallback.trim();
}

/** Isi setting "provisioning" (lihat SETTING_SCHEMAS di API). */
export interface ProvisioningSettings {
  tcontProfile: string;
  pppoeVlan: number;
  hotspotVlan: number;
  vlanProfile: string;
  ssidPrefix: string;
}

export interface CustomerProvisioningData {
  /** Kode PON ERP ("1.1.1") atau format CLI ("1/1/1"). */
  pon: string;
  onuIndex: number;
  sn: string;
  customerId: string;
  customerName: string;
  pppoeUsername: string;
  pppoePassword: string;
  /** Default DEFAULT_ONU_TYPE. */
  onuType?: string;
  /** Default: ssidPrefix + ID pelanggan (PERLU KONFIRMASI pemilik: format SSID hotspot). */
  hotspotSsid?: string;
}

/**
 * Susun input template dari data pelanggan + setting provisioning, memakai default lama:
 * tipe ONU "ALL", description = ID pelanggan, nama = nama pelanggan tanpa spasi.
 * Validasi tetap terjadi di renderProvisioningTemplate.
 */
export function buildProvisioningInput(data: CustomerProvisioningData, settings: ProvisioningSettings): ProvisioningInput {
  return {
    pon: data.pon,
    onuIndex: data.onuIndex,
    onuType: data.onuType ?? DEFAULT_ONU_TYPE,
    sn: data.sn,
    name: toOnuName(data.customerName, data.customerId),
    description: data.customerId,
    tcontProfile: settings.tcontProfile,
    pppoeVlan: settings.pppoeVlan,
    hotspotVlan: settings.hotspotVlan,
    pppoeUsername: data.pppoeUsername,
    pppoePassword: data.pppoePassword,
    vlanProfile: settings.vlanProfile,
    hotspotSsid: data.hotspotSsid ?? `${settings.ssidPrefix}${data.customerId}`,
  };
}
