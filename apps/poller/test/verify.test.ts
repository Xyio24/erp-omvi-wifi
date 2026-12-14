/**
 * Perintah verifikasi OID SNMP ZTE (verify-snmp) terhadap agent SNMP lokal 127.0.0.1:
 * read-only, mencetak nilai mentah + konversi per ONU, perintah CLI pembanding, temuan otomatis,
 * dan memakai override profil dari pengaturan "noc_snmp_profile".
 */
import { createDb, eq } from "@omvi/db";
import { settings } from "@omvi/db/schema";
import { getZteSnmpProfile } from "@omvi/zte";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SecretRedactor } from "../src/log";
import { loadSnmpOverrides, profileResolver } from "../src/settings";
import { createNetSnmpClient } from "../src/snmp/session";
import { formatVerifyReport, verifyOlt } from "../src/snmp/verify";
import { runVerifySnmp } from "../src/verify-command";
import { cleanup, makeOlt, makeSubscription, testBox } from "./fixtures";
import { startTestSnmpAgent, TEST_COMMUNITY, type TestSnmpAgent } from "./snmp-agent";

const { db, pool } = createDb({ max: 3, applicationName: "omvi-poller-test" });
let agent: TestSnmpAgent;

beforeAll(async () => {
  await cleanup(db);
  await db.delete(settings).where(eq(settings.key, "noc_snmp_profile"));
  agent = await startTestSnmpAgent(
    [
      { pon: { shelf: 1, slot: 1, port: 1 }, onu: 1, phase: 4, onuRx: 5000, oltRx: -21549, onuTx: 16000 },
      { pon: { shelf: 1, slot: 1, port: 1 }, onu: 2, phase: 2, onuRx: 65535, oltRx: -80000, onuTx: 65535 },
      { pon: { shelf: 1, slot: 1, port: 1 }, onu: 5, phase: 99 },
      { pon: { shelf: 1, slot: 1, port: 2 }, onu: 1, phase: 5, onuRx: 4396 },
    ],
    { sysDescr: "ZXA10 C320 uji", uptimeTicks: 8_640_000 },
  );
});

afterEach(async () => {
  await cleanup(db);
  await db.delete(settings).where(eq(settings.key, "noc_snmp_profile"));
});

afterAll(async () => {
  await agent.close();
  await pool.end();
});

const client = () => createNetSnmpClient({ host: "127.0.0.1", port: agent.port, community: TEST_COMMUNITY, timeoutMs: 2000, retries: 0 });

describe("verifyOlt", () => {
  it("mencetak nilai mentah dan konversi per ONU", async () => {
    const c = client();
    try {
      const report = await verifyOlt(c, { profile: getZteSnmpProfile("C320"), pons: ["1/1/1", "1/1/2"], isRegistered: (_pon, onu) => onu === 1 });
      expect(report.sysDescr).toBe("ZXA10 C320 uji");
      expect(report.sysUptimeSeconds).toBe(86_400);
      const pon1 = report.pons.find((p) => p.pon === "1/1/1")!;
      expect(pon1.cliStateCommand).toBe("show gpon onu state gpon-olt_1/1/1");
      expect(pon1.rows.map((r) => r.onuIndex)).toEqual([1, 2, 5]);
      const onu1 = pon1.rows[0]!;
      expect(onu1).toMatchObject({ state: "working", onuRxDbm: -20, oltRxDbm: -21.549, onuTxDbm: 2, registered: true });
      expect(onu1.raw).toMatchObject({ onuPhaseState: 4, onuRxPower: 5000, oltRxPower: -21549, onuTxPower: 16000 });
      // ONU LOS tanpa daya valid: mentah tampil, konversi null
      expect(pon1.rows[1]).toMatchObject({ state: "los", onuRxDbm: null, oltRxDbm: null, registered: false });
      // nilai phase di luar tabel profil -> unknown + temuan
      expect(pon1.rows[2]).toMatchObject({ state: "unknown" });
      expect(report.findings.some((f) => f.includes("di luar tabel profil"))).toBe(true);
      expect(report.pons.find((p) => p.pon === "1/1/2")!.rows[0]).toMatchObject({ state: "dying_gasp", onuRxDbm: -21.208 });
    } finally {
      c.close();
    }
  });

  it("temuan: skala yang salah membuat semua daya tidak lolos konversi", async () => {
    const c = client();
    try {
      const wrong = getZteSnmpProfile("C320", { onuRxPower: { scale: 5 } });
      const report = await verifyOlt(c, { profile: wrong, pons: ["1/1/1"] });
      expect(report.findings.some((f) => f.includes("onuRxPower") && f.includes("scale/offset"))).toBe(true);
    } finally {
      c.close();
    }
  });

  it("temuan: OID tabel salah -> tidak ada baris; --discover menemukan ifIndex", async () => {
    const c = client();
    try {
      const report = await verifyOlt(c, { profile: getZteSnmpProfile("C320"), pons: ["1/3/8"], discover: true });
      expect(report.pons[0]!.rows).toEqual([]);
      expect(report.findings.some((f) => f.includes("tidak ada baris"))).toBe(true);
      expect(report.discovered).toEqual([
        { ifIndex: expect.any(Number), pon: "1/1/1", rows: 3 },
        { ifIndex: expect.any(Number), pon: "1/1/2", rows: 1 },
      ]);
      const bad = getZteSnmpProfile("C320", { ifIndex: { portStep: 0x200 } });
      const wrongEncoding = await verifyOlt(c, { profile: bad, pons: [], discover: true });
      expect(wrongEncoding.discovered!.some((d) => d.pon === null)).toBe(true);
      expect(wrongEncoding.findings.some((f) => f.includes("tidak dikenali"))).toBe(true);
    } finally {
      c.close();
    }
  });

  it("limitPerPon & format teks memuat perintah pembanding dan profil", async () => {
    const c = client();
    try {
      const profile = getZteSnmpProfile("C320");
      const report = await verifyOlt(c, { profile, pons: ["1/1/1"], limitPerPon: 2 });
      expect(report.pons[0]!.rows).toHaveLength(2);
      const text = formatVerifyReport(report, profile, "OLT Contoh").join("\n");
      expect(text).toContain("verified=false");
      expect(text).toContain("show gpon onu state gpon-olt_1/1/1");
      expect(text).toContain("show pon power attenuation gpon-onu_1/1/1:1");
      expect(text).toContain("-20.00");
      expect(text).toContain("tidak ada perintah tulis");
    } finally {
      c.close();
    }
  });
});

