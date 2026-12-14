import { describe, expect, it } from "vitest";
import {
  ALLOWED_TEMPLATE_COMMANDS,
  DEFAULT_PROVISIONING_TEMPLATE,
  MASK,
  ZteValidationError,
  buildProvisioningInput,
  isValidGponSn,
  redactSecrets,
  renderProvisioningTemplate,
  resolveHotspotSsid,
  resolveProvisioningTemplate,
  toOnuName,
  validateParam,
  validateProvisioningTemplate,
  type ProvisioningInput,
} from "../src";

const PASSWORD = "Rahasia#Uji-123";

const input = (over: Partial<ProvisioningInput> = {}): ProvisioningInput => ({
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
  ...over,
});

/** Tangkap ZteValidationError dan kembalikan issues-nya. */
function issuesOf(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ZteValidationError);
    return (err as ZteValidationError).issues;
  }
  throw new Error("seharusnya melempar ZteValidationError");
}

describe("renderProvisioningTemplate (template default dari sheet lama)", () => {
  it("menghasilkan 22 perintah (template lama + simpan konfigurasi dengan write), PON 1.1.1 -> 1/1/1, tipe default ALL", () => {
    const r = renderProvisioningTemplate(input());
    expect(r.source).toBe("default");
    expect(r.commands).toEqual([
      "conf t",
      "interface gpon-olt_1/1/1",
      "onu 5 type ALL sn ZTEG00000001",
      "exit",
      "interface gpon-onu_1/1/1:5",
      "name Pelanggan_Contoh",
      "description TSTM-0001",
      "tcont 1 profile 100M",
      "gemport 1 tcont 1",
      "service-port 1 vport 1 user-vlan 666 vlan 666",
      "service-port 2 vport 1 user-vlan 999 vlan 999",
      "exit",
      "pon-onu-mng gpon-onu_1/1/1:5",
      "service pppoe gemport 1 vlan 666",
      `wan-ip 1 mode pppoe username tstm0001 password ${PASSWORD} vlan-profile omvinet666 host 1`,
      "service hotspot gemport 1 vlan 999",
      "vlan port wifi_0/4 mode tag vlan 999",
      "ssid auth wep wifi_0/4 open-system",
      "ssid ctrl wifi_0/4 name OMVI-TSTM-0001",
      "security-mgmt 1 state enable mode forward protocol web",
      "end",
      "write",
    ]);
  });

  it("template default menyimpan konfigurasi: \"write\" setelah \"end\" dan lolos daftar putih", () => {
    const lines = validateProvisioningTemplate(DEFAULT_PROVISIONING_TEMPLATE).lines;
    expect(lines.slice(-2)).toEqual(["end", "write"]);
    // write hanya boleh berdiri sendiri (tanpa argumen seperti "write erase")
    expect(validateProvisioningTemplate("conf t\nend\nwrite").ok).toBe(true);
    expect(validateProvisioningTemplate("conf t\nend\nwrite erase").ok).toBe(false);
    expect(validateProvisioningTemplate("conf t\nend\nwrite memory").ok).toBe(false);
  });

  it("password PPPoE disamarkan di preview & values, tetap asli di commands", () => {
    const r = renderProvisioningTemplate(input());
    expect(r.preview.join("\n")).not.toContain(PASSWORD);
    expect(r.preview[14]).toBe(`wan-ip 1 mode pppoe username tstm0001 password ${MASK} vlan-profile omvinet666 host 1`);
    expect(r.values.pppoe_password).toBe(MASK);
    expect(r.values.pon).toBe("1/1/1");
    expect(r.secrets).toEqual([PASSWORD]);
    expect(JSON.stringify({ preview: r.preview, values: r.values })).not.toContain(PASSWORD);
    expect(redactSecrets(r.commands.join("\n"), r.secrets)).toBe(r.preview.join("\n"));
  });

  it("menormalkan nilai: SN huruf kecil -> besar, VLAN & nomor ONU dari teks, spasi di ujung di-trim", () => {
    const r = renderProvisioningTemplate(
      input({ sn: " zteg0000abcd ", pon: " 1/2/3 ", onuIndex: 128, name: "  Pelanggan_Contoh  " }),
    );
    expect(r.commands[2]).toBe("onu 128 type ALL sn ZTEG0000ABCD");
    expect(r.commands[1]).toBe("interface gpon-olt_1/2/3");
    expect(r.commands[5]).toBe("name Pelanggan_Contoh");
  });

  it("nilai berisi teks {{...}} tidak diekspansi ulang", () => {
    const r = renderProvisioningTemplate(input({ pppoePassword: "{{pon}}x" }));
    expect(r.commands[14]).toContain("password {{pon}}x vlan-profile");
  });

  it("mengumpulkan semua parameter yang salah sekaligus", () => {
    const issues = issuesOf(() =>
      renderProvisioningTemplate(input({ onuIndex: 0, pppoeVlan: 4095, sn: "ZTEG0000000G", name: "" })),
    );
    expect(issues.map((i) => i.param).sort()).toEqual(["name", "onu_index", "pppoe_vlan", "sn"]);
  });
});

