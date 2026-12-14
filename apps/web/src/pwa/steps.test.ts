import { RK_PORT_COUNT, WO_TYPES, woChecklist, type WoType } from "@omvi/core";
import { describe, expect, it } from "vitest";
import { buildSteps, firstIncompleteStep, stepProgress } from "./steps";

/** Isian form (path) sama dengan SPECS di submission-form.tsx; dicocokkan dengan checklist core di bawah. */
const PSB_PATHS = [
  "stage1.oltPonCode",
  "stage1.ontSn",
  "stage1.ontModelId",
  "stage1.onuIndex",
  "stage2.onuTxDbm",
  "stage2.onuRxDbm",
  "final.photoHouseIds",
  "final.photoModemIds",
  "final.photoSpeedtestIds",
  "final.odpPortPowerDbm",
  "final.dropCableLengthM",
  "final.firstPayment.amount",
  "final.firstPayment.method",
  "final.firstPayment.cashAccountId",
  "final.notes",
  "materials",
];

describe("langkah form", () => {
  it("PSB: registrasi ONT -> redaman -> foto & pengukuran -> pembayaran -> material", () => {
    const steps = buildSteps("psb", PSB_PATHS);
    expect(steps.map((s) => s.id)).toEqual(["ont", "redaman", "foto", "bayar", "material"]);
    expect(steps[0]!.paths).toEqual(["stage1.oltPonCode", "stage1.ontSn", "stage1.ontModelId", "stage1.onuIndex"]);
    expect(steps[2]!.paths).toEqual(["final.photoHouseIds", "final.photoModemIds", "final.photoSpeedtestIds", "final.odpPortPowerDbm", "final.dropCableLengthM"]);
    expect(steps[4]!.paths).toEqual(["final.notes", "materials"]);
  });

  it("pindah alamat: tanpa langkah pembayaran", () => {
    const steps = buildSteps("relocate", PSB_PATHS.filter((p) => !p.includes("firstPayment")));
    expect(steps.map((s) => s.id)).toEqual(["ont", "redaman", "foto", "material"]);
  });

  it("RK/ODP: lokasi, redaman port, foto, material", () => {
    const paths = ["installLocation", "cableType", "cableLengthM", "photoInsideIds", "photoFarIds", "inputPowerDbm", "outputPowerDbm", "personInChargeStaffId", "notes", "materials"];
    expect(buildSteps("build_rk", paths).map((s) => s.id)).toEqual(["lokasi", "redaman", "foto", "material"]);
    expect(buildSteps("build_odp", ["parentOdpPortNo", ...paths]).find((s) => s.id === "lokasi")!.paths).toContain("parentOdpPortNo");
  });

  it("jenis sederhana: hasil + material; langkah kosong dibuang", () => {
    expect(buildSteps("gangguan", ["causeCategory", "actionTaken", "photoIds", "powerAfterDbm", "notes", "materials"]).map((s) => s.id)).toEqual(["hasil", "material"]);
    expect(buildSteps("dismantle", ["ontReturned", "ontSn", "photoIds"]).map((s) => s.id)).toEqual(["hasil"]);
  });

  it("isian tak dikenal tidak hilang: masuk langkah terakhir", () => {
    const steps = buildSteps("build_rk", ["installLocation", "isianBaru"]);
    expect(steps.flatMap((s) => s.paths).sort()).toEqual(["installLocation", "isianBaru"]);
  });

  it("setiap isian wajib di checklist core punya langkah (semua jenis WO)", () => {
    for (const type of WO_TYPES) {
      // Semua isian bersyarat dibuat aktif supaya seluruh kunci checklist muncul
      const keys = woChecklist(type, { ontReturned: true, final: { firstPayment: { amount: 1 } } }).map((c) => c.key);
      const steps = buildSteps(type as WoType, keys);
      const placed = steps.flatMap((s) => s.paths);
      expect(placed.sort(), type).toEqual([...keys].sort());
    }
  });

  it("jumlah port output sama dengan RK_PORT_COUNT (8)", () => {
    expect(RK_PORT_COUNT).toBe(8);
  });
});

describe("kemajuan langkah", () => {
  const steps = buildSteps("psb", PSB_PATHS);
  const done = (keys: string[]) => PSB_PATHS.map((key) => ({ key, done: keys.includes(key) }));

  it("menghitung isian wajib per langkah", () => {
    const list = done(["stage1.ontSn", "stage1.oltPonCode"]);
    expect(stepProgress(steps[0]!, list)).toEqual({ done: 2, total: 4, complete: false });
    expect(stepProgress(steps[1]!, list)).toEqual({ done: 0, total: 2, complete: false });
  });

  it("langkah tanpa isian wajib dianggap selesai", () => {
    expect(stepProgress({ id: "x", title: "x", paths: ["notes"] }, [])).toEqual({ done: 0, total: 0, complete: true });
  });

  it("langkah pertama yang belum lengkap", () => {
    const stage1 = ["stage1.oltPonCode", "stage1.ontSn", "stage1.ontModelId", "stage1.onuIndex"];
    expect(firstIncompleteStep(steps, done([]))).toBe(0);
    expect(firstIncompleteStep(steps, done(stage1))).toBe(1);
    expect(firstIncompleteStep(steps, done(PSB_PATHS))).toBe(-1);
  });
});
