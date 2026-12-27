import { describe, expect, it } from "vitest";
import { ApiError } from "../../lib/api";
import { financeRun, fileView, importState, IN_ONE_HOUR, NOW, runView, stepView } from "./fixtures";
import {
  allRequiredDone,
  ambiguousFiles,
  DEFAULT_COMPARE_OPTIONS,
  DEFAULT_STEP_OPTIONS,
  errorSpendsReview,
  formatBytes,
  formatClock,
  formatDuration,
  formatFigureValue,
  hasAccountMismatch,
  hasReport,
  importErrorMessage,
  importVerdict,
  isNoChange,
  isOutcomeUnknown,
  isReviewExpired,
  isStepDone,
  isStepSkippable,
  lockIsOpen,
  nextStep,
  precheckUpload,
  resolveUncertain,
  runTag,
  saveBlockReasons,
  simulateBlockReason,
  simulateBody,
  sourceRows,
  stepTag,
  unmetPrerequisites,
  type SaveContext,
} from "./model";

const ctx = (over: Partial<SaveContext> = {}): SaveContext => ({ lockOpen: true, isOwner: true, busy: false, uncertain: false, now: NOW, spent: false, ...over });
const lockOpenState = { applyEnabled: true, openUntil: IN_ONE_HOUR, changedAt: null };

describe("format", () => {
  it("ukuran berkas dan lama run dibaca manusia", () => {
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(340 * 1024)).toBe("340 KB");
    expect(formatBytes(1.2 * 1024 * 1024)).toBe("1,2 MB");
    expect(formatDuration(400)).toBe("kurang dari 1 detik");
    expect(formatDuration(3_400)).toBe("3,4 detik");
    expect(formatDuration(-1)).toBe("-");
  });

  it("jam memakai WIB dan nilai kosong menjadi tanda hubung", () => {
    expect(formatClock("2026-12-27T07:30:00.000Z")).toMatch(/^14[.:]30$/);
    expect(formatClock(null)).toBe("-");
    expect(formatClock("bukan-tanggal")).toBe("-");
  });

  it("angka penting: uang dalam rupiah, hitungan berpemisah ribuan, teks apa adanya", () => {
    expect(formatFigureValue({ label: "x", kind: "money", value: 12_500_000 })).toMatch(/^Rp\s?12\.500\.000$/);
    expect(formatFigureValue({ label: "x", kind: "count", value: 1234 })).toBe("1.234");
    expect(formatFigureValue({ label: "x", kind: "text", value: "Aman" })).toBe("Aman");
  });
});

describe("kunci penyimpanan", () => {
  it("terbuka hanya bila server menyatakannya dan batas waktunya belum lewat", () => {
    expect(lockIsOpen({ applyEnabled: false, openUntil: null, changedAt: null }, NOW)).toBe(false);
    expect(lockIsOpen(lockOpenState, NOW)).toBe(true);
    expect(lockIsOpen({ applyEnabled: true, openUntil: new Date(NOW - 1).toISOString(), changedAt: null }, NOW)).toBe(false);
    expect(lockIsOpen({ applyEnabled: true, openUntil: null, changedAt: null }, NOW)).toBe(false);
  });
});

