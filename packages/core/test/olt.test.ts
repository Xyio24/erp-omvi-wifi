import { describe, expect, it } from "vitest";
import {
  OLT_ACTIONS,
  OLT_READ_ACTIONS,
  isFinalOltRunStatus,
  isOltReadAction,
  oltCliProblem,
  removalConfirmationMatches,
  resolveOltMode,
  resolveRotationMode,
  rotationEligibility,
  rotationRetryStep,
  canCancelRotation,
  sameOnuSn,
  OPEN_ROTATION_STATUSES,
} from "../src";

describe("resolveOltMode (kill switch menang atas saklar per OLT)", () => {
  it("live hanya bila saklar global (zte) dimatikan DAN OLT diaktifkan live", () => {
    expect(resolveOltMode({ zteDryRun: false, oltLive: true }).mode).toBe("live");
  });
  it("dry-run global (zte) menang walau OLT live", () => {
    const r = resolveOltMode({ zteDryRun: true, oltLive: true }, "OLT Uji");
    expect(r.mode).toBe("dry_run");
    expect(r.reason).toMatch(/OLT ZTE/);
  });
  it("nilai lama provisioning.dryRun diabaikan (satu saklar global, keputusan #95)", () => {
    const legacy = { zteDryRun: false, provisioningDryRun: true, oltLive: true } as Parameters<typeof resolveOltMode>[0];
    expect(resolveOltMode(legacy).mode).toBe("live");
  });
  it("OLT yang belum diaktifkan live tetap dry-run", () => {
    const r = resolveOltMode({ zteDryRun: false, oltLive: false }, "OLT Uji");
    expect(r).toEqual({ mode: "dry_run", reason: "mode live belum diaktifkan untuk OLT Uji" });
  });
});

describe("aksi OLT", () => {
  it("aksi baca = tes koneksi, scan, detail; sisanya aksi tulis", () => {
    expect([...OLT_READ_ACTIONS]).toEqual(["test_connection", "scan_uncfg", "onu_detail"]);
    for (const a of OLT_ACTIONS) expect(isOltReadAction(a)).toBe(OLT_READ_ACTIONS.includes(a));
    expect(isOltReadAction("provision")).toBe(false);
    expect(isOltReadAction("rotate_pppoe")).toBe(false);
  });
  it("status akhir", () => {
    expect(isFinalOltRunStatus("queued")).toBe(false);
    expect(isFinalOltRunStatus("running")).toBe(false);
    for (const s of ["ok", "failed", "dry_run"] as const) expect(isFinalOltRunStatus(s)).toBe(true);
  });
  it("kredensial CLI lengkap", () => {
    expect(oltCliProblem({ mgmtHost: "192.0.2.10", cliUsername: "noc-uji", hasCliPassword: true })).toBeNull();
    expect(oltCliProblem({ mgmtHost: null, cliUsername: "x", hasCliPassword: true })).toMatch(/IP/);
    expect(oltCliProblem({ mgmtHost: "192.0.2.10", cliUsername: null, hasCliPassword: true })).toMatch(/username/);
    expect(oltCliProblem({ mgmtHost: "192.0.2.10", cliUsername: "x", hasCliPassword: false })).toMatch(/password/);
  });
  it("konfirmasi hapus ONU = ID pelanggan (tanpa beda huruf besar/kecil)", () => {
    expect(removalConfirmationMatches(" tstm-0001 ", "TSTM-0001")).toBe(true);
    expect(removalConfirmationMatches("TSTM-0002", "TSTM-0001")).toBe(false);
    expect(removalConfirmationMatches("", "")).toBe(false);
  });
});

describe("rotasi password PPPoE", () => {
  it("langkah ulang: ONU untuk pending/failed, router untuk onu_done, tidak ada untuk status akhir", () => {
    expect(rotationRetryStep("pending")).toBe("onu");
    expect(rotationRetryStep("failed")).toBe("onu");
    expect(rotationRetryStep("onu_unsure")).toBe("onu");
    expect(rotationRetryStep("onu_done")).toBe("router");
    for (const s of ["completed", "simulated", "cancelled"] as const) expect(rotationRetryStep(s)).toBeNull();
  });
  it("pembatalan hanya bila pasti belum ada yang terkirim ke ONU; onu_unsure/onu_done tetap terbuka", () => {
    expect(canCancelRotation("pending")).toBe(true);
    expect(canCancelRotation("failed")).toBe(true);
    for (const s of ["onu_unsure", "onu_done", "completed", "simulated", "cancelled"] as const) expect(canCancelRotation(s), s).toBe(false);
    expect(OPEN_ROTATION_STATUSES).toContain("onu_unsure");
  });
  it("SN ONU dibandingkan tanpa beda huruf besar/kecil; kosong tidak pernah cocok", () => {
    expect(sameOnuSn("zteg00000001", " ZTEG00000001 ")).toBe(true);
    expect(sameOnuSn("ZTEG00000001", "ZTEG00000002")).toBe(false);
    expect(sameOnuSn(null, null)).toBe(false);
    expect(sameOnuSn("", "")).toBe(false);
  });
  it("rotasi nyata hanya bila OLT dan router sama-sama live", () => {
    expect(resolveRotationMode("live", "live").mode).toBe("live");
    expect(resolveRotationMode("live", "dry_run").mode).toBe("dry_run");
    expect(resolveRotationMode("dry_run", "live").mode).toBe("dry_run");
    expect(resolveRotationMode("live", "dry_run").reason).toMatch(/router/);
  });
  it("kelayakan layanan", () => {
    expect(rotationEligibility({ status: "active", ponPortId: "p", onuIndex: 5 })).toEqual({ ok: true });
    expect(rotationEligibility({ status: "terminated", ponPortId: "p", onuIndex: 5 }).ok).toBe(false);
    expect(rotationEligibility({ status: "pending_install", ponPortId: "p", onuIndex: 5 }).ok).toBe(false);
    expect(rotationEligibility({ status: "active", ponPortId: null, onuIndex: 5 }).ok).toBe(false);
    expect(rotationEligibility({ status: "active", ponPortId: "p", onuIndex: null }).ok).toBe(false);
  });
});
