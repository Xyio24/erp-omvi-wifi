import { describe, expect, it } from "vitest";
import {
  assertWoTransition,
  canTransitionWo,
  canUseWorkOrders,
  canViewWorkOrder,
  DEFAULT_MESSAGE_TEMPLATES,
  DEFAULT_WORK_ORDER_SETTINGS,
  fillDispatchVariables,
  formatWoCode,
  isFinalWoStatus,
  isWoEditable,
  isWoSubmissionComplete,
  isOltProvisioned,
  oltLockedPaths,
  locationVariables,
  mergeWoSubmission,
  parseWoCode,
  stripIdFromSubmission,
  WO_PAYLOAD_SCHEMAS,
  WO_STATUSES,
  WO_STATUS_LABELS,
  WO_SUBMISSION_SCHEMAS,
  WO_TYPE_LABELS,
  WO_TYPES,
  woActionFor,
  woAvailableActions,
  woChecklist,
  woCounterKey,
  woDispatchTemplateKey,
  woFinalSubmissionSchema,
  woMissingFields,
  woPermissions,
  woSubmissionRefs,
  WoTransitionError,
  woTransitions,
  woYymm,
  type WoStatus,
} from "../src";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MONAS = { lat: -6.1754, lng: 106.8272 };

// ---------------------------------------------------------------------------
// Transisi status
// ---------------------------------------------------------------------------
describe("transisi status work order", () => {
  it("alur normal draft -> assigned -> in_progress -> submitted -> validated -> closed", () => {
    expect(woTransitions("draft")).toEqual(["assigned", "cancelled"]);
    expect(woTransitions("assigned")).toEqual(["in_progress", "cancelled"]);
    expect(woTransitions("in_progress")).toEqual(["submitted", "cancelled"]);
    expect(woTransitions("submitted")).toEqual(["in_progress", "validated", "cancelled"]);
    expect(woTransitions("validated")).toEqual(["closed"]);
    expect(woTransitions("closed")).toEqual([]);
    expect(woTransitions("cancelled")).toEqual([]);
  });

  it("aksi per transisi", () => {
    expect(woActionFor("draft", "assigned")).toBe("assign");
    expect(woActionFor("assigned", "in_progress")).toBe("start");
    expect(woActionFor("in_progress", "submitted")).toBe("submit");
    expect(woActionFor("submitted", "in_progress")).toBe("return");
    expect(woActionFor("submitted", "validated")).toBe("validate");
    expect(woActionFor("validated", "closed")).toBe("close");
    expect(woActionFor("submitted", "cancelled")).toBe("cancel");
    expect(woActionFor("draft", "in_progress")).toBeNull();
  });

  it("assign butuh minimal satu teknisi", () => {
    expect(() => assertWoTransition("draft", "assigned")).toThrow(/minimal satu teknisi/);
    expect(() => assertWoTransition("draft", "assigned", { assigneeCount: 0 })).toThrow(WoTransitionError);
    expect(assertWoTransition("draft", "assigned", { assigneeCount: 2 })).toBe("assign");
  });

  it("dikembalikan untuk revisi wajib catatan", () => {
    expect(() => assertWoTransition("submitted", "in_progress")).toThrow(/Catatan revisi wajib/);
    expect(() => assertWoTransition("submitted", "in_progress", { note: "   " })).toThrow(/Catatan revisi wajib/);
    expect(assertWoTransition("submitted", "in_progress", { note: "Foto speedtest buram" })).toBe("return");
  });

  it("batal dari draft/assigned/in_progress/submitted wajib alasan", () => {
    for (const from of ["draft", "assigned", "in_progress", "submitted"] as const) {
      expect(canTransitionWo(from, "cancelled")).toBe(true);
      expect(() => assertWoTransition(from, "cancelled")).toThrow(/Alasan pembatalan wajib/);
      expect(assertWoTransition(from, "cancelled", { note: "Pelanggan batal" })).toBe("cancel");
    }
  });

  it("validated/closed/cancelled final kecuali validated -> closed", () => {
    for (const from of ["validated", "closed", "cancelled"] as const) {
      expect(isFinalWoStatus(from)).toBe(true);
      for (const to of WO_STATUSES) {
        expect(canTransitionWo(from, to)).toBe(from === "validated" && to === "closed");
      }
    }
    expect(() => assertWoTransition("closed", "in_progress")).toThrow(/sudah final/);
    expect(() => assertWoTransition("cancelled", "draft")).toThrow(/sudah final/);
    expect(() => assertWoTransition("validated", "cancelled")).toThrow(/hanya bisa ditutup/);
    expect(assertWoTransition("validated", "closed")).toBe("close");
  });

  it("transisi tidak sah ditolak dengan pesan jelas", () => {
    try {
      assertWoTransition("draft", "submitted");
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(WoTransitionError);
      expect((e as WoTransitionError).message).toBe('Status work order tidak bisa diubah dari "Draf" ke "Menunggu validasi"');
      expect([(e as WoTransitionError).from, (e as WoTransitionError).to]).toEqual(["draft", "submitted"]);
    }
    expect(() => assertWoTransition("assigned", "assigned")).toThrow('Work order sudah berstatus "Ditugaskan"');
  });

  it("hanya draft & assigned yang bisa diubah datanya", () => {
    expect(WO_STATUSES.filter(isWoEditable)).toEqual(["draft", "assigned"]);
  });

  it("label lengkap", () => {
    expect(Object.keys(WO_STATUS_LABELS).sort()).toEqual([...WO_STATUSES].sort());
    expect(Object.keys(WO_TYPE_LABELS).sort()).toEqual([...WO_TYPES].sort());
  });
});