describe("langkah: selesai, dilewati, berikutnya", () => {
  it("selesai bila pernah diimpor, termasuk lewat CLI (hitungan audit server)", () => {
    expect(isStepDone(stepView("topology"))).toBe(false);
    expect(isStepDone(stepView("topology", { db: { present: [], importedCount: 3, lastApplyAt: null } }))).toBe(true);
    expect(isStepDone(stepView("compare"))).toBe(false);
  });

  it("langkah tidak wajib yang hasil simpannya tidak ada perubahan juga selesai (work order sah kosong)", () => {
    const lastRun = { ...runView({ step: "work-orders", mode: "simpan", committed: true, outcome: "tidak-ada-perubahan", writes: 0 }), at: "2026-12-27T00:00:00.000Z" };
    expect(isStepDone(stepView("work-orders", { lastRun }))).toBe(true);
    // langkah wajib tidak boleh dianggap selesai hanya karena tidak ada perubahan
    expect(isStepDone(stepView("topology", { lastRun: { ...lastRun, step: "topology" } }))).toBe(false);
  });

  it("langkah tidak wajib tanpa berkas boleh dilewati; wajib tidak", () => {
    const missing = { ok: false, missing: [{ kind: "DAS" as const, tab: "F. Pem Baru" }], ambiguous: null };
    expect(isStepSkippable(stepView("leads", { source: missing }))).toBe(true);
    expect(isStepSkippable(stepView("customers", { source: missing }))).toBe(false);
    expect(isStepSkippable(stepView("leads"))).toBe(false);
  });

  it("langkah berikutnya melompati yang selesai dan yang boleh dilewati", () => {
    const done = { present: [], importedCount: 5, lastApplyAt: null };
    const missing = { ok: false, missing: [{ kind: "DAS" as const, tab: "F. Pem Baru" }], ambiguous: null };
    const state = importState({ steps: { topology: { db: done }, customers: { db: done }, leads: { source: missing }, "work-orders": { source: missing } } });
    expect(nextStep(state.steps)?.step).toBe("payments");
    // anggap pembayaran baru tersimpan
    expect(nextStep(state.steps, "payments")?.step).toBe("cash");
  });

  it("semua langkah wajib selesai memakai daftar yang sama dengan Kesiapan Go-Live", () => {
    const done = { present: [], importedCount: 1, lastApplyAt: null };
    const all = importState({ steps: { topology: { db: done }, customers: { db: done }, payments: { db: done }, cash: { db: done }, stock: { db: done } } });
    expect(allRequiredDone(all.steps)).toBe(true);
    const partial = importState({ steps: { topology: { db: done }, customers: { db: done } } });
    expect(allRequiredDone(partial.steps)).toBe(false);
    expect(allRequiredDone(partial.steps, "payments")).toBe(false);
  });
});

describe("sumber, berkas ganda, prasyarat", () => {
  it("daftar tab langkah dari katalog, dengan ada atau belumnya", () => {
    const view = stepView("customers", { source: { ok: false, missing: [{ kind: "DAS", tab: "WO.Pasng Baru" }], ambiguous: null } });
    const rows = sourceRows(view, [fileView({ tabs: ["DB Pelanggan Active", "DB ODP"], kinds: ["DATABASE_ALL"] })]);
    expect(rows.map((r) => [r.tab, r.present, r.optional])).toEqual([
      ["DB Pelanggan Active", true, false],
      ["DB ODP", true, false],
      ["WO.Pasng Baru", false, false],
      ["MASTER DB ONT", false, true],
    ]);
  });

  it("dua berkas yang memuat tab yang sama ditandai ganda", () => {
    const a = fileView({ id: "a", tabs: ["DAS AREA"] });
    const b = fileView({ id: "b", tabs: ["DAS AREA"] });
    expect(ambiguousFiles("topology", [a, b]).map((f) => f.id).sort()).toEqual(["a", "b"]);
    expect(ambiguousFiles("topology", [a])).toEqual([]);
  });

  it("prasyarat yang belum terpenuhi disebut, kecuali database sudah berisi", () => {
    const state = importState();
    expect(unmetPrerequisites("customers", state.steps)).toEqual(["Topologi"]);
    const filled = importState({ steps: { topology: { db: { present: [{ label: "Area", count: 4 }], importedCount: 0, lastApplyAt: null } } } });
    expect(unmetPrerequisites("customers", filled.steps)).toEqual([]);
    expect(unmetPrerequisites("topology", state.steps)).toEqual([]);
  });
});

