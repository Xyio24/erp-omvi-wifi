import { describe, expect, it } from "vitest";
import {
  MASK,
  ZteValidationError,
  assertOltScript,
  buildOnuRebootCommands,
  buildOnuRemoveScript,
  buildOnuWifiCommands,
  buildPppoeRotationCommands,
  checkOltScript,
  maskCliSecrets,
  parseOnuRunningConfig,
  redactCliText,
  renderProvisioningTemplate,
  showOnuRunningConfigCommand,
} from "../src";

const TARGET = { pon: "1/1/1", onuIndex: 5, sn: "ZTEG00000001" };
const PASSWORD = "Rahasia#Uji-123";

function rendered() {
  return renderProvisioningTemplate({
    pon: "1.1.1",
    onuIndex: 5,
    sn: "ZTEG00000001",
    name: "Pelanggan_Contoh",
    description: "TSTM-0001",
    tcontProfile: "100M",
    pppoeVlan: 666,
    hotspotVlan: 999,
    pppoeUsername: "tstm0001",
    pppoePassword: PASSWORD,
    vlanProfile: "omvinet666",
    hotspotSsid: "OMVI-TSTM-0001",
  });
}

describe("pembuat perintah aksi ONU", () => {
  it("reboot hanya menunjuk satu ONU di mode pon-onu-mng", () => {
    expect(buildOnuRebootCommands("1.1.1", 5)).toEqual(["conf t", "pon-onu-mng gpon-onu_1/1/1:5", "reboot", "end"]);
    expect(() => buildOnuRebootCommands("1.1.1", 0)).toThrow(ZteValidationError);
    expect(() => buildOnuRebootCommands("1.1.1", 129)).toThrow(ZteValidationError);
  });

  it("WiFi: SSID/password divalidasi, disimpan dengan write", () => {
    const cmds = buildOnuWifiCommands("1/1/1", 5, { ssid: "WiFi_Contoh", password: "KataSandi123" });
    expect(cmds).toEqual([
      "conf t",
      "pon-onu-mng gpon-onu_1/1/1:5",
      "ssid ctrl wifi_0/1 name WiFi_Contoh",
      "ssid auth wpa wifi_0/1 wpa2-psk key KataSandi123",
      "end",
      "write",
    ]);
    expect(() => buildOnuWifiCommands("1/1/1", 5, {})).toThrow(/SSID atau password/);
    expect(() => buildOnuWifiCommands("1/1/1", 5, { ssid: "Ada Spasi" })).toThrow(ZteValidationError);
    expect(() => buildOnuWifiCommands("1/1/1", 5, { ssid: "A\nreload" })).toThrow(ZteValidationError);
    expect(() => buildOnuWifiCommands("1/1/1", 5, { password: "pendek" })).toThrow(/8-63/);
    expect(() => buildOnuWifiCommands("1/1/1", 5, { password: "sandi?bantuan1" })).toThrow(ZteValidationError);
  });

  it("rotasi PPPoE menulis ulang wan-ip 1 lalu write", () => {
    const cmds = buildPppoeRotationCommands("1.1.1", 5, { username: "tstm0001", password: PASSWORD, vlanProfile: "omvinet666" });
    expect(cmds[2]).toBe(`wan-ip 1 mode pppoe username tstm0001 password ${PASSWORD} vlan-profile omvinet666 host 1`);
    expect(cmds.at(-1)).toBe("write");
    expect(() => buildPppoeRotationCommands("1.1.1", 5, { username: "tstm0001", password: "a b", vlanProfile: "x" })).toThrow(ZteValidationError);
  });

  it("perintah baca konfigurasi ONU", () => {
    expect(showOnuRunningConfigCommand("1.1.1", 5)).toBe("show onu running config gpon-onu_1/1/1:5");
  });
});

