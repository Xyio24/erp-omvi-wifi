import { describe, expect, it } from "vitest";
import {
  applyBlockers,
  applyRequirements,
  approvalFigures,
  backupNoteValid,
  buildApplyRequest,
  canSubmitApply,
  EMPTY_APPLY_FORM,
  overwriteSummary,
  phraseMatches,
  type ApplyForm,
} from "./apply-dialog-model";
import { financeRun, runView } from "./fixtures";

const form = (over: Partial<ApplyForm> = {}): ApplyForm => ({ ...EMPTY_APPLY_FORM, ...over });

describe("tingkat konfirmasi", () => {
  it("topologi biasa standar, pembayaran keuangan, mode timpa timpa", () => {
    expect(applyRequirements(runView()).tier).toBe("standar");
    expect(applyRequirements(financeRun()).tier).toBe("keuangan");
    expect(applyRequirements(runView({ update: true, confirmPhrase: "TIMPA 3 DATA TOPOLOGI", requiresBackupNote: true })).tier).toBe("timpa");
  });

  it("tingkat standar hanya butuh pengakuan cadangan, dan pengakuan peringatan bila ada peringatan", () => {
    const run = runView();
    expect(applyBlockers(run, form())).toEqual(["Centang bahwa cadangan database sudah dibuat."]);
    expect(canSubmitApply(run, form({ backupConfirmed: true }))).toBe(true);
    const warned = runView({ warningCount: 3, outcome: "ada-peringatan", issueCounts: { error: 0, warning: 3, info: 0 } });
    expect(applyBlockers(warned, form({ backupConfirmed: true }))).toEqual(["Centang bahwa semua peringatan sudah dibaca."]);
    expect(canSubmitApply(warned, form({ backupConfirmed: true, warningsAck: true }))).toBe(true);
  });

  it("tingkat keuangan menambah catatan cadangan 3 sampai 80 karakter dan frasa ketik", () => {
    const run = financeRun();
    expect(applyBlockers(run, form({ backupConfirmed: true }))).toEqual(["Isi catatan cadangan (3 sampai 80 karakter).", "Ketik frasa konfirmasi persis seperti yang tertulis."]);
    expect(canSubmitApply(run, form({ backupConfirmed: true, backupNote: "ab", phrase: "SIMPAN 40 PEMBAYARAN" }))).toBe(false);
    expect(canSubmitApply(run, form({ backupConfirmed: true, backupNote: "x".repeat(81), phrase: "SIMPAN 40 PEMBAYARAN" }))).toBe(false);
    expect(canSubmitApply(run, form({ backupConfirmed: true, backupNote: "cadangan uji", phrase: "SIMPAN 40 PEMBAYARAN" }))).toBe(true);
  });

  it("frasa dibandingkan seperti di server: spasi, huruf besar kecil tidak dibedakan, angka harus sama", () => {
    expect(phraseMatches("  simpan   40 pembayaran ", "SIMPAN 40 PEMBAYARAN")).toBe(true);
    expect(phraseMatches("SIMPAN 41 PEMBAYARAN", "SIMPAN 40 PEMBAYARAN")).toBe(false);
    expect(phraseMatches("", "SIMPAN 40 PEMBAYARAN")).toBe(false);
    expect(phraseMatches("apa saja", null)).toBe(false);
  });

  it("catatan cadangan dihitung setelah spasi ujung dibuang", () => {
    expect(backupNoteValid("   ab   ")).toBe(false);
    expect(backupNoteValid("  abc ")).toBe(true);
    expect(backupNoteValid("x".repeat(80))).toBe(true);
  });

  it("total kas tidak cocok menghalangi simpan walau semua kotak terisi", () => {
    const run = financeRun({ step: "cash", tables: [{ title: "Total per akun", columns: ["Akun", "Status"], rows: [{ cells: ["Kas tunai", "TIDAK COCOK"], tone: "danger" }] }], confirmPhrase: "SIMPAN 40 TRANSAKSI KAS" });
    const filled = form({ backupConfirmed: true, backupNote: "cadangan uji", phrase: "SIMPAN 40 TRANSAKSI KAS" });
    expect(canSubmitApply(run, filled)).toBe(false);
    expect(applyBlockers(run, filled)).toEqual(["Ada total yang tidak cocok. Perbaiki sumbernya, lalu simulasikan lagi."]);
  });

  it("simulasi tanpa izin simpan tidak bisa dikirim", () => {
    expect(applyBlockers(runView({ reviewId: null }), form({ backupConfirmed: true }))).toEqual(["Simulasi ini tidak punya izin simpan. Simulasikan lagi."]);
  });
});

describe("badan permintaan simpan", () => {
  it("standar: tanpa frasa, dengan pengakuan cadangan; jumlah peringatan dikirim bila ada", () => {
    const run = runView({ warningCount: 2 });
    expect(buildApplyRequest(run, form({ backupConfirmed: true, warningsAck: true }))).toEqual({
      reviewId: run.reviewId,
      step: "topology",
      update: false,
      backup: { confirmed: true, note: "" },
      warningsAcknowledged: 2,
    });
    expect(buildApplyRequest(runView(), form({ backupConfirmed: true }))).not.toHaveProperty("warningsAcknowledged");
    expect(buildApplyRequest(runView(), form({ backupConfirmed: true }))).not.toHaveProperty("confirmPhrase");
  });

  it("keuangan: frasa dan catatan cadangan dikirim tanpa spasi ujung", () => {
    const run = financeRun();
    expect(buildApplyRequest(run, form({ backupConfirmed: true, backupNote: "  cadangan uji ", phrase: " simpan 40 pembayaran " }))).toMatchObject({
      step: "payments",
      update: false,
      confirmPhrase: "simpan 40 pembayaran",
      backup: { confirmed: true, note: "cadangan uji" },
    });
  });
});

describe("angka yang harus terlihat saat menyetujui", () => {
  it("semua angka uang ditambah angka bernada peringatan atau bahaya", () => {
    const run = financeRun({
      figures: [
        { label: "Total", kind: "money", value: 1_000_000 },
        { label: "Dilewati", kind: "count", value: 2, tone: "warning" },
        { label: "Dibuat", kind: "count", value: 40 },
      ],
    });
    expect(approvalFigures(run).map((f) => f.label)).toEqual(["Total", "Dilewati"]);
  });

  it("ringkasan mode timpa hanya untuk topologi dan lead", () => {
    expect(overwriteSummary("topology")).toContain("diganti dengan isi spreadsheet");
    expect(overwriteSummary("leads")).toContain("tidak diturunkan");
    expect(overwriteSummary("customers")).toBeNull();
    expect(overwriteSummary("payments")).toBeNull();
  });
});