describe("status tampilan", () => {
  it("tag run mengikuti hasil dan selalu punya teks", () => {
    expect(runTag(runView(), NOW).label).toBe("Simulasi bersih");
    expect(runTag(runView({ outcome: "ada-peringatan", issueCounts: { error: 0, warning: 2, info: 0 } }), NOW).label).toBe("Simulasi ada peringatan");
    expect(runTag(runView({ outcome: "ada-error", issueCounts: { error: 1, warning: 0, info: 0 } }), NOW)).toMatchObject({ label: "Simulasi ada error", family: "danger" });
    expect(runTag(runView({ outcome: "diblokir", failure: "x" }), NOW).label).toBe("Diblokir");
    expect(runTag(runView({ writes: 0 }), NOW).label).toBe("Tidak ada perubahan");
    expect(runTag(runView({ blockers: [{ code: "pppoe_password_required", message: "x" }] }), NOW).label).toBe("Belum bisa disimpan");
    expect(runTag(runView({ mode: "simpan", committed: true, outcome: "tersimpan" }), NOW).label).toBe("Tersimpan");
    expect(runTag(runView({ mode: "simpan", committed: false, outcome: "gagal", failure: "x" }), NOW).label).toBe("Gagal");
  });

  it("simulasi kedaluwarsa dan perbandingan punya tag sendiri", () => {
    const expired = runView({ reviewExpiresAt: new Date(NOW - 1).toISOString() });
    expect(isReviewExpired(expired, NOW)).toBe(true);
    expect(runTag(expired, NOW).label).toBe("Simulasi kedaluwarsa");
    const compare = (totalDiffs: number) =>
      runView({ step: "compare", reviewId: null, outcome: "dibandingkan", writes: 0, compare: { today: "2026-12-27", range: { from: "2026-12-21", to: "2026-12-27" }, sections: [], totalDiffs } });
    expect(runTag(compare(0), NOW).label).toBe("Tidak ada selisih");
    expect(runTag(compare(3), NOW)).toMatchObject({ label: "Ada selisih", family: "warning" });
  });

  it("tag baris langkah: berjalan, hasil, sudah tersimpan, ganda, belum lengkap, siap", () => {
    const view = stepView("topology");
    const base = { result: null, running: false, ambiguous: false, now: NOW };
    expect(stepTag(view, { ...base, running: true }).label).toBe("Sedang berjalan");
    expect(stepTag(view, { ...base, result: runView() }).label).toBe("Simulasi bersih");
    expect(stepTag(stepView("topology", { db: { present: [], importedCount: 2, lastApplyAt: null } }), base).label).toBe("Sudah tersimpan");
    expect(stepTag(view, { ...base, ambiguous: true }).label).toBe("Berkas ganda");
    expect(stepTag(stepView("topology", { source: { ok: false, missing: [], ambiguous: null } }), base).label).toBe("Berkas belum lengkap");
    expect(stepTag(view, base).label).toBe("Siap disimulasikan");
    expect(stepTag(stepView("compare"), base).label).toBe("Siap dibandingkan");
  });

  it("tidak ada perubahan dikenali dari simulasi tanpa tulisan dan tanpa error", () => {
    expect(isNoChange(runView({ writes: 0 }))).toBe(true);
    expect(isNoChange(runView({ writes: 0, outcome: "diblokir" }))).toBe(false);
    expect(isNoChange(runView())).toBe(false);
    expect(isNoChange(runView({ mode: "simpan", committed: true, writes: 0 }))).toBe(true);
  });
});