describe("runVerifySnmp (perintah verify-snmp)", () => {
  async function setup() {
    const { olt, port } = await makeOlt(db, { host: `127.0.0.1:${agent.port}`, community: TEST_COMMUNITY, ports: [[1, 1, 1], [1, 1, 2]] });
    await makeSubscription(db, { ponPortId: port("1/1/1"), onuIndex: 1 });
    return olt;
  }

  it("mencetak laporan untuk OLT terdaftar (nama), menandai layanan terdaftar", async () => {
    const olt = await setup();
    const lines: string[] = [];
    const code = await runVerifySnmp({ db, box: testBox, redactor: new SecretRedactor(), olt: olt.name, print: (l) => lines.push(l) });
    const text = lines.join("\n");
    expect(code).toBe(0);
    expect(text).toContain("=== PON 1/1/1");
    expect(text).toContain("=== PON 1/1/2");
    expect(text).toContain("ZXA10 C320 uji");
    expect(text).not.toContain(TEST_COMMUNITY);
    // baris ONU 1 terdaftar "ya", ONU 2 "tidak"
    expect(text).toMatch(/^1\s+\| ya\s/m);
    expect(text).toMatch(/^2\s+\| tidak\s/m);
  });

  it("opsi --pon dan --json", async () => {
    const olt = await setup();
    const lines: string[] = [];
    const code = await runVerifySnmp({ db, box: testBox, redactor: new SecretRedactor(), olt: olt.id, pons: ["1/1/2"], json: true, print: (l) => lines.push(l) });
    expect(code).toBe(0);
    const json = JSON.parse(lines.join("\n"));
    expect(json.report.pons).toHaveLength(1);
    expect(json.report.pons[0].pon).toBe("1/1/2");
    expect(json.report.pons[0].rows[0].raw.onuRxPower).toBe(4396);
    expect(JSON.stringify(json)).not.toContain(TEST_COMMUNITY);
  });

  it("memakai override dari pengaturan noc_snmp_profile", async () => {
    const olt = await setup();
    await db.insert(settings).values({ key: "noc_snmp_profile", value: { C320: { onuRxPower: { scale: 0.001, offset: -10 }, verified: true } } });
    const lines: string[] = [];
    expect(await runVerifySnmp({ db, box: testBox, redactor: new SecretRedactor(), olt: olt.name, pons: ["1/1/1"], print: (l) => lines.push(l) })).toBe(0);
    expect(lines.join("\n")).toContain("verified=true");
    expect(lines.join("\n")).toContain("dBm = mentah * 0.001 + -10");
    // 5000 * 0.001 - 10 = -5
    expect(lines.join("\n")).toContain("-5.00");
  });

  it("OLT tidak ditemukan / PON tidak valid / SNMP gagal -> kode keluar 1", async () => {
    const olt = await setup();
    const lines: string[] = [];
    const base = { db, box: testBox, redactor: new SecretRedactor(), print: (l: string) => lines.push(l) };
    expect(await runVerifySnmp({ ...base, olt: "OLT-TIDAK-ADA" })).toBe(1);
    expect(lines.at(-1)).toContain("tidak ditemukan");
    expect(await runVerifySnmp({ ...base, olt: olt.name, pons: ["bukan-pon"] })).toBe(1);
    const dead = await makeOlt(db, { host: "127.0.0.1:9", community: TEST_COMMUNITY, ports: [[1, 1, 1]] });
    expect(await runVerifySnmp({ ...base, olt: dead.olt.name })).toBe(1);
    expect(lines.at(-1)).toContain("GAGAL");
  }, 60_000);
});

describe("override profil dari pengaturan", () => {
  it("override tidak valid diabaikan dengan keterangan; profil bawaan dipakai", async () => {
    await db.insert(settings).values({ key: "noc_snmp_profile", value: { C320: { bogus: 1 } } });
    const loaded = await loadSnmpOverrides(db);
    expect(loaded.overrides).toEqual({});
    expect(loaded.problem).toContain("tidak valid");
    expect(profileResolver(loaded.overrides)("C320").verified).toBe(false);
  });

  it("override sebagian per model dipakai resolver", async () => {
    await db.insert(settings).values({ key: "noc_snmp_profile", value: { C300: { oltRxPower: { scale: 0.002 } } } });
    const { overrides } = await loadSnmpOverrides(db);
    const resolve = profileResolver(overrides);
    expect(resolve("ZXA10 C300").oltRxPower.scale).toBe(0.002);
    expect(resolve("C320").oltRxPower.scale).toBe(0.001);
  });
});
