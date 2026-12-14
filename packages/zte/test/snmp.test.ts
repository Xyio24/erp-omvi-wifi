import { describe, expect, it } from "vitest";
import {
  ZTE_ENTERPRISE_OID,
  ZTE_SNMP_PROFILES,
  ZteValidationError,
  convertOpticalPower,
  convertPhaseState,
  decodePonIfIndex,
  encodePonIfIndex,
  getZteSnmpProfile,
  metricTableOid,
  onuMetricOid,
  parseOnuMetricOid,
  parseSnmpProfileOverrides,
  type ZteSnmpProfileOverride,
} from "../src";

describe("peta OID SNMP ZTE (PERLU VERIFIKASI)", () => {
  it("profil default belum terverifikasi dan berada di enterprise 3902", () => {
    for (const model of ["C320", "C300"] as const) {
      const p = ZTE_SNMP_PROFILES[model];
      expect(p.verified).toBe(false);
      expect(p.enterpriseOid).toBe("1.3.6.1.4.1.3902");
      for (const metric of ["onuPhaseState", "onuRxPower", "onuTxPower", "oltRxPower"] as const) {
        expect(p[metric].oid.startsWith(`${ZTE_ENTERPRISE_OID}.`)).toBe(true);
      }
    }
  });

  it("memilih profil dari nama model", () => {
    expect(getZteSnmpProfile("ZXA10 C300").model).toBe("C300");
    expect(getZteSnmpProfile("c320").model).toBe("C320");
    expect(getZteSnmpProfile().model).toBe("C320");
  });

  it("encoding ifIndex port PON (shelf/slot/port)", () => {
    const enc = getZteSnmpProfile().ifIndex;
    expect(encodePonIfIndex("1/1/1", enc)).toBe(268501248); // 0x10010100
    expect(encodePonIfIndex("1.1.2", enc)).toBe(268501504);
    expect(encodePonIfIndex("1/2/1", enc)).toBe(268566784);
    expect(encodePonIfIndex({ shelf: 1, slot: 2, port: 16 }, enc)).toBe(0x10021000);
    expect(decodePonIfIndex(268501248, enc)).toEqual({ shelf: 1, slot: 1, port: 1 });
    expect(decodePonIfIndex(268566784 + 0x100 * 3, enc)).toEqual({ shelf: 1, slot: 2, port: 4 });
    expect(decodePonIfIndex(268501249, enc)).toBeNull(); // bukan kelipatan port
    expect(decodePonIfIndex(0x10010000, enc)).toBeNull(); // port 0
    expect(decodePonIfIndex(5, enc)).toBeNull();
  });

  it("OID per ONU dan kebalikannya", () => {
    const p = getZteSnmpProfile();
    expect(onuMetricOid(p, "onuPhaseState", "1.1.1", 5)).toBe("1.3.6.1.4.1.3902.1012.3.28.2.1.4.268501248.5");
    expect(onuMetricOid(p, "onuRxPower", "1/1/1", 5)).toBe("1.3.6.1.4.1.3902.1012.3.50.12.1.1.10.268501248.5.1");
    expect(onuMetricOid(p, "oltRxPower", "1/1/2", 128)).toBe("1.3.6.1.4.1.3902.1015.1010.11.2.1.2.268501504.128");
    expect(metricTableOid(p, "onuPhaseState")).toBe("1.3.6.1.4.1.3902.1012.3.28.2.1.4");
    expect(() => onuMetricOid(p, "onuRxPower", "1/1/1", 0)).toThrow(ZteValidationError);

    expect(parseOnuMetricOid(p, "onuRxPower", ".1.3.6.1.4.1.3902.1012.3.50.12.1.1.10.268501248.5.1")).toEqual({
      pon: "1/1/1",
      onuIndex: 5,
    });
    expect(parseOnuMetricOid(p, "onuPhaseState", "iso.3.6.1.4.1.3902.1012.3.28.2.1.4.268566784.12")).toEqual({
      pon: "1/2/1",
      onuIndex: 12,
    });
    expect(parseOnuMetricOid(p, "onuRxPower", "1.3.6.1.4.1.3902.1012.3.50.12.1.1.10.268501248.5.2")).toBeNull();
    expect(parseOnuMetricOid(p, "onuPhaseState", "1.3.6.1.4.1.3902.1012.3.28.2.1.4.268501248.200")).toBeNull();
    expect(parseOnuMetricOid(p, "onuPhaseState", "1.3.6.1.2.1.1.1.0")).toBeNull();
  });

  it("konversi daya optik ke dBm", () => {
    const p = getZteSnmpProfile();
    // Rx ONU: mentah * 0.002 - 30
    expect(convertOpticalPower(p.onuRxPower, 5000)).toBe(-20);
    expect(convertOpticalPower(p.onuRxPower, "4396")).toBe(-21.208);
    expect(convertOpticalPower(p.onuRxPower, 65535)).toBeNull();
    // Rx OLT: mentah / 1000
    expect(convertOpticalPower(p.oltRxPower, -21549)).toBe(-21.549);
    expect(convertOpticalPower(p.oltRxPower, BigInt(-19208))).toBe(-19.208);
    expect(convertOpticalPower(p.oltRxPower, -80000)).toBeNull();
    // Di luar rentang wajar / bukan angka
    expect(convertOpticalPower(p.oltRxPower, -900000)).toBeNull();
    expect(convertOpticalPower(p.oltRxPower, "abc")).toBeNull();
    expect(convertOpticalPower(p.oltRxPower, 1.5)).toBeNull();
  });

  it("nilai kosong/bukan bilangan bulat utuh -> null, bukan daya optik palsu", () => {
    const p = getZteSnmpProfile();
    // Number("") === 0: tanpa penolakan, OLT Rx jadi 0 dBm dan ONU Rx jadi -30 dBm.
    for (const raw of ["", " ", "\t", "1e3", "0x10", "12abc", "-", "1.0"]) {
      expect(convertOpticalPower(p.oltRxPower, raw)).toBeNull();
      expect(convertOpticalPower(p.onuRxPower, raw)).toBeNull();
    }
    // Teks bilangan bulat (boleh bertanda & spasi di ujung) tetap diterima.
    expect(convertOpticalPower(p.oltRxPower, " -21549 ")).toBe(-21.549);
    expect(convertOpticalPower(p.onuRxPower, "+5000")).toBe(-20);
    expect(convertOpticalPower(p.oltRxPower, Number.NaN)).toBeNull();
  });

  it("konversi phase state", () => {
    const m = getZteSnmpProfile().onuPhaseState;
    expect(convertPhaseState(m, 4)).toBe("working");
    expect(convertPhaseState(m, "2")).toBe("los");
    expect(convertPhaseState(m, 5)).toBe("dying_gasp");
    expect(convertPhaseState(m, 7)).toBe("offline");
    expect(convertPhaseState(m, 3)).toBe("sync_mib");
    expect(convertPhaseState(m, 99)).toBe("unknown");
    expect(convertPhaseState(m, "x")).toBe("unknown");
    expect(convertPhaseState(m, "")).toBe("unknown");
    expect(convertPhaseState(m, " ")).toBe("unknown");
    expect(convertPhaseState(m, " 4 ")).toBe("working");
  });

  it("override dari pengaturan (tanpa ubah kode) dan tidak mengubah profil bawaan", () => {
    const p = getZteSnmpProfile("C320", { verified: true, onuRxPower: { scale: 0.01, offset: 0 }, ifIndex: { base: 0 } });
    expect(p.verified).toBe(true);
    expect(p.onuRxPower.scale).toBe(0.01);
    expect(p.onuRxPower.oid).toBe(ZTE_SNMP_PROFILES.C320.onuRxPower.oid);
    expect(p.ifIndex.base).toBe(0);
    expect(convertOpticalPower(p.onuRxPower, -2100)).toBe(-21);
    expect(ZTE_SNMP_PROFILES.C320.verified).toBe(false);
    expect(ZTE_SNMP_PROFILES.C320.onuRxPower.scale).toBe(0.002);
  });

  it("override tidak valid ditolak; __proto__ diabaikan", () => {
    expect(() => getZteSnmpProfile("C320", { onuRxPower: { oid: "1.3.6.x" } })).toThrow(ZteValidationError);
    expect(() => getZteSnmpProfile("C320", { ifIndex: { portStep: 0 } })).toThrow(/ifIndex/);
    expect(() => getZteSnmpProfile("C320", { oltRxPower: { scale: 0 } })).toThrow(/scale/);

    const hostile = JSON.parse('{"__proto__": {"dicemari": true}, "verified": true}') as ZteSnmpProfileOverride;
    const p = getZteSnmpProfile("C320", hostile);
    expect(p.verified).toBe(true);
    expect(({} as Record<string, unknown>).dicemari).toBeUndefined();
    expect((p as unknown as Record<string, unknown>).dicemari).toBeUndefined();
  });
});

describe("override profil SNMP dari pengaturan", () => {
  it("menerima override sebagian per model", () => {
    const value = { C320: { onuRxPower: { scale: 0.01 }, verified: true } };
    expect(parseSnmpProfileOverrides(value)).toEqual(value);
    expect(parseSnmpProfileOverrides({})).toEqual({});
    expect(getZteSnmpProfile("C320", parseSnmpProfileOverrides(value).C320).onuRxPower.scale).toBe(0.01);
  });

  it("menolak model, kunci, dan nilai yang tidak valid", () => {
    expect(() => parseSnmpProfileOverrides([])).toThrow(ZteValidationError);
    expect(() => parseSnmpProfileOverrides({ C999: {} })).toThrow(/C320 atau C300/);
    expect(() => parseSnmpProfileOverrides({ C320: { bogus: 1 } })).toThrow(/kunci tidak dikenal/);
    expect(() => parseSnmpProfileOverrides({ C320: { verified: "ya" } })).toThrow(/verified/);
    expect(() => parseSnmpProfileOverrides({ C300: { onuRxPower: { oid: "bukan-oid" } } })).toThrow(/oid/);
  });
});