describe("vonis (satu kalimat di atas halaman)", () => {
  const verdict = (over: Parameters<typeof importVerdict>[0]) => importVerdict(over);
  const base = { now: NOW, isOwner: true, uncertain: false, latest: null };

  it("tanpa sesi: unggah berkas; setelah ada hasil lalu sesi hilang: sesi berakhir", () => {
    const empty = importState({ session: null });
    expect(verdict({ ...base, state: empty }).sentence).toBe("Langkah berikutnya: unggah berkas export.");
    expect(verdict({ ...base, state: empty, latest: runView() }).sentence).toBe("Sesi berkas berakhir. Unggah berkas lagi.");
  });

  it("sesi tanpa berkas: unggah berkas", () => {
    expect(verdict({ ...base, state: importState({ files: [] }) }).sentence).toBe("Langkah berikutnya: unggah berkas export.");
  });

  it("berkas ada: simulasikan langkah berikutnya, atau lengkapi tab yang belum ada", () => {
    expect(verdict({ ...base, state: importState() }).sentence).toBe("Langkah berikutnya: simulasikan Topologi.");
    const incomplete = importState({ steps: { topology: { source: { ok: false, missing: [{ kind: "DATABASE_ALL", tab: "DB RK" }, { kind: "DATABASE_ALL", tab: "DB ODP" }], ambiguous: null } } } });
    expect(verdict({ ...base, state: incomplete }).sentence).toBe("Langkah berikutnya: lengkapi berkas untuk Topologi. Tab yang belum ada: DB RK, DB ODP.");
  });

  it("semua langkah wajib selesai: jalankan Bandingkan", () => {
    const done = { present: [], importedCount: 1, lastApplyAt: null };
    const state = importState({ steps: { topology: { db: done }, customers: { db: done }, leads: { db: done }, "work-orders": { db: done }, payments: { db: done }, cash: { db: done }, stock: { db: done } } });
    expect(verdict({ ...base, state }).sentence).toBe("Semua langkah wajib sudah tersimpan. Jalankan Bandingkan sebelum cutover.");
  });

  it("sedang berjalan dan hasil belum diketahui tidak menawarkan apa pun", () => {
    const running = importState();
    running.session!.activeRun = { runId: "r", step: "customers", mode: "simpan", startedAt: IN_ONE_HOUR };
    expect(verdict({ ...base, state: running }).sentence).toBe("Menjalankan penyimpanan Pelanggan. Tunggu sampai selesai.");
    expect(verdict({ ...base, state: importState(), uncertain: true }).sentence).toBe("Hasil belum diketahui. Mengecek status impor di server.");
  });

  it("simulasi bersih: owner diminta membuka kunci, kunci terbuka berarti siap disimpan", () => {
    const locked = importState();
    expect(verdict({ ...base, state: locked, latest: runView() }).sentence).toBe("Simulasi Topologi tidak menemukan error dan tidak ada peringatan. Buka kunci penyimpanan untuk menyimpan.");
    const open = importState({ lock: lockOpenState });
    const v = verdict({ ...base, state: open, latest: runView() });
    expect(v.sentence).toBe("Simulasi Topologi tidak menemukan error dan tidak ada peringatan. Siap disimpan.");
    expect(v.meta.label).toBe("Siap disimpan");
  });

  it("super admin diminta meminta owner; langkah keuangan hanya owner", () => {
    const state = importState();
    expect(verdict({ ...base, state, isOwner: false, latest: runView() }).sentence).toContain("Minta owner membuka kunci penyimpanan.");
    const open = importState({ lock: lockOpenState });
    expect(verdict({ ...base, state: open, isOwner: false, latest: financeRun() }).sentence).toContain("Hanya owner yang bisa menyimpan langkah ini.");
  });

  it("peringatan perlu dibaca, error menghalangi, diblokir, kedaluwarsa, tanpa perubahan", () => {
    const open = importState({ lock: lockOpenState });
    expect(verdict({ ...base, state: open, latest: runView({ outcome: "ada-peringatan", issueCounts: { error: 0, warning: 4, info: 0 }, warningCount: 4 }) }).sentence).toBe(
      "Simulasi Topologi tidak menemukan error. 4 peringatan perlu dibaca sebelum disimpan.",
    );
    expect(verdict({ ...base, state: open, latest: runView({ outcome: "ada-error", issueCounts: { error: 2, warning: 0, info: 0 }, canApply: false, reviewId: null }) }).sentence).toBe(
      "Simulasi Topologi menemukan 2 error. Tidak ada yang disimpan.",
    );
    expect(verdict({ ...base, state: open, latest: runView({ outcome: "diblokir", failure: "x", canApply: false }) }).sentence).toContain("diblokir oleh isi database");
    expect(verdict({ ...base, state: open, latest: runView({ reviewExpiresAt: new Date(NOW - 1).toISOString() }) }).sentence).toBe("Simulasi Topologi sudah kedaluwarsa. Simulasikan lagi sebelum menyimpan.");
    expect(verdict({ ...base, state: open, latest: runView({ writes: 0, counts: [] }) }).sentence).toBe("Simulasi Topologi tidak menemukan perubahan. Tidak ada yang perlu disimpan.");
  });

  it("penghalang dari database (password PPPoE) disebut di kalimat", () => {
    const open = importState({ lock: lockOpenState });
    const run = runView({ step: "customers", blockers: [{ code: "pppoe_password_required", message: "Password PPPoE bersama belum diisi.", link: "/settings" }], canApply: false });
    expect(verdict({ ...base, state: open, latest: run }).sentence).toBe("Simulasi Pelanggan tidak menemukan error, tetapi belum bisa disimpan. Password PPPoE bersama belum diisi.");
  });

  it("setelah simpan: jumlah baris dan langkah berikutnya, atau Bandingkan bila semua wajib selesai", () => {
    const state = importState({ lock: lockOpenState });
    const saved = runView({ mode: "simpan", committed: true, outcome: "tersimpan", writes: 3, reviewId: null });
    expect(verdict({ ...base, state, latest: saved }).sentence).toBe("Topologi tersimpan, 3 baris ditulis. Berikutnya: Pelanggan.");
    const done = { present: [], importedCount: 1, lastApplyAt: null };
    const almost = importState({ steps: { customers: { db: done }, payments: { db: done }, cash: { db: done }, stock: { db: done } } });
    expect(verdict({ ...base, state: almost, latest: saved }).sentence).toContain("Semua langkah wajib sudah tersimpan. Jalankan Bandingkan sebelum cutover.");
    expect(verdict({ ...base, state, latest: { ...saved, writes: 0 } }).sentence).toBe("Topologi: tidak ada perubahan yang perlu disimpan.");
  });

  it("penyimpanan yang dibatalkan atau diblokir tidak pernah terdengar seperti berhasil", () => {
    const state = importState({ lock: lockOpenState });
    const failed = runView({ mode: "simpan", committed: false, outcome: "gagal", failure: "Total kas tidak cocok. Tidak ada yang disimpan.", reviewId: null });
    expect(verdict({ ...base, state, latest: failed }).sentence).toBe("Total kas tidak cocok. Tidak ada yang disimpan.");
    const blocked = runView({ mode: "simpan", committed: false, outcome: "diblokir", failure: null, reviewId: null });
    expect(verdict({ ...base, state, latest: blocked }).sentence).toBe("Penyimpanan Topologi diblokir oleh isi database. Tidak ada yang disimpan.");
  });

  it("perbandingan: tidak ada selisih, ada selisih, bagian dilewati", () => {
    const state = importState();
    const compare = (totalDiffs: number, skipped = false) =>
      runView({
        step: "compare",
        reviewId: null,
        outcome: "dibandingkan",
        writes: 0,
        compare: {
          today: "2026-12-27",
          range: { from: "2026-12-21", to: "2026-12-27" },
          sections: [
            { key: "customers", label: "Pelanggan", status: "dibandingkan", skippedReason: null, diffs: totalDiffs },
            ...(skipped ? [{ key: "payments" as const, label: "Pembayaran", status: "dilewati" as const, skippedReason: "Export tidak ada", diffs: 0 }] : []),
          ],
          totalDiffs,
        },
      });
    expect(verdict({ ...base, state, latest: compare(0) }).sentence).toBe("Bandingkan: tidak ada selisih pada 1 bagian.");
    expect(verdict({ ...base, state, latest: compare(5) }).sentence).toBe("Bandingkan: ada 5 selisih. Jangan lanjut cutover sebelum dijelaskan.");
    expect(verdict({ ...base, state, latest: compare(0, true) }).sentence).toContain("Bagian yang dilewati: Pembayaran.");
  });
});

