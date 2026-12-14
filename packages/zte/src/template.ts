/**
 * Template provisioning ONU ZTE C320/C300, porting dari sheet lama (disanitasi).
 *
 * - Parameter ditulis {{nama_parameter}}; daftar lengkap di PROVISIONING_PARAMS.
 * - Per model ONT bisa memakai template sendiri (kolom ont_models.provisioningTemplate);
 *   null/kosong = DEFAULT_PROVISIONING_TEMPLATE. Setiap baris (mentah DAN hasil render) wajib
 *   lolos daftar putih ALLOWED_TEMPLATE_COMMANDS.
 * - Semua nilai divalidasi ketat (lihat validation.ts) sehingga nilai berisi baris baru, "?",
 *   spasi, atau karakter kontrol tidak bisa menyisipkan perintah CLI lain.
 * - Password PPPoE disamarkan di `preview`; `commands` berisi nilai asli dan hanya boleh
 *   dikirim ke OLT, tidak boleh di-log atau dikirim ke browser.
 */
import { buildHotspotSsid } from "@omvi/core";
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
  // Simpan konfigurasi ke flash OLT otomatis setelah provisioning (keputusan owner 14 Des 2026).
  "write",
].join("\n");

/** Default lama: tipe ONU "ALL" (profil ONU generik di OLT). */
export const DEFAULT_ONU_TYPE = "ALL";

/** Batas wajar supaya template rusak/berbahaya dari editor tidak dikirim ke OLT. */
const MAX_TEMPLATE_LENGTH = 10_000;
const MAX_TEMPLATE_LINES = 200;

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/** ONU yang sedang diprovisioning. Di template mentah berupa placeholder-nya ("{{pon}}", ...). */
export interface CommandTarget {
  pon: string;
  onuIndex: string;
  sn: string;
}

const TEMPLATE_TARGET: CommandTarget = { pon: "{{pon}}", onuIndex: "{{onu_index}}", sn: "{{sn}}" };

export interface TemplateCommandRule {
  /** Kata perintah, ditulis LENGKAP dalam huruf kecil dan dicocokkan persis. */
  command: string;
  /** Bentuk yang diizinkan (untuk pesan error dan bantuan editor template). */
  usage: string;
  /** Cek sisa baris setelah kata perintah (spasi sudah dirapikan; "" bila tanpa argumen). */
  args: (rest: string, target: CommandTarget) => boolean;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const noArgs = (rest: string) => rest === "";
const someArgs = (rest: string) => rest !== "";
const terminalArg = (rest: string) => rest === "t" || rest === "terminal";
const withArgs = (command: string): TemplateCommandRule => ({ command, usage: `${command} ...`, args: someArgs });
const alone = (command: string): TemplateCommandRule => ({ command, usage: command, args: noArgs });

/**
 * DAFTAR PUTIH perintah template provisioning (template override per model ONT bisa diedit dari
 * aplikasi). Baris yang kata pertamanya tidak ada di sini ditolak. Daftar hitam tidak cukup karena
 * CLI ZTE menerima singkatan unik ("relo" = reload, "no on 5" = no onu 5). Kata pertama tidak boleh
 * berupa variabel, dan interface/pon-onu-mng/onu hanya boleh menunjuk ONU yang sedang
 * diprovisioning lewat {{pon}}, {{onu_index}}, {{sn}}. Menambah perintah = ubah kode (direview).
 */
export const ALLOWED_TEMPLATE_COMMANDS: readonly TemplateCommandRule[] = [
  { command: "conf", usage: "conf t", args: terminalArg },
  { command: "configure", usage: "configure terminal", args: terminalArg },
  {
    command: "interface",
    usage: "interface gpon-olt_{{pon}} atau interface gpon-onu_{{pon}}:{{onu_index}}",
    args: (rest, t) => rest === `gpon-olt_${t.pon}` || rest === `gpon-onu_${t.pon}:${t.onuIndex}`,
  },
  {
    command: "pon-onu-mng",
    usage: "pon-onu-mng gpon-onu_{{pon}}:{{onu_index}}",
    args: (rest, t) => rest === `gpon-onu_${t.pon}:${t.onuIndex}`,
  },
  {
    command: "onu",
    usage: "onu {{onu_index}} type <tipe> sn {{sn}}",
    args: (rest, t) => new RegExp(`^${escapeRegExp(t.onuIndex)} type \\S+ sn ${escapeRegExp(t.sn)}( \\S+)*$`).test(rest),
  },
  // Mode interface ONU (gpon-onu_...).
  withArgs("name"),
  withArgs("description"),
  withArgs("tcont"),
  withArgs("gemport"),
  withArgs("service-port"),
  withArgs("vport-mode"),
  // Mode pon-onu-mng.
  withArgs("service"),
  withArgs("wan-ip"),
  { command: "vlan", usage: "vlan port ...", args: (rest) => /^port \S/.test(rest) },
  withArgs("ssid"),
  withArgs("security-mgmt"),
  withArgs("ip-host"),
  withArgs("dhcp-ip"),
  // Navigasi mode & simpan konfigurasi.
  alone("exit"),
  alone("end"),
  alone("write"),
];

export const COMMAND_RULES: ReadonlyMap<string, TemplateCommandRule> = new Map(ALLOWED_TEMPLATE_COMMANDS.map((rule) => [rule.command, rule]));

/**
 * Masalah satu baris perintah terhadap daftar putih, atau null bila diizinkan. Dipakai untuk
 * template mentah (target = placeholder) DAN hasil render (target = nilai sebenarnya).
 */
export function templateCommandProblem(line: string, target: CommandTarget): string | null {
  const normalized = line.trim().replace(/ +/g, " ");
  const space = normalized.indexOf(" ");
  const word = space === -1 ? normalized : normalized.slice(0, space);
  const rest = space === -1 ? "" : normalized.slice(space + 1);
  if (word.includes("{{") || word.includes("}}")) return "kata pertama (perintah) tidak boleh berisi variabel";
  const rule = COMMAND_RULES.get(word);
  if (!rule) return `perintah "${word.slice(0, 32)}" tidak diizinkan di template provisioning`;
  if (!rule.args(rest, target)) return `bentuk perintah "${word}" tidak diizinkan (yang boleh: ${rule.usage})`;
  return null;
}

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
    // Placeholder dirapikan dulu ("{{ pon }}" -> "{{pon}}") supaya cocok dengan bentuk di daftar putih.
    const problem = templateCommandProblem(
      line.replace(PLACEHOLDER, (_m, key: string) => `{{${key}}}`),
      TEMPLATE_TARGET,
    );
    if (problem !== null) errors.push(`Baris ${no}: ${problem}`);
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