// ---------------------------------------------------------------------------
// Nomor WO
// ---------------------------------------------------------------------------
describe("nomor work order", () => {
  it("format WO-<JENIS>-<YYMM>-<NNNN> dengan singkatan per jenis", () => {
    const expected: Record<string, string> = {
      psb: "WO-PSB-2612-0001",
      build_rk: "WO-RK-2612-0001",
      build_odp: "WO-ODP-2612-0001",
      open_area: "WO-AREA-2612-0001",
      gangguan: "WO-GGN-2612-0001",
      dismantle: "WO-DSM-2612-0001",
      relocate: "WO-PND-2612-0001",
      device_swap: "WO-SWP-2612-0001",
    };
    for (const t of WO_TYPES) expect(formatWoCode(t, "2612", 1)).toBe(expected[t]);
    expect(formatWoCode("psb", "2701", 42)).toBe("WO-PSB-2701-0042");
    expect(formatWoCode("psb", "2701", 12345)).toBe("WO-PSB-2701-12345");
    expect(() => formatWoCode("psb", "26-1", 1)).toThrow(/YYMM/);
    expect(() => formatWoCode("psb", "2612", 0)).toThrow(/>= 1/);
  });

  it("YYMM dihitung di Asia/Jakarta", () => {
    // 31 Des 2026 18:30 UTC = 1 Jan 2027 01:30 WIB
    expect(woYymm(new Date("2026-12-31T18:30:00Z"))).toBe("2701");
    expect(woYymm(new Date("2026-12-14T03:00:00Z"))).toBe("2612");
  });

  it("kunci counter per jenis per bulan & parse balik", () => {
    expect(woCounterKey("gangguan", "2612")).toBe("wo:GGN:2612");
    expect(parseWoCode("WO-PND-2612-0007")).toEqual({ type: "relocate", yymm: "2612", seq: 7 });
    expect(parseWoCode("WO-XXX-2612-0007")).toBeNull();
    expect(parseWoCode("PSB-2612-0007")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Skema payload & submission
// ---------------------------------------------------------------------------
describe("skema payload", () => {
  it("build_rk: area wajib, nomor RK 1..2, lokasi di Indonesia", () => {
    const s = WO_PAYLOAD_SCHEMAS.build_rk;
    expect(s.safeParse({ areaId: U(1), rkNo: 1, plannedLocation: MONAS, placement: "Tiang" }).success).toBe(true);
    expect(s.safeParse({ areaId: U(1), rkNo: 3 }).success).toBe(false);
    expect(s.safeParse({ rkNo: 1 }).success).toBe(false);
    expect(s.safeParse({ areaId: U(1), rkNo: 1, plannedLocation: { lat: 106.8, lng: -6.1 } }).success).toBe(false);
  });

  it("build_odp: port RK 1..8, ODP induk opsional", () => {
    const s = WO_PAYLOAD_SCHEMAS.build_odp;
    expect(s.safeParse({ rkId: U(1), rkPort: 8, parentOdpId: U(2) }).success).toBe(true);
    expect(s.safeParse({ rkId: U(1), rkPort: 9 }).success).toBe(false);
  });

  it("psb/gangguan/relocate wajib layanan; gangguan sumber bawaan manual", () => {
    expect(WO_PAYLOAD_SCHEMAS.psb.safeParse({ requestedDate: "2026-12-20" }).success).toBe(false);
    const g = WO_PAYLOAD_SCHEMAS.gangguan.parse({ subscriptionId: U(1), complaint: "LOS merah" });
    expect(g.source).toBe("manual");
    expect(WO_PAYLOAD_SCHEMAS.gangguan.safeParse({ subscriptionId: U(1), complaint: " " }).success).toBe(false);
    expect(WO_PAYLOAD_SCHEMAS.relocate.safeParse({ subscriptionId: U(1), newLocation: MONAS }).success).toBe(false);
    expect(WO_PAYLOAD_SCHEMAS.relocate.safeParse({ subscriptionId: U(1), newLocation: MONAS, newOdpPortId: U(3) }).success).toBe(true);
  });

  it("device_swap: SN lama dinormalisasi huruf besar & divalidasi", () => {
    expect(WO_PAYLOAD_SCHEMAS.device_swap.parse({ subscriptionId: U(1), oldOnuSn: " zteg0000000a " }).oldOnuSn).toBe("ZTEG0000000A");
    expect(WO_PAYLOAD_SCHEMAS.device_swap.safeParse({ subscriptionId: U(1), oldOnuSn: "ZTE123" }).success).toBe(false);
  });
});

describe("skema submission", () => {
  it("redaman dibatasi -40..+10 dBm", () => {
    const s = WO_SUBMISSION_SCHEMAS.gangguan;
    expect(s.safeParse({ powerAfterDbm: -21.5 }).success).toBe(true);
    expect(s.safeParse({ powerAfterDbm: -40 }).success).toBe(true);
    expect(s.safeParse({ powerAfterDbm: 10 }).success).toBe(true);
    const low = s.safeParse({ powerAfterDbm: -41 });
    expect(low.success).toBe(false);
    expect(low.error?.issues[0]?.message).toMatch(/minimal -40/);
    expect(s.safeParse({ powerAfterDbm: 10.5 }).success).toBe(false);
    expect(s.safeParse({ powerAfterDbm: "abc" }).success).toBe(false);
  });

  it("PSB boleh disimpan sebagian per tahap", () => {
    const s = WO_SUBMISSION_SCHEMAS.psb;
    const stage1 = s.parse({ stage1: { oltPonCode: "1/1/3", ontSn: "zteg00000001", onuIndex: 5 } });
    expect(stage1.stage1).toEqual({ oltPonCode: "1.1.3", ontSn: "ZTEG00000001", onuIndex: 5 });
    expect(s.safeParse({ stage2: { onuRxDbm: -19.2 } }).success).toBe(true);
    expect(s.safeParse({ stage1: { onuIndex: 129 } }).success).toBe(false);
    expect(s.safeParse({ stage1: { oltPonCode: "gpon 1" } }).success).toBe(false);
    expect(s.safeParse({ final: { firstPayment: { amount: -1 } } }).success).toBe(false);
    expect(s.safeParse({ final: { firstPayment: { amount: 150000, method: "qris" } } }).success).toBe(false);
  });

  it("material: itemId + qty > 0", () => {
    const s = WO_SUBMISSION_SCHEMAS.build_rk;
    expect(s.safeParse({ materials: [{ itemId: U(9), qty: 2.5 }] }).success).toBe(true);
    expect(s.safeParse({ materials: [{ itemId: U(9), qty: 0 }] }).success).toBe(false);
    expect(s.safeParse({ materials: [{ itemId: "kabel", qty: 1 }] }).success).toBe(false);
  });

  it("redaman output RK maksimal 8 port, boleh null saat draft", () => {
    const s = WO_SUBMISSION_SCHEMAS.build_rk;
    expect(s.safeParse({ outputPowerDbm: [-18, null, -18.4] }).success).toBe(true);
    expect(s.safeParse({ outputPowerDbm: Array(9).fill(-18) }).success).toBe(false);
    expect(s.safeParse({ outputPowerDbm: [-18, -55] }).success).toBe(false);
  });

  it("gabung simpanan sebagian per tahap", () => {
    const base = { stage1: { oltPonCode: "1.1.1", ontSn: "ZTEG00000001" }, materials: [{ itemId: U(1), qty: 1 }] };
    const merged = mergeWoSubmission("psb", base, { stage1: { onuIndex: 4 }, stage2: { onuRxDbm: -20 } });
    expect(merged).toEqual({
      stage1: { oltPonCode: "1.1.1", ontSn: "ZTEG00000001", onuIndex: 4 },
      stage2: { onuRxDbm: -20 },
      materials: [{ itemId: U(1), qty: 1 }],
    });
    // Jenis lain: kunci tingkat atas diganti
    expect(mergeWoSubmission("gangguan", { photoIds: [U(1)], actionTaken: "a" }, { photoIds: [U(2)] })).toEqual({
      photoIds: [U(2)],
      actionTaken: "a",
    });
    expect(mergeWoSubmission("gangguan", null, undefined)).toEqual({});
  });

  it("hasil provisioning OLT di tahap 1 dikunci dari simpanan teknisi; penandanya tidak bisa dikirim teknisi", () => {
    const provisioned = { stage1: { oltPonCode: "1.1.2", ontSn: "ZTEG00000002", onuIndex: 5, oltProvisioned: true }, stage2: { onuRxDbm: -19 } };
    expect(isOltProvisioned(provisioned)).toBe(true);
    expect(isOltProvisioned({ stage1: { ontSn: "ZTEG00000002" } })).toBe(false);
    expect(isOltProvisioned(null)).toBe(false);
    const merged = mergeWoSubmission("psb", provisioned, {
      stage1: { oltPonCode: null, ontSn: "ZTEG00000009", onuIndex: 9, ontModelId: U(3), oltProvisioned: false },
      stage2: { onuRxDbm: -21 },
    });
    expect(merged.stage1).toEqual({ oltPonCode: "1.1.2", ontSn: "ZTEG00000002", onuIndex: 5, oltProvisioned: true, ontModelId: U(3) });
    expect(merged.stage2).toEqual({ onuRxDbm: -21 });
    // Belum diprovisioning: teknisi bebas mengisi, tapi tidak bisa memasang penanda sendiri
    const manual = mergeWoSubmission("psb", {}, { stage1: { ontSn: "ZTEG00000003", oltProvisioned: true } });
    expect(manual.stage1).toEqual({ ontSn: "ZTEG00000003" });
    expect(isOltProvisioned(manual)).toBe(false);
  });

  it("oltLockedPaths: PON, SN ONT, dan nomor ONU terkunci hanya untuk WO bertahap yang sudah diprovisioning (juga bagi admin)", () => {
    const provisioned = { stage1: { oltPonCode: "1.1.2", ontSn: "ZTEG00000002", onuIndex: 5, oltProvisioned: true } };
    expect(oltLockedPaths("psb", provisioned)).toEqual(["stage1.oltPonCode", "stage1.ontSn", "stage1.onuIndex"]);
    expect(oltLockedPaths("relocate", provisioned)).toHaveLength(3);
    // model ONT dan redaman tetap boleh diisi
    expect(oltLockedPaths("psb", provisioned)).not.toContain("stage1.ontModelId");
    expect(oltLockedPaths("psb", { stage1: { ontSn: "ZTEG00000002" } })).toEqual([]);
    expect(oltLockedPaths("psb", null)).toEqual([]);
    expect(oltLockedPaths("gangguan", provisioned)).toEqual([]);
  });

  it("rujukan submission untuk dicek API", () => {
    const refs = woSubmissionRefs("psb", {
      stage1: { ontModelId: U(5) },
      final: { photoHouseIds: [U(1), U(2)], photoModemIds: [U(2)], firstPayment: { cashAccountId: U(7) } },
      materials: [{ itemId: U(8), qty: 1 }],
    });
    expect(refs).toEqual({
      attachmentIds: [U(1), U(2)],
      itemIds: [U(8)],
      staffIds: [],
      ontModelIds: [U(5)],
      cashAccountIds: [U(7)],
      odpIds: [],
    });
    expect(woSubmissionRefs("build_odp", { photoInsideIds: [U(1)], personInChargeStaffId: U(3), parentOdpId: U(4) })).toMatchObject({
      attachmentIds: [U(1)],
      staffIds: [U(3)],
      odpIds: [U(4)],
    });
  });
});

// ---------------------------------------------------------------------------
// Checklist
// ---------------------------------------------------------------------------
const completeRk = {
  installLocation: MONAS,
  cableType: "ADSS 12 core",
  cableLengthM: 350,
  photoInsideIds: [U(1)],
  photoFarIds: [U(2)],
  inputPowerDbm: -12.5,
  outputPowerDbm: Array(8).fill(-21.1),
  personInChargeStaffId: U(3),
};

const completePsb = {
  stage1: { oltPonCode: "1.1.1", ontSn: "ZTEG00000001", ontModelId: U(4), onuIndex: 3 },
  stage2: { onuTxDbm: 2.1, onuRxDbm: -19.5 },
  final: {
    photoHouseIds: [U(1)],
    photoModemIds: [U(2)],
    photoSpeedtestIds: [U(3)],
    odpPortPowerDbm: -18.9,
    dropCableLengthM: 120,
    firstPayment: { amount: 150000, method: "transfer", cashAccountId: U(5) },
  },
};

describe("checklist kelengkapan", () => {
  it("RK: semua isian wajib termasuk 8 port output", () => {
    expect(isWoSubmissionComplete("build_rk", completeRk)).toBe(true);
    expect(woMissingFields("build_rk", {})).toEqual([
      "Titik lokasi terpasang",
      "Tipe kabel",
      "Panjang kabel (m)",
      "Foto tampak dalam",
      "Foto tampak jauh",
      "Redaman input (dBm)",
      "Redaman output port 1–8",
      "Penanggung jawab",
    ]);
    const partial = { ...completeRk, outputPowerDbm: [...Array(7).fill(-20), null] };
    expect(woMissingFields("build_rk", partial)).toEqual(["Redaman output port 1–8"]);
    expect(woMissingFields("build_rk", { ...completeRk, photoFarIds: [] })).toEqual(["Foto tampak jauh"]);
  });

  it("PSB: dikelompokkan per tahap; pembayaran 0 tidak butuh metode & akun kas", () => {
    expect(isWoSubmissionComplete("psb", completePsb)).toBe(true);
    const list = woChecklist("psb", { stage1: completePsb.stage1 });
    expect(list.filter((c) => c.section === "Tahap 1 · Registrasi ONT").every((c) => c.done)).toBe(true);
    expect(list.filter((c) => c.section === "Tahap 2 · Redaman ONU").some((c) => c.done)).toBe(false);
    const gratis = { ...completePsb, final: { ...completePsb.final, firstPayment: { amount: 0 } } };
    expect(isWoSubmissionComplete("psb", gratis)).toBe(true);
    const tanpaAkun = { ...completePsb, final: { ...completePsb.final, firstPayment: { amount: 150000, method: "cash" } } };
    expect(woMissingFields("psb", tanpaAkun)).toEqual(["Akun kas penerima"]);
  });

  it("pindah alamat: seperti PSB tanpa pembayaran", () => {
    const { firstPayment: _ignored, ...final } = completePsb.final;
    expect(isWoSubmissionComplete("relocate", { ...completePsb, final })).toBe(true);
    expect(woChecklist("relocate", {}).some((c) => c.key.includes("firstPayment"))).toBe(false);
  });

  it("cabut: SN wajib hanya bila ONT dikembalikan", () => {
    expect(woMissingFields("dismantle", { ontReturned: false, photoIds: [U(1)] })).toEqual([]);
    expect(woMissingFields("dismantle", { ontReturned: true, photoIds: [U(1)] })).toEqual(["SN ONT yang dikembalikan"]);
    expect(woMissingFields("dismantle", {})).toEqual(["ONT dikembalikan / tidak", "Foto pencabutan"]);
  });

  it("gangguan, ganti perangkat & buka area", () => {
    expect(woMissingFields("gangguan", { causeCategory: "connector", actionTaken: "Ganti konektor", photoIds: [U(1)] })).toEqual([
      "Redaman setelah perbaikan (dBm)",
    ]);
    expect(isWoSubmissionComplete("device_swap", { newOntSn: "ZTEG00000002", oldDeviceCondition: "faulty", onuRxDbm: -20 })).toBe(true);
    expect(woMissingFields("open_area", { summary: "" })).toEqual(["Ringkasan survei"]);
  });

  it("skema final = nilai valid + checklist lengkap (path error per isian)", () => {
    const r = woFinalSubmissionSchema("psb").safeParse({ stage1: completePsb.stage1 });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path.join("."));
    expect(paths).toContain("stage2.onuRxDbm");
    expect(paths).toContain("final.firstPayment.amount");
    expect(woFinalSubmissionSchema("psb").safeParse(completePsb).success).toBe(true);
    expect(woFinalSubmissionSchema("build_rk").safeParse({ ...completeRk, inputPowerDbm: -60 }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Hak akses
// ---------------------------------------------------------------------------
describe("hak akses work order", () => {
  const wo = (status: WoStatus, type: "psb" | "gangguan" = "psb") => ({ type, status });

  it("peran & cakupan", () => {
    expect(woPermissions(["owner"])).toMatchObject({ viewAll: true, workAll: true });
    expect(woPermissions(["admin"]).createTypes).toEqual([...WO_TYPES]);
    expect(woPermissions(["noc"])).toMatchObject({ viewAll: true, createTypes: ["gangguan"], manageTypes: ["gangguan"], workAll: false });
    expect(woPermissions(["teknisi"])).toMatchObject({ viewAll: false, viewAssigned: true, workAssigned: true, createTypes: [] });
    expect(woPermissions(["sales"])).toMatchObject({ viewAll: false, viewOwnLeads: true, createTypes: [], manageTypes: [] });
    expect(canUseWorkOrders(woPermissions(["kasir"]))).toBe(false);
  });

  it("teknisi hanya melihat WO yang ditugaskan; sales hanya WO dari lead miliknya", () => {
    const t = woPermissions(["teknisi"]);
    expect(canViewWorkOrder(t, { isAssignee: true, isOwnLead: false })).toBe(true);
    expect(canViewWorkOrder(t, { isAssignee: false, isOwnLead: true })).toBe(false);
    const s = woPermissions(["sales"]);
    expect(canViewWorkOrder(s, { isAssignee: false, isOwnLead: true })).toBe(true);
    expect(canViewWorkOrder(s, { isAssignee: false, isOwnLead: false })).toBe(false);
    expect(canViewWorkOrder(woPermissions(["noc"]), { isAssignee: false, isOwnLead: false })).toBe(true);
  });

  it("tombol aksi hanya untuk transisi yang sah", () => {
    const admin = woPermissions(["admin"]);
    expect(woAvailableActions(admin, wo("draft"), { isAssignee: false })).toMatchObject({
      update: true,
      assign: true,
      start: false,
      submit: false,
      cancel: true,
      dispatch: false,
      validate: false,
    });
    expect(woAvailableActions(admin, wo("submitted"), { isAssignee: false })).toMatchObject({ return: true, cancel: true, update: false });
    expect(woAvailableActions(admin, wo("closed"), { isAssignee: false })).toMatchObject({ cancel: false, update: false, assign: false });

    const tek = woPermissions(["teknisi"]);
    expect(woAvailableActions(tek, wo("assigned"), { isAssignee: true })).toMatchObject({ start: true, cancel: false, update: false });
    expect(woAvailableActions(tek, wo("assigned"), { isAssignee: false }).start).toBe(false);
    expect(woAvailableActions(tek, wo("in_progress"), { isAssignee: true })).toMatchObject({ saveSubmission: true, submit: true, return: false });

    const noc = woPermissions(["noc"]);
    expect(woAvailableActions(noc, wo("assigned", "gangguan"), { isAssignee: false })).toMatchObject({ update: true, cancel: true, dispatch: true });
    expect(woAvailableActions(noc, wo("assigned", "psb"), { isAssignee: false })).toMatchObject({ update: false, cancel: false, dispatch: false });
  });
});

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------
describe("dispatch ke grup teknisi", () => {
  it("template per jenis; jenis lain memakai WO_UMUM yang ada di template default", () => {
    expect(woDispatchTemplateKey("psb")).toBe("WO_PSB");
    expect(woDispatchTemplateKey("build_rk")).toBe("WO_RK");
    expect(woDispatchTemplateKey("build_odp")).toBe("WO_ODP");
    const keys = new Set(DEFAULT_MESSAGE_TEMPLATES.map((t) => t.key));
    for (const t of WO_TYPES) expect(keys.has(woDispatchTemplateKey(t)), t).toBe(true);
    expect(DEFAULT_WORK_ORDER_SETTINGS.technicianGroupKey).toBe("technician_group");
  });

  it("variabel kosong diisi '-' & lokasi jadi koordinat + link Maps", () => {
    expect(fillDispatchVariables({ a: "", b: null, c: undefined, d: 0, e: " x " })).toEqual({ a: "-", b: "-", c: "-", d: "0", e: "x" });
    expect(locationVariables(null)).toEqual({ koordinat: "-", link_maps: "-" });
    expect(locationVariables(MONAS)).toEqual({ koordinat: "-6.175400,106.827200", link_maps: "https://maps.google.com/?q=-6.1754,106.8272" });
  });
});

describe("stripIdFromSubmission", () => {
  const A = "00000000-0000-4000-8000-0000000000a1";
  const B = "00000000-0000-4000-8000-0000000000b2";
  it("membuang ID dari semua daftar, termasuk yang bersarang", () => {
    const sub = { photoIds: [A, B], final: { photoHouseIds: [A], photoModemIds: [B] }, note: A };
    expect(stripIdFromSubmission(sub, A)).toEqual({ photoIds: [B], final: { photoHouseIds: [], photoModemIds: [B] }, note: A });
  });
  it("mengembalikan objek yang sama bila ID tidak ada", () => {
    const sub = { photoIds: [B], final: { photoHouseIds: [B] } };
    expect(stripIdFromSubmission(sub, A)).toBe(sub);
  });
});