describe("tombol simulasi", () => {
  const files = [fileView()];
  const idle = { files, busy: false, uncertain: false };

  it("alasan nonaktif, urut dari yang paling mendasar", () => {
    expect(simulateBlockReason(stepView("topology"), { ...idle, files: [] })).toBe("Belum ada berkas. Unggah berkas export dulu.");
    expect(simulateBlockReason(stepView("topology"), { ...idle, uncertain: true })).toBe("Menunggu status dari server.");
    expect(simulateBlockReason(stepView("topology"), { ...idle, busy: true })).toBe("Impor lain sedang berjalan. Tunggu sampai selesai.");
    expect(simulateBlockReason(stepView("topology", { source: { ok: false, missing: [], ambiguous: "x" } }), idle)).toBe("Ada dua berkas untuk satu jenis export. Hapus salah satunya.");
    expect(simulateBlockReason(stepView("topology", { source: { ok: false, missing: [{ kind: "DATABASE_ALL", tab: "DB RK" }], ambiguous: null } }), idle)).toBe("Berkas belum lengkap. Tab yang belum ada: DB RK.");
    expect(simulateBlockReason(stepView("topology"), idle)).toBeNull();
  });

  it("bandingkan: butuh satu export dan rentang tanggal yang masuk akal", () => {
    expect(simulateBlockReason(stepView("compare", { source: { ok: false, missing: [], ambiguous: null } }), idle)).toContain("Belum ada export yang bisa dibandingkan");
    const compare = { ...DEFAULT_COMPARE_OPTIONS, from: "2026-12-20", to: "2026-12-10" };
    expect(simulateBlockReason(stepView("compare"), { ...idle, compare })).toBe("Tanggal Dari harus sebelum atau sama dengan Sampai.");
    expect(simulateBlockReason(stepView("compare"), { ...idle, compare: { ...compare, to: "2026-12-20" } })).toBeNull();
  });

  it("badan permintaan hanya berisi pilihan yang diizinkan langkah itu", () => {
    expect(simulateBody("topology", DEFAULT_STEP_OPTIONS, DEFAULT_COMPARE_OPTIONS)).toEqual({ step: "topology" });
    expect(simulateBody("topology", { oltName: "  OLT Uji  ", overwrite: true }, DEFAULT_COMPARE_OPTIONS)).toEqual({ step: "topology", oltName: "OLT Uji", update: true });
    // nama OLT hanya untuk topologi, timpa hanya untuk langkah yang mengizinkannya
    expect(simulateBody("leads", { oltName: "OLT Uji", overwrite: true }, DEFAULT_COMPARE_OPTIONS)).toEqual({ step: "leads", update: true });
    expect(simulateBody("customers", { oltName: "OLT Uji", overwrite: true }, DEFAULT_COMPARE_OPTIONS)).toEqual({ step: "customers" });
    expect(simulateBody("compare", { oltName: "x", overwrite: true }, { from: "2026-12-01", to: "", today: "2026-12-27" })).toEqual({ step: "compare", from: "2026-12-01", today: "2026-12-27" });
  });
});