describe("percobaan injeksi perintah CLI ditolak", () => {
  const cases: Array<[string, Partial<ProvisioningInput>, string, RegExp]> = [
    ["baris baru di nama", { name: "Pelanggan\nreboot" }, "name", /baris baru/],
    ["CR di deskripsi", { description: "TSTM\rerase startup-config" }, "description", /baris baru/],
    ["tanda tanya di deskripsi", { description: "TSTM?" }, "description", /tanda tanya/],
    ["spasi di nama (argumen tambahan)", { name: "Pelanggan Contoh" }, "name", /spasi/],
    ["tab di username", { pppoeUsername: "user\tx" }, "pppoe_username", /tab/],
    ["Ctrl-Z di SSID", { hotspotSsid: "OMVI\x1a" }, "hotspot_ssid", /karakter kontrol \(0x1a\)/],
    ["ESC di profil", { tcontProfile: "100M\x1b[A" }, "tcont_profile", /karakter kontrol \(0x1b\)/],
    ["non-ASCII di nama", { name: "Pelanggan\u00e9Contoh" }, "name", /non-ASCII/],
    ["pemisah baris Unicode di nama", { name: "Pelanggan\u2028reboot" }, "name", /non-ASCII/],
    ["baris baru di PON", { pon: "1/1/1\nreboot" }, "pon", /port PON/],
    ["baris baru di SN", { sn: "ZTEG00000001\nreboot" }, "sn", /baris baru/],
    ["SN bukan heksadesimal", { sn: "ZTEGXYZ00001" }, "sn", /heksadesimal/],
    ["SN terlalu pendek", { sn: "ZTEG0001" }, "sn", /12 karakter/],
    ["nomor ONU 129", { onuIndex: 129 }, "onu_index", /1-128/],
    ["nomor ONU pecahan", { onuIndex: 1.5 }, "onu_index", /1-128/],
    ["VLAN 0", { pppoeVlan: 0 }, "pppoe_vlan", /1-4094/],
    ["VLAN 4095", { hotspotVlan: 4095 }, "hotspot_vlan", /1-4094/],
    ["tipe ONU dengan spasi", { onuType: "ALL sn" }, "onu_type", /spasi/],
  ];

  it.each(cases)("%s", (_label, over, param, message) => {
    const issues = issuesOf(() => renderProvisioningTemplate(input(over)));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.param).toBe(param);
    expect(issues[0]!.message).toMatch(message);
  });

  it("password berbahaya ditolak TANPA menulis nilai/karakternya di pesan", () => {
    for (const pppoePassword of ["abc\nreboot", "abc?", 'ab"c', "ab c", "ab|c", "ab\\c"]) {
      const issues = issuesOf(() => renderProvisioningTemplate(input({ pppoePassword })));
      expect(issues[0]!.param).toBe("pppoe_password");
      expect(issues[0]!.message).not.toContain(pppoePassword);
      expect(issues[0]!.message).toMatch(/tidak diizinkan/);
    }
  });

  it("field wajib kosong", () => {
    const issues = issuesOf(() => renderProvisioningTemplate(input({ pppoePassword: "  ", description: "" })));
    expect(issues.map((i) => i.message)).toEqual(["wajib diisi", "wajib diisi"]);
  });
});

