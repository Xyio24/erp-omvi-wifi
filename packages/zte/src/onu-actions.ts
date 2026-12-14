/**
 * Aksi tulis ke OLT di luar provisioning awal (reboot ONU, ganti WiFi, ganti password PPPoE di ONU,
 * hapus ONU) dan PENJAGA SKRIP: daftar putih berstatus (mengikuti mode CLI) yang dipakai worker
 * SEBELUM mengirim apa pun ke OLT.
 *
 * Penjaga memastikan skrip:
 *  - hanya menyentuh SATU ONU target (port PON + nomor ONU yang sama di semua perintah),
 *  - tidak pernah berisi perintah di luar daftar (write erase, reload, reboot OLT, delete, copy, format,
 *    clear, shutdown, ... semuanya ditolak karena tidak ada di daftar, bukan karena daftar hitam),
 *  - "reboot" hanya sah di mode pon-onu-mng (reboot ONU), bukan di mode exec (reboot OLT),
 *  - "no onu N" hanya untuk ONU target dan hanya bila kebijakan mengizinkan (hapus ONU dari WO dismantle).
 */
import { ZteValidationError } from "./errors";
import { gponOltInterface, gponOnuInterface, normalizePon, assertOnuIndex } from "./pon";
import { templateCommandProblem, type CommandTarget } from "./template";
import {
  MAX_CLI_LINE_LENGTH,
  describeChar,
  findUnsafeCliChar,
  validateParam,
} from "./validation";

// ---------------------------------------------------------------------------
// Pembuat perintah
// ---------------------------------------------------------------------------

/** Port WiFi pelanggan di ONU ZTE (wifi_0/4 dipakai hotspot). */
export const CUSTOMER_WIFI_PORT = "wifi_0/1";

const SSID_CHARS = /^[A-Za-z0-9_.\-@+]+$/;
const PASSWORD_FORBIDDEN = new Set(["?", '"', "'", "\\", "|", "`"]);

function fail(param: string, message: string): never {
  throw new ZteValidationError([{ param, message }]);
}

/** Reboot satu ONU (BUKAN reboot OLT): mode pon-onu-mng, perintah "reboot". */
export function buildOnuRebootCommands(pon: string, onuIndex: number): string[] {
  return ["conf t", `pon-onu-mng ${gponOnuInterface(pon, onuIndex)}`, "reboot", "end"];
}

export interface OnuWifiChange {
  /** SSID baru (tanpa spasi). Kosong = tidak diubah. */
  ssid?: string | null;
  /** Password WiFi baru, 8-63 karakter. Kosong = tidak diubah. */
  password?: string | null;
}

export function validateWifiSsid(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") fail("wifi_ssid", "SSID wajib diisi");
  const value = raw.trim();
  if (value.length > 32) fail("wifi_ssid", "SSID maksimal 32 karakter");
  for (const ch of value) {
    if (!SSID_CHARS.test(ch)) fail("wifi_ssid", `SSID mengandung ${describeChar(ch)} yang tidak diizinkan (boleh: huruf, angka, _ . - @ +; tanpa spasi)`);
  }
  return value;
}

export function validateWifiPassword(raw: unknown): string {
  if (typeof raw !== "string" || raw === "") fail("wifi_password", "Password WiFi wajib diisi");
  if (raw.length < 8 || raw.length > 63) fail("wifi_password", "Password WiFi harus 8-63 karakter");
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (ch.length !== 1 || c < 0x21 || c > 0x7e || PASSWORD_FORBIDDEN.has(ch)) {
      fail("wifi_password", "Password WiFi mengandung karakter yang tidak diizinkan (boleh: ASCII tanpa spasi, ? \" ' \\ | `)");
    }
  }
  return raw;
}

/** Ganti SSID dan/atau password WiFi pelanggan, lalu simpan konfigurasi ("write"). */
export function buildOnuWifiCommands(pon: string, onuIndex: number, change: OnuWifiChange): string[] {
  const ssid = change.ssid ? validateWifiSsid(change.ssid) : null;
  const password = change.password ? validateWifiPassword(change.password) : null;
  if (ssid === null && password === null) fail("wifi", "Isi SSID atau password WiFi yang baru");
  const lines = ["conf t", `pon-onu-mng ${gponOnuInterface(pon, onuIndex)}`];
  if (ssid !== null) lines.push(`ssid ctrl ${CUSTOMER_WIFI_PORT} name ${ssid}`);
  if (password !== null) lines.push(`ssid auth wpa ${CUSTOMER_WIFI_PORT} wpa2-psk key ${password}`);
  lines.push("end", "write");
  return lines;
}