describe("tombol simpan", () => {
  it("simulasi bersih dengan kunci terbuka tidak punya alasan nonaktif", () => {
    expect(saveBlockReasons(runView(), ctx())).toEqual([]);
  });

  it("kunci tertutup, bukan owner, kedaluwarsa, terpakai, sibuk, status tidak pasti: semuanya tertulis", () => {
    expect(saveBlockReasons(runView(), ctx({ lockOpen: false }))).toEqual(["Penyimpanan dikunci."]);
    expect(saveBlockReasons(financeRun(), ctx({ isOwner: false }))).toEqual(["Hanya owner yang bisa menyimpan langkah ini."]);
    expect(saveBlockReasons(runView({ reviewExpiresAt: new Date(NOW - 1).toISOString() }), ctx())).toEqual(["Simulasi sudah kedaluwarsa. Simulasikan lagi."]);
    expect(saveBlockReasons(runView(), ctx({ spent: true }))).toEqual(["Simulasi ini sudah tidak berlaku. Simulasikan lagi."]);
    expect(saveBlockReasons(runView(), ctx({ busy: true }))).toEqual(["Impor lain sedang berjalan."]);
    expect(saveBlockReasons(runView(), ctx({ uncertain: true }))).toEqual(["Menunggu status dari server."]);
  });

  it("error, diblokir, penghalang database, dan nol perubahan menghalangi simpan", () => {
    expect(saveBlockReasons(runView({ issueCounts: { error: 2, warning: 0, info: 0 }, canApply: false, reviewId: null }), ctx())).toContain("Ada 2 error.");
    expect(saveBlockReasons(runView({ outcome: "diblokir", canApply: false }), ctx())).toContain("Simulasi diblokir oleh isi database.");
    expect(saveBlockReasons(runView({ blockers: [{ code: "pppoe_password_required", message: "Password PPPoE bersama belum diisi." }], canApply: false }), ctx())).toContain("Password PPPoE bersama belum diisi.");
    expect(saveBlockReasons(runView({ writes: 0 }), ctx())).toEqual(["Tidak ada perubahan untuk disimpan."]);
  });

  it("hasil simpan dan perbandingan tidak punya tombol simpan", () => {
    expect(saveBlockReasons(runView({ mode: "simpan" }), ctx({ lockOpen: false }))).toEqual([]);
    expect(saveBlockReasons(runView({ step: "compare" }), ctx({ lockOpen: false }))).toEqual([]);
  });
});

