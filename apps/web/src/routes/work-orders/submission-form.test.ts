import type { WoType } from "@omvi/core";
import { describe, expect, it } from "vitest";
import type { WoDetail } from "../../lib/types";
import { initialDraft, OLT_LOCKED_HINT, SPECS, toSubmission } from "./submission-form";

const wo = (submission: unknown) => ({ payload: {}, submission }) as unknown as WoDetail;

describe("isian yang dikunci provisioning OLT (form desktop)", () => {
  const provisioned = { stage1: { oltPonCode: "1.1.2", ontSn: "ZTEG00000002", onuIndex: 5, oltProvisioned: true, ontModelId: "model-uji" } };

  it("PON, SN, dan nomor ONU tidak ikut dikirim ulang, tetapi isian lain tetap", () => {
    const draft = initialDraft("psb", provisioned);
    expect(draft["stage1.ontSn"]).toBe("ZTEG00000002"); // tetap tampil (read-only) di form
    const out = toSubmission("psb", draft, wo(provisioned));
    const stage1 = (out.stage1 ?? {}) as Record<string, unknown>;
    expect(stage1).not.toHaveProperty("oltPonCode");
    expect(stage1).not.toHaveProperty("ontSn");
    expect(stage1).not.toHaveProperty("onuIndex");
    expect(stage1.ontModelId).toBe("model-uji");
  });

  it("tanpa provisioning, isian itu dikirim seperti biasa", () => {
    const manual = { stage1: { oltPonCode: "1.1.2", ontSn: "zteg00000002", onuIndex: 5 } };
    const out = toSubmission("psb", initialDraft("psb", manual), wo(manual));
    expect(out.stage1).toMatchObject({ oltPonCode: "1.1.2", ontSn: "ZTEG00000002", onuIndex: 5 });
  });

  it("jalur terkunci memang ada di spesifikasi form dan petunjuknya jelas", () => {
    const paths = SPECS["psb" as WoType].map((s) => s.path);
    for (const p of ["stage1.oltPonCode", "stage1.ontSn", "stage1.onuIndex"]) expect(paths).toContain(p);
    expect(OLT_LOCKED_HINT).toMatch(/provisioning OLT/);
  });
});