export interface PppoeRotationCommandInput {
  username: string;
  password: string;
  vlanProfile: string;
}

/**
 * Perbarui username/password PPPoE di WAN ONU (wan-ip 1) lalu simpan konfigurasi. Memakai bentuk yang sama
 * dengan template provisioning, sehingga ONU yang sudah ada hanya berganti password.
 */
export function buildPppoeRotationCommands(pon: string, onuIndex: number, input: PppoeRotationCommandInput): string[] {
  const issues: { param: string; message: string }[] = [];
  const check = (key: "pppoe_username" | "pppoe_password" | "vlan_profile", raw: string) => {
    const r = validateParam(key, raw);
    if (r.ok) return r.value;
    issues.push({ param: key, message: r.message });
    return "";
  };
  const username = check("pppoe_username", input.username);
  const password = check("pppoe_password", input.password);
  const vlanProfile = check("vlan_profile", input.vlanProfile);
  if (issues.length > 0) throw new ZteValidationError(issues);
  return [
    "conf t",
    `pon-onu-mng ${gponOnuInterface(pon, onuIndex)}`,
    `wan-ip 1 mode pppoe username ${username} password ${password} vlan-profile ${vlanProfile} host 1`,
    "end",
    "write",
  ];
}

/** Hapus registrasi ONU dari port PON lalu simpan konfigurasi. */
export function buildOnuRemoveScript(pon: string, onuIndex: number): string[] {
  assertOnuIndex(onuIndex);
  return ["conf t", `interface ${gponOltInterface(pon)}`, `no onu ${onuIndex}`, "end", "write"];
}

// ---------------------------------------------------------------------------
// Penjaga skrip
// ---------------------------------------------------------------------------

export interface OltScriptTarget {
  /** "1/1/1" atau "1.1.1". */
  pon: string;
  onuIndex: number;
  /** Wajib hanya bila skrip mendaftarkan ONU ("onu N type T sn SN"). */
  sn?: string;
}

export interface OltScriptPolicy {
  /** Izinkan "no onu <target>" (hapus ONU; hanya dari WO dismantle). Default tidak. */
  allowRemove?: boolean;
  /** Izinkan "reboot" di mode pon-onu-mng (reboot ONU). Default tidak. */
  allowReboot?: boolean;
}

type Mode = "exec" | "config" | "if-olt" | "if-onu" | "onu-mng";

const IF_ONU_WORDS = new Set(["name", "description", "tcont", "gemport", "service-port", "vport-mode"]);
const ONU_MNG_WORDS = new Set(["service", "wan-ip", "vlan", "ssid", "security-mgmt", "ip-host", "dhcp-ip"]);

/** Perintah baca yang sah di mode exec (argumen sudah dibatasi ke port/ONU target). */
function execReadProblem(cmd: string, pon: string, onuIndex: number): string | null {
  const olt = `gpon-olt_${pon}`;
  const onu = `gpon-onu_${pon}:${onuIndex}`;
  const allowed = [
    "terminal length 0",
    "show gpon onu uncfg",
    `show gpon onu uncfg ${olt}`,
    `show gpon onu state ${olt}`,
    `show running-config interface ${olt}`,
    `show pon power attenuation ${onu}`,
    `show gpon onu detail-info ${onu}`,
    `show onu running config ${onu}`,
  ];
  return allowed.includes(cmd) ? null : `perintah "${cmd.slice(0, 40)}" tidak diizinkan di mode exec`;
}

/**
 * Periksa seluruh skrip. Mengembalikan daftar masalah (kosong = aman dikirim). Mode CLI dilacak baris
 * demi baris, jadi kata yang sama bisa sah di satu mode dan terlarang di mode lain (mis. "reboot").
 */