describe("template override per model ONT", () => {
  const custom = [
    "conf t",
    "interface gpon-olt_{{ pon }}",
    "onu {{onu_index}} type {{onu_type}} sn {{sn}}",
    "exit",
    "",
    "interface gpon-onu_{{pon}}:{{onu_index}}",
    "  name {{name}}",
    "end",
  ].join("\r\n");

  it("memakai override dan hanya memvalidasi variabel yang dipakai", () => {
    const r = renderProvisioningTemplate(input({ onuType: "ZTE-F609", pppoePassword: "abc\nreboot" }), { template: custom });
    expect(r.source).toBe("override");
    expect(r.commands).toEqual([
      "conf t",
      "interface gpon-olt_1/1/1",
      "onu 5 type ZTE-F609 sn ZTEG00000001",
      "exit",
      "interface gpon-onu_1/1/1:5",
      "name Pelanggan_Contoh",
      "end",
    ]);
    expect(r.secrets).toEqual([]);
  });

  it("override kosong/null memakai template default", () => {
    expect(resolveProvisioningTemplate(null)).toBe(DEFAULT_PROVISIONING_TEMPLATE);
    expect(resolveProvisioningTemplate("   ")).toBe(DEFAULT_PROVISIONING_TEMPLATE);
    expect(renderProvisioningTemplate(input(), { template: "" }).source).toBe("default");
  });

  it("validateProvisioningTemplate melaporkan variabel & error per baris", () => {
    const ok = validateProvisioningTemplate(DEFAULT_PROVISIONING_TEMPLATE);
    expect(ok.ok).toBe(true);
    expect(ok.lines).toHaveLength(22);
    expect(ok.variables).toEqual([
      "pon",
      "onu_index",
      "onu_type",
      "sn",
      "name",
      "description",
      "tcont_profile",
      "pppoe_vlan",
      "hotspot_vlan",
      "pppoe_username",
      "pppoe_password",
      "vlan_profile",
      "hotspot_ssid",
    ]);

    const bad = validateProvisioningTemplate(
      ["conf t", "name {{nama_salah}}", "show ?", "description {{description", "reboot", "write erase", "no onu 5", "end"].join("\n"),
    );
    expect(bad.ok).toBe(false);
    expect(bad.errors).toEqual([
      "Baris 2: variabel tidak dikenal {{nama_salah}}",
      "Baris 3: mengandung tanda tanya (?) yang tidak diizinkan",
      'Baris 3: perintah "show" tidak diizinkan di template provisioning',
      "Baris 4: penulisan variabel tidak lengkap (format {{nama}})",
      'Baris 5: perintah "reboot" tidak diizinkan di template provisioning',
      'Baris 6: bentuk perintah "write" tidak diizinkan (yang boleh: write)',
      'Baris 7: perintah "no" tidak diizinkan di template provisioning',
    ]);
  });

  it("hanya perintah di daftar yang diizinkan, ditulis lengkap (ip-host & write boleh)", () => {
    expect(validateProvisioningTemplate("ip-host 1 dhcp-enable true\nwrite").ok).toBe(true);
    expect(validateProvisioningTemplate("configure terminal\nconf t\nexit\nend").ok).toBe(true);
    expect(validateProvisioningTemplate("ip address 192.0.2.1 255.255.255.0").ok).toBe(false);
    expect(validateProvisioningTemplate("telnet 192.0.2.10").ok).toBe(false);
    expect(ALLOWED_TEMPLATE_COMMANDS.map((c) => c.command)).toContain("pon-onu-mng");
  });

  it("singkatan perintah berbahaya ditolak (CLI ZTE menerima awalan unik, mis. 'conf t')", () => {
    const abbreviated = [
      "relo",
      "reboo",
      "eras startup",
      "dele flash",
      "no on 5",
      "no int gpon-onu_1/1/1:1",
      "userna x",
      "snmp-se community x",
      "writ eras",
      "con t",
      "configur t",
      "conf t x",
      "int gpon-onu_{{pon}}:{{onu_index}}",
      "pon-onu gpon-onu_{{pon}}:{{onu_index}}",
      "Reboot",
    ];
    for (const line of abbreviated) {
      const r = validateProvisioningTemplate(line);
      expect(r.ok, line).toBe(false);
      expect(r.errors[0], line).toMatch(/^Baris 1: (bentuk )?perintah "[^"]+" tidak diizinkan/);
    }
  });

  it("kata pertama berupa variabel ditolak, juga saat render", () => {
    expect(validateProvisioningTemplate("{{onu_type}}").errors).toEqual([
      "Baris 1: kata pertama (perintah) tidak boleh berisi variabel",
    ]);
    expect(validateProvisioningTemplate("conf t\n{{ name }} x").errors).toEqual([
      "Baris 2: kata pertama (perintah) tidak boleh berisi variabel",
    ]);
    expect(validateProvisioningTemplate("name{{name}}").ok).toBe(false);
    const issues = issuesOf(() => renderProvisioningTemplate(input({ onuType: "reboot" }), { template: "{{onu_type}}" }));
    expect(issues).toEqual([{ param: "template", message: "Baris 1: kata pertama (perintah) tidak boleh berisi variabel" }]);
  });

  it("interface/pon-onu-mng/onu hanya untuk ONU yang sedang diprovisioning", () => {
    const rejected = [
      "interface gpon-onu_1/1/1:1",
      "interface gpon-olt_1/1/2",
      "interface gpon-onu_{{pon}}:1",
      "interface vlan 10",
      "interface gpon-olt_{{pon}} x",
      "pon-onu-mng gpon-onu_1/1/1:{{onu_index}}",
      "onu 1 type ALL sn {{sn}}",
      "onu {{onu_index}} type ALL sn ZTEG00000009",
      "vlan 10",
      "exit now",
    ];
    for (const line of rejected) {
      const r = validateProvisioningTemplate(line);
      expect(r.ok, line).toBe(false);
      expect(r.errors[0], line).toMatch(/^Baris 1: bentuk perintah "[^"]+" tidak diizinkan \(yang boleh: .+\)$/);
    }
    expect(
      validateProvisioningTemplate(
        [
          "interface  gpon-olt_{{ pon }}",
          "onu {{onu_index}} type ZTE-F609 sn {{sn}}",
          "interface gpon-onu_{{pon}}:{{onu_index}}",
          "pon-onu-mng gpon-onu_{{pon}}:{{onu_index}}",
          "vlan port wifi_0/4 mode tag vlan {{hotspot_vlan}}",
        ].join("\n"),
      ).ok,
    ).toBe(true);
  });

  it("template rusak melempar ZteValidationError param template", () => {
    const issues = issuesOf(() => renderProvisioningTemplate(input(), { template: "conf t\nreload" }));
    expect(issues[0]!.param).toBe("template");
    expect(validateProvisioningTemplate("").errors).toEqual(["Template kosong"]);
    expect(validateProvisioningTemplate("x".repeat(10_001)).ok).toBe(false);
    expect(validateProvisioningTemplate(`name ${"a".repeat(400)}`).ok).toBe(false);
  });
});