describe("galat", () => {
  const api = (status: number, code?: string, message = "x") => new ApiError(message, status, [], code);

  it("galat yang membiarkan simulasi tetap berlaku boleh dicoba lagi, sisanya menghabiskannya", () => {
    for (const code of ["busy", "lock_closed", "pppoe_password_required", "phrase_mismatch", "backup_required", "warnings_not_acknowledged", "owner_only", "reauth_required", "rate_limited"]) {
      expect(errorSpendsReview(api(409, code)), code).toBe(false);
    }
    for (const code of ["plan_changed", "digest_changed", "review_missing", "review_mismatch", "internal"]) {
      expect(errorSpendsReview(api(409, code)), code).toBe(true);
    }
    expect(errorSpendsReview(api(500))).toBe(true);
    expect(errorSpendsReview(new Error("x"))).toBe(false);
  });

  it("jawaban hilang (jaringan, proxy 502/503/504 tanpa kode) berarti hasil belum diketahui", () => {
    expect(isOutcomeUnknown(new TypeError("Failed to fetch"))).toBe(true);
    for (const status of [502, 503, 504]) expect(isOutcomeUnknown(api(status)), String(status)).toBe(true);
    // galat aplikasi dengan kode adalah jawaban yang pasti, bukan ketidakpastian
    expect(isOutcomeUnknown(api(503, "internal"))).toBe(false);
    expect(isOutcomeUnknown(api(409, "busy"))).toBe(false);
    expect(isOutcomeUnknown(api(400))).toBe(false);
  });

  it("pesan galat: kode aplikasi memakai pesan server, jawaban proxy diterjemahkan, jaringan berbahasa Indonesia", () => {
    expect(importErrorMessage(api(423, "lock_closed", "Penyimpanan impor sedang dikunci. Minta owner membuka kunci."))).toBe("Penyimpanan impor sedang dikunci. Minta owner membuka kunci.");
    expect(importErrorMessage(api(413, undefined, "Gagal (HTTP 413)"))).toContain("terlalu besar");
    expect(importErrorMessage(api(504, undefined, "Gagal (HTTP 504)"))).toBe("Server tidak menjawab tepat waktu. Hasilnya belum diketahui.");
    expect(importErrorMessage(new TypeError("Failed to fetch"))).toMatch(/Tidak dapat menghubungi server/);
    expect(importErrorMessage(new ApiError("Data tidak valid", 400, [{ path: "oltName", message: "terlalu panjang" }]))).toBe("Data tidak valid: oltName – terlalu panjang");
  });
});