  // Lapisan kedua: hasil akhir tetap harus satu baris aman per perintah dan tetap lolos daftar
  // putih (dengan target = ONU yang sedang diprovisioning).
  const target: CommandTarget = {
    pon: values.pon ?? TEMPLATE_TARGET.pon,
    onuIndex: values.onu_index ?? TEMPLATE_TARGET.onuIndex,
    sn: values.sn ?? TEMPLATE_TARGET.sn,
  };
  commands.forEach((cmd, i) => {
    if (findUnsafeCliChar(cmd) !== null || cmd.length > MAX_CLI_LINE_LENGTH) {
      throw new ZteValidationError([{ param: "template", message: `Perintah ke-${i + 1} tidak aman atau terlalu panjang` }]);
    }
    const problem = templateCommandProblem(cmd, target);
    if (problem !== null) throw new ZteValidationError([{ param: "template", message: `Perintah ke-${i + 1}: ${problem}` }]);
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

/** Isi setting "provisioning" (lihat SETTING_SCHEMAS di API) + nomor admin dari setting "company". */
export interface ProvisioningSettings {
  tcontProfile: string;
  pppoeVlan: number;
  hotspotVlan: number;
  vlanProfile: string;
  /** Template SSID hotspot, mis. "OMVI-{{nomor_admin}}" (lihat buildHotspotSsid di @omvi/core). */
  ssidTemplate: string;
  /** Nomor WhatsApp admin (company.adminWhatsapp). Kosong -> SSID "OMVI" + peringatan. */
  adminNumber?: string | null;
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
  /** Default: dari settings.ssidTemplate + settings.adminNumber. */
  hotspotSsid?: string;
}

/** SSID hotspot dari pengaturan (template + nomor admin) beserta peringatannya, untuk pratinjau & log. */
export function resolveHotspotSsid(
  settings: Pick<ProvisioningSettings, "ssidTemplate" | "adminNumber">,
  customerId: string,
): { ssid: string; warnings: string[] } {
  return buildHotspotSsid(settings.ssidTemplate, { adminNumber: settings.adminNumber, customerId });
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
    hotspotSsid: data.hotspotSsid ?? resolveHotspotSsid(settings, data.customerId).ssid,
  };
}