describe("buildProvisioningInput & toOnuName", () => {
  const settings = {
    tcontProfile: "100M",
    pppoeVlan: 666,
    hotspotVlan: 999,
    vlanProfile: "omvinet666",
    ssidTemplate: "OMVI-{{nomor_admin}}",
    adminNumber: "6281200000001",
  };

  it("memakai default lama: tipe ALL, deskripsi = ID pelanggan, SSID dari template + nomor admin", () => {
    const i = buildProvisioningInput(
      {
        pon: "1.1.1",
        onuIndex: 3,
        sn: "ZTEG00000003",
        customerId: "TSTM-0003",
        customerName: "Pelanggan Contoh",
        pppoeUsername: "tstm0003",
        pppoePassword: PASSWORD,
      },
      settings,
    );
    expect(i).toMatchObject({
      onuType: "ALL",
      name: "Pelanggan_Contoh",
      description: "TSTM-0003",
      hotspotSsid: "OMVI-6281200000001",
      pppoeVlan: 666,
      hotspotVlan: 999,
    });
    expect(renderProvisioningTemplate(i).commands).toHaveLength(22);
  });

  it("nomor admin kosong: SSID \"OMVI\" dengan peringatan, dan tetap lolos render", () => {
    const data = {
      pon: "1.1.1",
      onuIndex: 3,
      sn: "ZTEG00000003",
      customerId: "TSTM-0003",
      customerName: "Pelanggan Contoh",
      pppoeUsername: "tstm0003",
      pppoePassword: PASSWORD,
    };
    const empty = { ...settings, adminNumber: "" };
    expect(resolveHotspotSsid(empty, "TSTM-0003")).toEqual({
      ssid: "OMVI",
      warnings: [expect.stringContaining("Nomor WhatsApp admin belum diisi")],
    });
    const i = buildProvisioningInput(data, empty);
    expect(i.hotspotSsid).toBe("OMVI");
    expect(renderProvisioningTemplate(i).commands).toContain("ssid ctrl wifi_0/4 name OMVI");
    // SSID eksplisit per pelanggan tetap menang; nomor yang tidak diisi tidak mengubahnya
    expect(buildProvisioningInput({ ...data, hotspotSsid: "OMVI-TSTM-0003" }, empty).hotspotSsid).toBe("OMVI-TSTM-0003");
    // nomor diformat bebas dinormalisasi
    expect(buildProvisioningInput(data, { ...settings, adminNumber: "0812-0000-0001" }).hotspotSsid).toBe("OMVI-6281200000001");
  });

  it("toOnuName membersihkan nama pelanggan", () => {
    expect(toOnuName("Pelanggan Contoh")).toBe("Pelanggan_Contoh");
    expect(toOnuName("  Pelanggan  Contoh \u00d1o\u00f1o ")).toBe("Pelanggan_Contoh_Nono");
    expect(toOnuName("Toko (Cabang) #2")).toBe("Toko_Cabang_2");
    expect(toOnuName("???", "TSTM-0001")).toBe("TSTM-0001");
    expect(toOnuName("a".repeat(40))).toHaveLength(32);
  });
});

describe("validateParam", () => {
  it("SN GPON: 4 huruf vendor + 8 hex", () => {
    expect(isValidGponSn("ZTEG00000001")).toBe(true);
    expect(isValidGponSn("HWTCa1b2c3d4")).toBe(true);
    expect(isValidGponSn("1234ABCDEF01")).toBe(false);
    expect(isValidGponSn("ZTEG-0000001")).toBe(false);
  });

  it("angka boleh dari teks digit, tidak boleh notasi lain", () => {
    expect(validateParam("pppoe_vlan", "666")).toEqual({ ok: true, value: "666" });
    expect(validateParam("pppoe_vlan", "6e2").ok).toBe(false);
    expect(validateParam("onu_index", "0x10").ok).toBe(false);
    expect(validateParam("onu_index", true).ok).toBe(false);
  });

  it("PON: format CLI atau kode ERP, mulai dari 1", () => {
    expect(validateParam("pon", "1.2.3")).toEqual({ ok: true, value: "1/2/3" });
    expect(validateParam("pon", "1/1/0").ok).toBe(false);
    expect(validateParam("pon", "1/1").ok).toBe(false);
    expect(validateParam("pon", 111).ok).toBe(false);
  });
});