describe("jawaban hilang: status server menentukan", () => {
  const known = ["r-lama"];
  const summary = (runId: string, over: Record<string, unknown> = {}) => ({
    runId,
    step: "payments" as const,
    mode: "simpan" as const,
    update: false,
    outcome: "tersimpan" as const,
    committed: true,
    writes: 40,
    at: "2026-12-27T07:00:00.000Z",
    durationMs: 900,
    issueCounts: { error: 0, warning: 0, info: 0 },
    ...over,
  });

  /** Jawaban hilang pada jam 1000; status yang diambil pada 1500 sudah sesudahnya. */
  const lost = { step: "payments" as const, mode: "simpan" as const, knownRunIds: known, since: 1000 };
  const FRESH = 1500;

  it("masih ada run aktif: tunggu", () => {
    const state = importState();
    state.session!.activeRun = { runId: "r", step: "payments", mode: "simpan", startedAt: IN_ONE_HOUR };
    expect(resolveUncertain(state, lost, FRESH)).toEqual({ kind: "pending" });
  });

  it("run baru (id yang belum dikenal) pada langkah dan mode yang sama ditemukan", () => {
    const state = importState();
    state.session!.lastRuns = [summary("r-lama"), summary("r-baru")];
    expect(resolveUncertain(state, lost, FRESH)).toMatchObject({ kind: "found", run: { runId: "r-baru" } });
  });

  it("tanpa jejak, atau sesi hilang: tidak ada yang tercatat", () => {
    const state = importState();
    state.session!.lastRuns = [summary("r-lama"), summary("r-lain", { step: "cash" })];
    expect(resolveUncertain(state, lost, FRESH)).toEqual({ kind: "none" });
    expect(resolveUncertain(importState({ session: null }), lost, FRESH)).toEqual({ kind: "none" });
  });

  it("status yang diambil sebelum jawaban hilang belum boleh menentukan: tunggu status yang lebih baru", () => {
    // Status lama belum memuat run yang baru selesai; membacanya akan keliru menyatakan "tidak tersimpan"
    const stale = importState();
    stale.session!.lastRuns = [summary("r-lama")];
    expect(resolveUncertain(stale, lost, 999)).toEqual({ kind: "pending" });
    const fresh = importState();
    fresh.session!.lastRuns = [summary("r-lama"), summary("r-baru")];
    expect(resolveUncertain(fresh, lost, 1000)).toMatchObject({ kind: "found" });
  });
});

describe("unggah dan laporan", () => {
  it("berkas diperiksa sebelum dikirim: ekstensi, kosong, ukuran", () => {
    const max = 5 * 1024 * 1024;
    expect(precheckUpload({ name: "contoh.xlsx", size: 1000 }, max)).toBeNull();
    expect(precheckUpload({ name: "CONTOH.XLSX", size: 1000 }, max)).toBeNull();
    expect(precheckUpload({ name: "contoh.csv", size: 1000 }, max)).toContain(".xlsx");
    expect(precheckUpload({ name: "contoh.xlsx", size: 0 }, max)).toBe("Berkas kosong.");
    expect(precheckUpload({ name: "contoh.xlsx", size: max + 1 }, max)).toContain("terlalu besar");
  });

  it("laporan hanya ada untuk hasil yang punya isi; total kas tidak cocok dikenali", () => {
    expect(hasReport(runView())).toBe(true);
    expect(hasReport(runView({ counts: [], tables: [], figures: [], failure: "File ditolak" }))).toBe(false);
    expect(hasAccountMismatch(financeRun())).toBe(false);
    expect(hasAccountMismatch(financeRun({ tables: [{ title: "Total per akun", columns: ["Akun", "Status"], rows: [{ cells: ["Kas", "TIDAK COCOK"], tone: "danger" }] }] }))).toBe(true);
  });
});