describe("penjaga skrip OLT (daftar putih berstatus)", () => {
  it("template provisioning bawaan (diakhiri write) lolos", () => {
    expect(checkOltScript(rendered().commands, TARGET)).toEqual([]);
  });

  it("skrip reboot/WiFi/rotasi/hapus yang dibuat sistem lolos dengan kebijakan yang sesuai", () => {
    expect(checkOltScript(buildOnuRebootCommands("1/1/1", 5), TARGET, { allowReboot: true })).toEqual([]);
    expect(checkOltScript(buildOnuWifiCommands("1/1/1", 5, { ssid: "WiFi_Contoh" }), TARGET)).toEqual([]);
    expect(checkOltScript(buildPppoeRotationCommands("1/1/1", 5, { username: "tstm0001", password: PASSWORD, vlanProfile: "omvinet666" }), TARGET)).toEqual([]);
    expect(checkOltScript(buildOnuRemoveScript("1/1/1", 5), TARGET, { allowRemove: true })).toEqual([]);
  });

  it("reboot ONU tidak lolos tanpa kebijakan allowReboot, reboot OLT (mode exec) tidak pernah lolos", () => {
    expect(checkOltScript(buildOnuRebootCommands("1/1/1", 5), TARGET)[0]).toMatch(/reboot/);
    expect(checkOltScript(["reboot"], TARGET, { allowReboot: true })[0]).toMatch(/exec/);
    expect(checkOltScript(["conf t", "reboot"], TARGET, { allowReboot: true })).not.toEqual([]);
  });

  it("perintah berbahaya ditolak: write erase, reload, delete, copy, format, clear, shutdown", () => {
    for (const bad of ["write erase", "write memory", "erase flash", "reload", "relo", "delete flash:config", "copy running-config tftp", "format flash", "clear gpon onu", "shutdown", "no shutdown", "logout"]) {
      expect(checkOltScript([bad], TARGET, { allowReboot: true, allowRemove: true }), bad).not.toEqual([]);
      expect(checkOltScript(["conf t", bad], TARGET, { allowReboot: true, allowRemove: true }), `config: ${bad}`).not.toEqual([]);
    }
  });

  it("hanya ONU target yang boleh disentuh", () => {
    expect(checkOltScript(["conf t", "interface gpon-onu_1/1/1:6"], TARGET)).not.toEqual([]);
    expect(checkOltScript(["conf t", "pon-onu-mng gpon-onu_1/1/2:5", "reboot"], TARGET, { allowReboot: true })).not.toEqual([]);
    expect(checkOltScript(["conf t", "interface gpon-olt_1/1/2"], TARGET)).not.toEqual([]);
    expect(checkOltScript(["conf t", "interface gpon-olt_1/1/1", "no onu 6"], TARGET, { allowRemove: true })).not.toEqual([]);
    expect(checkOltScript(["conf t", "interface gpon-olt_1/1/1", "no onu 5"], TARGET)[0]).toMatch(/tidak diizinkan/);
    expect(checkOltScript(["conf t", "interface gpon-olt_1/1/1", "no onu 5"], TARGET, { allowRemove: true })).toEqual([]);
    // pendaftaran ONU lain / SN lain ditolak
    expect(checkOltScript(["conf t", "interface gpon-olt_1/1/1", "onu 6 type ALL sn ZTEG00000001"], TARGET)).not.toEqual([]);
    expect(checkOltScript(["conf t", "interface gpon-olt_1/1/1", "onu 5 type ALL sn ZTEG00000002"], TARGET)).not.toEqual([]);
    expect(checkOltScript(["conf t", "interface gpon-olt_1/1/1", "onu 5 type ALL sn ZTEG00000001"], { pon: "1/1/1", onuIndex: 5 })).not.toEqual([]);
  });

  it("exit di mode exec (memutus sesi), karakter kontrol, dan baris kosong ditolak", () => {
    expect(checkOltScript(["exit"], TARGET)[0]).toMatch(/memutus sesi/);
    expect(checkOltScript(["write\nreload"], TARGET)).not.toEqual([]);
    expect(checkOltScript(["show gpon onu state gpon-olt_1/1/1?"], TARGET)).not.toEqual([]);
    expect(checkOltScript([""], TARGET)).not.toEqual([]);
  });

  it("perintah baca yang sah hanya untuk port/ONU target", () => {
    expect(checkOltScript(["show gpon onu state gpon-olt_1/1/1", "show onu running config gpon-onu_1/1/1:5"], TARGET)).toEqual([]);
    expect(checkOltScript(["show running-config"], TARGET)).not.toEqual([]);
    expect(checkOltScript(["show onu running config gpon-onu_1/1/1:6"], TARGET)).not.toEqual([]);
  });

  it("assertOltScript melempar ZteValidationError berisi daftar masalah", () => {
    expect(() => assertOltScript(["reload"], TARGET)).toThrow(ZteValidationError);
    expect(() => assertOltScript(["conf t", "end", "write"], TARGET)).not.toThrow();
  });
});

describe("penyamaran rahasia CLI", () => {
  it("maskCliSecrets menutup nilai setelah password/key walau tidak ada di daftar rahasia", () => {
    const line = `wan-ip 1 mode pppoe username u1 password ${PASSWORD} vlan-profile omvinet666 host 1`;
    const masked = maskCliSecrets(line);
    expect(masked).not.toContain(PASSWORD);
    expect(masked).toContain(`password ${MASK} vlan-profile`);
    expect(maskCliSecrets("ssid auth wpa wifi_0/1 wpa2-psk key KataSandi123")).toBe(`ssid auth wpa wifi_0/1 wpa2-psk key ${MASK}`);
    // idempoten
    expect(maskCliSecrets(maskCliSecrets(line))).toBe(masked);
  });

  it("redactCliText menggabungkan daftar rahasia dan kata kunci", () => {
    const out = redactCliText(`login ok sandi-olt; wan-ip password ${PASSWORD}`, ["sandi-olt"]);
    expect(out).not.toContain("sandi-olt");
    expect(out).not.toContain(PASSWORD);
  });
});

describe("parseOnuRunningConfig", () => {
  it("membaca wan-ip PPPoE (yang terakhir berlaku) dan nama SSID", () => {
    const out = [
      "Building configuration...",
      "!",
      "  service pppoe gemport 1 vlan 666",
      "  wan-ip 1 mode pppoe username lama password SandiLama vlan-profile omvinet666 host 1",
      `  wan-ip 1 mode pppoe username tstm0001 password ${PASSWORD} vlan-profile omvinet666 host 1`,
      "  ssid ctrl wifi_0/1 name WiFi_Contoh",
      "!",
    ].join("\r\n");
    const cfg = parseOnuRunningConfig(out);
    expect(cfg.wanIps).toHaveLength(1);
    expect(cfg.wanIps[0]).toMatchObject({ index: 1, mode: "pppoe", username: "tstm0001", password: PASSWORD });
    expect(cfg.ssids).toEqual({ "wifi_0/1": "WiFi_Contoh" });
    expect(cfg.lines).not.toContain("!");
  });
});