export function checkOltScript(lines: readonly string[], target: OltScriptTarget, policy: OltScriptPolicy = {}): string[] {
  const problems: string[] = [];
  let pon: string;
  try {
    pon = normalizePon(target.pon);
    assertOnuIndex(target.onuIndex);
  } catch (e) {
    return [e instanceof ZteValidationError ? e.issues[0]!.message : "target ONU tidak valid"];
  }
  const idx = target.onuIndex;
  const cmdTarget: CommandTarget = { pon, onuIndex: String(idx), sn: target.sn ?? "" };
  const onuIf = `gpon-onu_${pon}:${idx}`;
  const oltIf = `gpon-olt_${pon}`;
  let mode: Mode = "exec";

  lines.forEach((raw, i) => {
    const no = i + 1;
    const bad = typeof raw === "string" ? findUnsafeCliChar(raw) : "?";
    if (typeof raw !== "string" || raw.trim() === "" || bad !== null || raw.length > MAX_CLI_LINE_LENGTH) {
      problems.push(`Baris ${no}: kosong, terlalu panjang, atau mengandung karakter terlarang`);
      return;
    }
    const cmd = raw.trim().replace(/ +/g, " ");
    const space = cmd.indexOf(" ");
    const word = (space === -1 ? cmd : cmd.slice(0, space)).toLowerCase();
    const rest = space === -1 ? "" : cmd.slice(space + 1);
    const refuse = (why: string) => problems.push(`Baris ${no}: ${why}`);

    if (word === "end" && rest === "") {
      mode = "exec";
      return;
    }
    if (word === "exit" && rest === "") {
      if (mode === "exec") return refuse('"exit" di mode exec akan memutus sesi OLT');
      mode = mode === "config" ? "exec" : "config";
      return;
    }

    switch (mode) {
      case "exec": {
        if ((word === "conf" && rest === "t") || (word === "configure" && rest === "terminal")) {
          mode = "config";
          return;
        }
        if (cmd === "write") return;
        const readProblem = execReadProblem(cmd, pon, idx);
        if (readProblem !== null) refuse(readProblem);
        return;
      }
      case "config": {
        if (word === "interface" && rest === oltIf) {
          mode = "if-olt";
          return;
        }
        if (word === "interface" && rest === onuIf) {
          mode = "if-onu";
          return;
        }
        if (word === "pon-onu-mng" && rest === onuIf) {
          mode = "onu-mng";
          return;
        }
        refuse(`"${cmd.slice(0, 40)}" tidak diizinkan: hanya boleh masuk ke ONU target (${onuIf})`);
        return;
      }
      case "if-olt": {
        if (word === "no") {
          if (!policy.allowRemove) return refuse('"no onu" tidak diizinkan untuk aksi ini');
          if (rest === `onu ${idx}`) return;
          return refuse(`"no onu" hanya boleh untuk ONU target (${idx})`);
        }
        if (word === "onu") {
          if (!target.sn) return refuse("pendaftaran ONU butuh SN target");
          const p = templateCommandProblem(cmd, cmdTarget);
          if (p !== null) refuse(p);
          return;
        }
        refuse(`"${cmd.slice(0, 40)}" tidak diizinkan di interface ${oltIf}`);
        return;
      }
      case "if-onu": {
        if (!IF_ONU_WORDS.has(word)) return refuse(`"${word}" tidak diizinkan di interface ONU`);
        const p = templateCommandProblem(cmd, cmdTarget);
        if (p !== null) refuse(p);
        return;
      }
      case "onu-mng": {
        if (word === "reboot" && rest === "") {
          if (!policy.allowReboot) refuse('"reboot" tidak diizinkan untuk aksi ini');
          return;
        }
        if (!ONU_MNG_WORDS.has(word)) return refuse(`"${word}" tidak diizinkan di mode pon-onu-mng`);
        const p = templateCommandProblem(cmd, cmdTarget);
        if (p !== null) refuse(p);
        return;
      }
    }
  });
  return problems;
}

/** Lempar ZteValidationError bila skrip tidak lolos penjaga. */
export function assertOltScript(lines: readonly string[], target: OltScriptTarget, policy: OltScriptPolicy = {}): void {
  const problems = checkOltScript(lines, target, policy);
  if (problems.length > 0) throw new ZteValidationError(problems.map((message) => ({ param: "script", message })));
}
