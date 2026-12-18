import { describe, expect, it } from "vitest";
import { attentionAccess, attentionItems, hasAnyAttention, networkBand, type BandAlarm } from "./dashboard-focus";

const alarm = (over: Partial<BandAlarm> = {}): BandAlarm => ({ severity: "major", scopeType: "odp", affectedCount: 4, parentAlarmId: null, clearedAt: null, ...over });

describe("attentionAccess", () => {
  it("owner dan super admin membuka semua tujuan, kasir hanya tiket (bila boleh) dan penagihan", () => {
    expect(attentionAccess(["owner"], true)).toEqual({ alarms: true, tickets: true, billing: true, validation: true });
    expect(attentionAccess(["super_admin"], false)).toEqual({ alarms: true, tickets: false, billing: true, validation: true });
    expect(attentionAccess(["kasir"], true)).toEqual({ alarms: false, tickets: true, billing: true, validation: false });
  });

  it("NOC hanya alarm (dan tiket bila aturan tiket mengizinkan), sales dan teknisi tanpa tujuan", () => {
    expect(attentionAccess(["noc"], false)).toEqual({ alarms: true, tickets: false, billing: false, validation: false });
    expect(hasAnyAttention(attentionAccess(["sales"], false))).toBe(false);
    expect(hasAnyAttention(attentionAccess(["teknisi"], false))).toBe(false);
  });
});

describe("attentionItems", () => {
  const all = attentionAccess(["owner"], true);

  it("angka 0 dan angka yang belum dimuat disembunyikan", () => {
    expect(attentionItems(all, {})).toEqual([]);
    expect(attentionItems(all, { criticalAlarms: 0, slaBreached: 0, isolationCandidates: 0, pendingValidation: 0 })).toEqual([]);
  });

  it("urut dari yang paling mendesak, dengan kalimat lengkap dan tujuan", () => {
    const items = attentionItems(all, { criticalAlarms: 1, slaBreached: 2, isolationCandidates: 1250, pendingValidation: 3 });
    expect(items.map((i) => i.label)).toEqual(["1 alarm kritis aktif", "2 tiket lewat SLA", "1.250 kandidat isolir hari ini", "3 work order menunggu validasi"]);
    expect(items.map((i) => i.family)).toEqual(["danger", "danger", "warning", "warning"]);
    expect(items[1]!.target).toEqual({ to: "/tickets", search: { breached: true } });
    expect(items[2]!.target).toEqual({ to: "/penagihan", search: { tab: "isolasi" } });
  });

  it("tujuan yang tidak boleh dibuka peran itu tidak tampil walau angkanya ada", () => {
    const kasir = attentionAccess(["kasir"], false);
    expect(attentionItems(kasir, { criticalAlarms: 5, slaBreached: 1, isolationCandidates: 2, pendingValidation: 9 }).map((i) => i.key)).toEqual(["isolation_candidates"]);
  });
});

describe("networkBand", () => {
  it("normal dengan jumlah ONU online dari poller", () => {
    expect(networkBand([], { total: 124, online: 120 })).toMatchObject({ kind: "normal", text: "Normal: 120 dari 124 ONU online" });
  });

  it("normal tanpa data poller tidak mengarang angka ONU", () => {
    expect(networkBand([], null)).toMatchObject({ kind: "normal", text: "Normal: tidak ada alarm mayor atau kritis aktif", online: null });
    expect(networkBand([], { total: 0, online: 0 }).text).toBe("Normal: tidak ada alarm mayor atau kritis aktif");
  });

  it("alarm minor, info, anak, dan yang sudah pulih tidak dihitung sebagai gangguan", () => {
    const band = networkBand(
      [alarm({ severity: "minor" }), alarm({ severity: "info" }), alarm({ parentAlarmId: "p" }), alarm({ clearedAt: "2026-12-18T00:00:00Z" })],
      { total: 10, online: 9 },
    );
    expect(band.kind).toBe("normal");
  });

  it("gangguan: jumlah alarm akar mayor/kritis dan total pelanggan terdampak", () => {
    expect(networkBand([alarm({ affectedCount: 8 }), alarm({ severity: "critical", affectedCount: 1200 })], null)).toEqual({
      kind: "fault",
      text: "2 gangguan aktif · 1.208 pelanggan terdampak",
      faults: 2,
      affected: 1208,
      affectedIsMinimum: false,
    });
  });

  it("alarm router (lingkup tidak diketahui) membuat jumlah ditulis minimal", () => {
    expect(networkBand([alarm({ affectedCount: 3 }), alarm({ scopeType: "router", affectedCount: 0 })], null).text).toBe("2 gangguan aktif · minimal 3 pelanggan terdampak");
  });
});
