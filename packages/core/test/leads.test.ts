import { describe, expect, it } from "vitest";
import {
  DEFAULT_COVERAGE_SETTINGS,
  LEAD_SOURCE_LABELS,
  LEAD_SOURCES,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  LeadTransitionError,
  assertLeadTransition,
  canTransitionLead,
  defaultLeadSource,
  isFinalLeadStatus,
  isLeadStatus,
  leadAccess,
  leadScopeForRoles,
  leadTransitions,
  selectableLeadSources,
  type LeadStatus,
} from "../src";

describe("transisi status lead", () => {
  it("new -> scheduled | rejected | cancelled", () => {
    expect(leadTransitions("new")).toEqual(["scheduled", "rejected", "cancelled"]);
    for (const to of ["scheduled", "rejected", "cancelled"] as const) expect(canTransitionLead("new", to)).toBe(true);
  });

  it("scheduled -> rejected | cancelled; tidak bisa kembali ke new", () => {
    expect(leadTransitions("scheduled")).toEqual(["rejected", "cancelled"]);
    expect(canTransitionLead("scheduled", "new")).toBe(false);
  });

  it("converted hanya lewat konversi ke WO PSB (dari Baru atau Dijadwalkan)", () => {
    expect(canTransitionLead("scheduled", "converted")).toBe(false);
    expect(canTransitionLead("scheduled", "converted", "work_order")).toBe(true);
    expect(canTransitionLead("new", "converted", "work_order")).toBe(true);
    expect(leadTransitions("new", "work_order")).toEqual(["converted"]);
    expect(canTransitionLead("rejected", "converted", "work_order")).toBe(false);
    expect(() => assertLeadTransition("scheduled", "converted")).toThrow(/work order PSB/);
    expect(() => assertLeadTransition("new", "converted")).toThrow(/work order PSB/);
  });

  it("WO PSB dibatalkan: lead converted kembali Dijadwalkan (hanya lewat modul work order)", () => {
    expect(leadTransitions("converted", "work_order")).toEqual(["scheduled"]);
    expect(canTransitionLead("converted", "scheduled")).toBe(false);
    expect(() => assertLeadTransition("converted", "scheduled")).toThrow(/sudah final/);
    expect(() => assertLeadTransition("converted", "scheduled", "work_order")).not.toThrow();
  });

  it("status final tidak bisa diubah lagi secara manual; rejected/cancelled juga tidak lewat work order", () => {
    const finals: LeadStatus[] = ["converted", "rejected", "cancelled"];
    for (const from of finals) {
      expect(isFinalLeadStatus(from)).toBe(true);
      for (const to of LEAD_STATUSES) {
        expect(canTransitionLead(from, to)).toBe(false);
        expect(canTransitionLead(from, to, "work_order")).toBe(from === "converted" && to === "scheduled");
      }
    }
    expect(() => assertLeadTransition("rejected", "new")).toThrow(/sudah final/);
    expect(isFinalLeadStatus("new")).toBe(false);
    expect(isFinalLeadStatus("scheduled")).toBe(false);
  });

  it("pesan error jelas & memuat status asal/tujuan", () => {
    try {
      assertLeadTransition("scheduled", "new");
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LeadTransitionError);
      const err = e as LeadTransitionError;
      expect(err.message).toBe('Status lead tidak bisa diubah dari "Dijadwalkan" ke "Baru"');
      expect([err.from, err.to]).toEqual(["scheduled", "new"]);
    }
    expect(() => assertLeadTransition("new", "new")).toThrow('Lead sudah berstatus "Baru"');
    expect(() => assertLeadTransition("new", "scheduled")).not.toThrow();
  });

  it("isLeadStatus & label lengkap untuk semua status/sumber", () => {
    expect(isLeadStatus("scheduled")).toBe(true);
    expect(isLeadStatus("selesai")).toBe(false);
    expect(isLeadStatus(1)).toBe(false);
    expect(Object.keys(LEAD_STATUS_LABELS).sort()).toEqual([...LEAD_STATUSES].sort());
    expect(Object.keys(LEAD_SOURCE_LABELS).sort()).toEqual([...LEAD_SOURCES].sort());
  });
});

describe("hak akses lead", () => {
  const SALES = "00000000-0000-4000-8000-00000000000a";
  const OTHER = "00000000-0000-4000-8000-00000000000b";

  it("cakupan dari role: admin/owner/super admin = semua, sales = milik sendiri", () => {
    expect(leadScopeForRoles(["admin"])).toBe("all");
    expect(leadScopeForRoles(["owner"])).toBe("all");
    expect(leadScopeForRoles(["super_admin"])).toBe("all");
    expect(leadScopeForRoles(["sales", "admin"])).toBe("all");
    expect(leadScopeForRoles(["sales"])).toBe("own");
    expect(leadScopeForRoles(["teknisi", "kasir", "noc"])).toBeNull();
    expect(leadScopeForRoles([])).toBeNull();
  });

  it("sales: hanya lead miliknya, dan hanya selama status new", () => {
    expect(leadAccess("own", SALES, { status: "new", closingByStaffId: SALES })).toEqual({
      view: true,
      edit: true,
      delete: false,
      transitions: ["cancelled"],
    });
    expect(leadAccess("own", SALES, { status: "scheduled", closingByStaffId: SALES })).toEqual({
      view: true,
      edit: false,
      delete: false,
      transitions: [],
    });
    expect(leadAccess("own", SALES, { status: "new", closingByStaffId: OTHER }).view).toBe(false);
    expect(leadAccess("own", SALES, { status: "new", closingByStaffId: null }).view).toBe(false);
    expect(leadAccess("own", null, { status: "new", closingByStaffId: null }).view).toBe(false);
  });

  it("admin: semua lead; final = baca saja; lead terjadwal/terkonversi tidak bisa dihapus", () => {
    expect(leadAccess("all", null, { status: "new", closingByStaffId: OTHER })).toEqual({
      view: true,
      edit: true,
      delete: true,
      transitions: ["scheduled", "rejected", "cancelled"],
    });
    expect(leadAccess("all", null, { status: "scheduled", closingByStaffId: null })).toMatchObject({ edit: true, delete: false });
    expect(leadAccess("all", null, { status: "converted", closingByStaffId: null })).toEqual({
      view: true,
      edit: false,
      delete: false,
      transitions: [],
    });
    expect(leadAccess("all", null, { status: "rejected", closingByStaffId: null })).toMatchObject({ edit: false, delete: true });
  });

  it("sumber yang boleh dipilih: migration tidak pernah lewat input manual", () => {
    expect(selectableLeadSources("own")).toEqual(["sales_form", "ae_form"]);
    expect(selectableLeadSources("all")).not.toContain("migration");
    expect(defaultLeadSource("own")).toBe("sales_form");
    expect(defaultLeadSource("all")).toBe("admin");
    expect(selectableLeadSources("all")).toContain(defaultLeadSource("all"));
  });

  it("pengaturan coverage bawaan: radius 250 m, 5 kandidat", () => {
    expect(DEFAULT_COVERAGE_SETTINGS).toEqual({ maxDistanceM: 250, maxResults: 5 });
  });
});
