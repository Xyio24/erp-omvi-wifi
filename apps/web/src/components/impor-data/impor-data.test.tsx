import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { financeRun, fileView, importState, IN_ONE_HOUR, NOW, runView, stepView } from "../../routes/impor-data/fixtures";
import { ApplyDialog, applyButtonLabel } from "./apply-dialog";
import { FilesSection, type FilesSectionProps } from "./files-section";
import { LockPanel, type LockPanelProps } from "./lock-panel";
import { ResultPanel, type ResultPanelProps } from "./result-panel";
import { CompareSection, StepRow, type CompareSectionProps, type StepRowProps } from "./steps-section";

const noop = () => {};

/** Teks polos dari markup: karakter di antara "<" dan ">" dilewati (pemindaian satu per satu, bukan penyaring regex). */
function plainText(markup: string): string {
  let out = "";
  let inTag = false;
  for (const ch of markup) {
    if (ch === "<") inTag = true;
    else if (ch === ">") inTag = false;
    else if (!inTag) out += ch;
  }
  return out;
}

/** Tag pembuka tombol yang teksnya memuat `text` (kelas Tailwind "disabled:..." tidak boleh dikira atribut disabled). */
function buttonTag(html: string, text: string): string {
  for (const part of html.split("<button").slice(1)) {
    const seg = part.slice(0, part.indexOf("</button>"));
    if (plainText(seg).includes(text)) return `<button${seg.slice(0, seg.indexOf(">") + 1)}`;
  }
  throw new Error(`Tombol "${text}" tidak ada`);
}

/** Tag <input> pertama yang memuat `needle`. */
function inputTag(html: string, needle: string): string {
  const m = new RegExp(`<input[^>]*${needle}[^>]*>`).exec(html);
  if (!m) throw new Error(`Input "${needle}" tidak ada`);
  return m[0];
}

const DISABLED = /\sdisabled=""/;

describe("hasil run (ResultPanel)", () => {
  const props = (over: Partial<ResultPanelProps> = {}): ResultPanelProps => ({
    run: runView(),
    label: "Topologi",
    now: NOW,
    headingId: "h-topologi",
    reportHref: "/api/sheet-import/runs/r1/report",
    ...over,
  });
  const html = (over: Partial<ResultPanelProps> = {}) => renderToStaticMarkup(<ResultPanel {...props(over)} />);

  it("simulasi bersih: judul fokusable, tag, hitungan, tombol simpan aktif, laporan, tanpa peringatan", () => {
    const h = html({ save: { reasons: [], onOpen: noop, reasonsId: "alasan" } });
    expect(h).toContain('id="h-topologi"');
    expect(h).toContain('tabindex="-1"');
    expect(h).toContain("Hasil simulasi Topologi");
    expect(h).toContain("Simulasi bersih");
    expect(h).toContain("Simpan 3 perubahan ke database");
    expect(buttonTag(h, "Simpan 3 perubahan")).not.toMatch(DISABLED);
    expect(h).toContain("Unduh laporan (.md)");
    expect(h).toContain('href="/api/sheet-import/runs/r1/report"');
    expect(h).toContain("Laporan hilang saat sesi berakhir. Unduh sekarang.");
    expect(h).toContain("Ini baru simulasi: tidak ada data yang tersimpan");
    expect(h).toContain("0 error, 0 peringatan, 0 catatan");
  });

  it("tombol simpan nonaktif selalu disertai alasan yang terlihat dan dirujuk aria-describedby", () => {
    const h = html({ save: { reasons: ["Penyimpanan dikunci."], onOpen: noop, reasonsId: "alasan" } });
    const tag = buttonTag(h, "Simpan 3 perubahan");
    expect(tag).toMatch(DISABLED);
    expect(tag).toContain('aria-describedby="alasan"');
    expect(h).toContain('id="alasan"');
    expect(h).toContain("Penyimpanan dikunci.");
  });

  it("tanpa perubahan: tidak ada tombol simpan sama sekali", () => {
    const h = html({ run: runView({ writes: 0, counts: [] }), save: { reasons: ["Tidak ada perubahan untuk disimpan."], onOpen: noop, reasonsId: "alasan" } });
    expect(h).toContain("Tidak ada perubahan");
    expect(h).not.toContain("Simpan 0 perubahan");
  });

  it("error dan peringatan terbuka dengan hitungan total, catatan terlipat; daftar terpotong diberi tahu", () => {
    const run = runView({
      outcome: "ada-error",
      issueCounts: { error: 150, warning: 1, info: 2 },
      issues: [
        { severity: "error", where: "DB RK!B4", message: "Kode RK ganda" },
        { severity: "warning", where: "DB ODP!C9", message: "Koordinat kosong" },
        { severity: "info", where: "", message: "Baris judul dilewati" },
      ],
      issuesTruncated: true,
      canApply: false,
      reviewId: null,
      writes: 0,
    });
    const h = html({ run });
    expect(h).toContain("Error (150)");
    expect(h).toContain("Peringatan (1)");
    expect(h).toContain("Catatan (2)");
    expect(h).toContain("Kode RK ganda");
    expect(h).toContain("DB RK!B4");
    expect(h).toContain("Menampilkan 1 dari 150. Daftar lengkap ada di laporan.");
    expect(h).toMatch(/<details[^>]*>\s*<summary[^>]*>Catatan \(2\)/);
    expect(h).toContain("Simulasi ada error");
  });

  it("diblokir dan gagal menampilkan pesan, bukan hasil sukses", () => {
    const blocked = html({ run: runView({ outcome: "diblokir", failure: "Password PPPoE bersama belum diisi.", canApply: false, reviewId: null, writes: 0, blockers: [{ code: "pppoe_password_required", message: "Password PPPoE bersama belum diisi.", link: "/settings" }] }) });
    expect(blocked).toContain("Diblokir");
    expect(blocked).toContain("Password PPPoE bersama belum diisi.");
    expect(blocked).toContain('href="/settings"');
    expect(blocked).toContain("Buka Pengaturan");
    const failed = html({ run: runView({ outcome: "gagal", failure: "Berkas tidak cocok dengan langkah ini.", counts: [], writes: 0, canApply: false, reviewId: null }), reportHref: null });
    expect(failed).toContain("Gagal");
    expect(failed).toContain("Berkas tidak cocok dengan langkah ini.");
    expect(failed).not.toContain("Unduh laporan");
  });

  it("hasil simpan: tersimpan dengan jumlah baris; simpan yang dibatalkan tampil sebagai peringatan bahaya", () => {
    const saved = html({ run: runView({ mode: "simpan", committed: true, outcome: "tersimpan", writes: 3, reviewId: null }) });
    expect(saved).toContain("Hasil penyimpanan Topologi");
    expect(saved).toContain("Tersimpan. 3 baris ditulis.");
    const failed = html({ run: runView({ mode: "simpan", committed: false, outcome: "gagal", failure: "Total kas tidak cocok. Tidak ada yang disimpan.", reviewId: null }) });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Total kas tidak cocok. Tidak ada yang disimpan.");
    expect(failed).not.toContain("Tersimpan. ");
  });

  it("langkah keuangan: angka rupiah dan tabel total per akun dengan COCOK bertanda glyph dan teks", () => {
    const h = html({ run: financeRun(), label: "Pembayaran" });
    expect(h).toMatch(/Rp\s?12\.500\.000/);
    expect(h).toContain("Total per akun");
    expect(h).toContain("COCOK");
    expect(h).toMatch(/<svg[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>\s*COCOK/);
    const bad = html({
      run: financeRun({ tables: [{ title: "Total per akun", columns: ["Akun", "Status"], rows: [{ cells: ["Kas tunai", "TIDAK COCOK"], tone: "danger" }] }] }),
      label: "Pembayaran",
    });
    expect(bad).toContain("TIDAK COCOK");
  });

  it("perbandingan: tabel per bagian dengan selisih dan bagian yang dilewati beserta alasannya", () => {
    const run = runView({
      step: "compare",
      reviewId: null,
      outcome: "dibandingkan",
      writes: 0,
      counts: [],
      compare: {
        today: "2026-12-27",
        range: { from: "2026-12-21", to: "2026-12-27" },
        sections: [
          { key: "customers", label: "Pelanggan", status: "dibandingkan", skippedReason: null, diffs: 4 },
          { key: "payments", label: "Pembayaran", status: "dilewati", skippedReason: "Export tidak diunggah", diffs: 0 },
        ],
        totalDiffs: 4,
      },
    });
    const h = html({ run, label: "Bandingkan" });
    expect(h).toContain("Hasil perbandingan");
    expect(h).toContain("Ada selisih");
    expect(h).toContain("Dilewati");
    expect(h).toContain("Export tidak diunggah");
    expect(h).toContain("Rincian baris selisih ada di laporan");
  });
});

describe("kunci penyimpanan (LockPanel)", () => {
  const props = (over: Partial<LockPanelProps> = {}): LockPanelProps => ({
    lock: { applyEnabled: false, openUntil: null, changedAt: null },
    now: NOW,
    isOwner: true,
    pending: false,
    error: null,
    onToggle: noop,
    ...over,
  });
  const html = (over: Partial<LockPanelProps> = {}) => renderToStaticMarkup(<LockPanel {...props(over)} />);

  it("terkunci: owner melihat tombol buka kunci", () => {
    const h = html();
    expect(h).toContain("Penyimpanan dikunci");
    expect(h).toContain("Buka kunci penyimpanan");
    expect(h).toContain("kunci menutup sendiri setelah 4 jam");
  });

  it("terbuka: menyebut jam berakhir (WIB) dan menawarkan mengunci kembali", () => {
    const h = html({ lock: { applyEnabled: true, openUntil: IN_ONE_HOUR, changedAt: null } });
    expect(h).toMatch(/Penyimpanan terbuka sampai 15[.:]00/);
    expect(h).toContain("Kunci penyimpanan");
    expect(h).not.toContain("Buka kunci penyimpanan");
  });

  it("kunci yang sudah lewat batas dibaca terkunci walau server belum menyegarkan", () => {
    const h = html({ lock: { applyEnabled: true, openUntil: new Date(NOW - 1000).toISOString(), changedAt: null } });
    expect(h).toContain("Penyimpanan dikunci");
  });

  it("super admin hanya melihat status dan keterangan, tanpa tombol", () => {
    const h = html({ isOwner: false });
    expect(h).toContain("Hanya owner yang bisa mengubah kunci.");
    expect(h).not.toContain("<button");
  });

  it("galat tampil sebagai alert", () => {
    expect(html({ error: "Terlalu banyak percobaan." })).toMatch(/role="alert"[^>]*>[\s\S]*Terlalu banyak percobaan\./);
  });
});

describe("berkas (FilesSection)", () => {
  const props = (over: Partial<FilesSectionProps> = {}): FilesSectionProps => ({
    state: importState(),
    uploads: [],
    uploading: false,
    busy: false,
    ambiguousIds: new Set(),
    pending: { extend: false, deleteAll: false, deleteId: null },
    error: null,
    onPick: noop,
    onDismissUpload: noop,
    onDeleteFile: noop,
    onExtend: noop,
    onDeleteAll: noop,
    ...over,
  });
  const html = (over: Partial<FilesSectionProps> = {}) => renderToStaticMarkup(<FilesSection {...props(over)} />);

  it("tanpa berkas: keadaan kosong yang menjelaskan jenis export, tanpa tombol sesi", () => {
    const h = html({ state: importState({ files: [], session: null }) });
    expect(h).toContain("Belum ada berkas");
    expect(h).toContain("DAS INPUT PELANGGAN");
    expect(h).toContain("Pilih berkas .xlsx");
    expect(h).not.toContain("Perpanjang sesi");
    expect(h).toContain("maksimal 8 berkas, 5 MB per berkas");
  });

  it("input berkas tersembunyi, hanya .xlsx dan boleh banyak; dibuka lewat tombol asli", () => {
    const h = html();
    expect(h).toMatch(/<input[^>]*type="file"[^>]*hidden/);
    expect(h).toContain('accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"');
    expect(h).toMatch(/<input[^>]*multiple/);
  });

  it("berkas dikenali: jenis export, ukuran, daftar tab, tombol hapus bernama jelas", () => {
    const f = fileView({ name: "contoh-das.xlsx", tabs: ["DAS AREA", "F. Pem Baru"], kinds: ["DAS"] });
    const h = html({ state: importState({ files: [f] }) });
    expect(h).toContain("contoh-das.xlsx");
    expect(h).toContain("12 KB");
    expect(h).toContain("Dikenali sebagai DAS INPUT PELANGGAN.");
    expect(h).toContain("Tab di berkas ini (2)");
    expect(h).toContain("DAS AREA");
    expect(h).toContain('aria-label="Hapus contoh-das.xlsx"');
  });

  it("berkas tanpa tab yang dipakai impor dijelaskan, berkas ganda ditandai", () => {
    const stray = fileView({ id: "x", name: "catatan.xlsx", kinds: [], tabs: ["Sheet1"] });
    const dup = fileView({ id: "y", name: "salinan.xlsx" });
    const h = html({ state: importState({ files: [stray, dup] }), ambiguousIds: new Set(["y"]) });
    expect(h).toContain("Tidak ada tab yang dipakai impor.");
    expect(h.match(/Berkas ganda/g)).toHaveLength(1);
  });

  it("catatan sesi menyebut memori server, batas diam, dan jam berakhir; tombol perpanjang dan hapus semua", () => {
    const h = html();
    expect(h).toContain("Berkas hanya ada di memori server dan dibuang setelah 30 menit tanpa aktivitas.");
    expect(h).toMatch(/Sesi berakhir pukul 15[.:]00, paling lambat pukul 16[.:]00/);
    expect(h).toContain("Perpanjang sesi");
    expect(h).toContain("Hapus semua berkas");
  });

  it("batas jumlah berkas dan run yang berjalan menonaktifkan pemilihan dengan alasan tertulis", () => {
    const eight = Array.from({ length: 8 }, (_, i) => fileView({ id: `f${i}`, name: `b${i}.xlsx` }));
    expect(html({ state: importState({ files: eight }) })).toContain("Sudah 8 berkas, batas sesi. Hapus salah satu dulu.");
    expect(html({ busy: true })).toContain("Impor sedang berjalan. Tunggu sampai selesai.");
  });

  it("antrean unggah menampilkan status per berkas, penolakan beserta alasannya dan tombol tutup", () => {
    const h = html({
      uploads: [
        { id: 1, name: "a.xlsx", status: "mengunggah" },
        { id: 2, name: "b.csv", status: "ditolak", message: "Hanya berkas .xlsx yang diterima." },
      ],
    });
    expect(h).toContain("Mengunggah dan membaca");
    expect(h).toContain("Hanya berkas .xlsx yang diterima.");
    expect(h).toContain('aria-label="Tutup pesan untuk b.csv"');
  });
});

describe("langkah (StepRow)", () => {
  const props = (over: Partial<StepRowProps> = {}): StepRowProps => {
    const state = importState();
    return {
      index: 1,
      view: stepView("topology"),
      steps: state.steps,
      files: [fileView()],
      ambiguous: false,
      isOwner: true,
      now: NOW,
      options: { oltName: "", overwrite: false },
      onOptions: noop,
      running: false,
      busy: false,
      uncertain: false,
      result: null,
      error: null,
      open: true,
      onToggle: noop,
      onSimulate: noop,
      ...over,
    };
  };
  const html = (over: Partial<StepRowProps> = {}) => renderToStaticMarkup(<ol><StepRow {...props(over)} /></ol>);

  it("langkah siap: nomor, nama, tag, ringkasan database, daftar tab, tombol simulasi aktif dengan catatan tidak menulis", () => {
    const h = html({ view: stepView("topology", { db: { present: [{ label: "Area", count: 4 }, { label: "RK", count: 0 }], importedCount: 0, lastApplyAt: null } }) });
    expect(h).toContain("Topologi");
    expect(h).toContain("Siap disimulasikan");
    expect(h).toContain("Sudah di database: Area 4.");
    expect(h).toContain("DAS AREA: ada");
    expect(h).toContain("DB RK: ada");
    expect(h).toContain("Simulasikan Topologi");
    expect(h).toContain("Simulasi tidak menulis apa pun ke database.");
    expect(buttonTag(h, "Simulasikan Topologi")).not.toMatch(DISABLED);
  });

  it("database kosong disebut apa adanya", () => {
    expect(html()).toContain("Database belum berisi data langkah ini.");
  });

  it("tab yang belum ada ditandai dan tombol simulasi nonaktif dengan alasan yang dirujuk", () => {
    const view = stepView("topology", { source: { ok: false, missing: [{ kind: "DATABASE_ALL", tab: "DB RK" }], ambiguous: null } });
    const h = html({ view });
    expect(h).toContain("DB RK: belum ada");
    expect(h).toContain("Berkas belum lengkap");
    expect(h).toContain("Berkas belum lengkap. Tab yang belum ada: DB RK.");
    const tag = buttonTag(h, "Simulasikan Topologi");
    expect(tag).toMatch(DISABLED);
    expect(tag).toContain('aria-describedby="impor-alasan-topology"');
    expect(h).toContain('id="impor-alasan-topology"');
  });

  it("tanpa berkas: alasan pertama adalah mengunggah", () => {
    expect(html({ files: [] })).toContain("Belum ada berkas. Unggah berkas export dulu.");
  });

  it("topologi punya isian Nama OLT; timpa hanya aktif untuk owner dan disertai ringkasan bila dicentang", () => {
    const owner = html();
    expect(owner).toContain("Nama OLT");
    expect(owner).toContain("Timpa data yang sudah ada");
    expect(inputTag(owner, 'type="checkbox"')).not.toMatch(DISABLED);
    const checked = html({ options: { oltName: "", overwrite: true } });
    expect(checked).toContain("diganti dengan isi spreadsheet");
    const nonOwner = html({ isOwner: false });
    expect(inputTag(nonOwner, 'type="checkbox"')).toMatch(DISABLED);
    expect(nonOwner).toContain("Hanya owner yang bisa memakai mode timpa.");
  });

  it("pelanggan: tanpa timpa lewat web, dengan penjelasan CLI; pembayaran tanpa opsi apa pun", () => {
    const customers = html({ view: stepView("customers") });
    expect(customers).not.toContain("Timpa data yang sudah ada");
    expect(customers).toContain("hanya lewat CLI");
    expect(customers).not.toContain("Nama OLT");
    const payments = html({ view: stepView("payments") });
    expect(payments).not.toContain("Timpa data yang sudah ada");
  });

  it("prasyarat yang belum tersimpan memunculkan peringatan urutan", () => {
    expect(html({ view: stepView("customers") })).toContain("Topologi belum tersimpan. Urutan yang disarankan");
  });

  it("langkah tidak wajib menyebut boleh dilewati; galat langkah tampil sebagai alert", () => {
    const h = html({ view: stepView("leads"), error: "Impor lain sedang berjalan. Tunggu sampai selesai." });
    expect(h).toContain("Boleh dilewati bila berkasnya tidak ada");
    expect(h).toMatch(/role="alert"[^>]*>[\s\S]*Impor lain sedang berjalan/);
  });

  it("berjalan: tombol simulasi tampil sibuk dan isian terkunci", () => {
    const h = html({ running: true });
    expect(h).toContain('aria-busy="true"');
    expect(h).toContain("Sedang berjalan");
  });

  it("terlipat: elemen details tanpa atribut open", () => {
    expect(html({ open: false })).not.toMatch(/<details[^>]*\sopen/);
    expect(html({ open: true })).toMatch(/<details[^>]*\sopen/);
  });
});

describe("bandingkan (CompareSection)", () => {
  const props = (over: Partial<CompareSectionProps> = {}): CompareSectionProps => ({
    view: stepView("compare"),
    files: [fileView()],
    now: NOW,
    options: { from: "", to: "", today: "" },
    onOptions: noop,
    running: false,
    busy: false,
    uncertain: false,
    result: null,
    error: null,
    onRun: noop,
    ...over,
  });
  const html = (over: Partial<CompareSectionProps> = {}) => renderToStaticMarkup(<CompareSection {...props(over)} />);

  it("tiga isian tanggal berlabel, petunjuk rentang bawaan, dan tombol tanpa kunci atau cadangan", () => {
    const h = html();
    expect(h).toContain("Bandingkan dengan database");
    for (const label of ["Dari", "Sampai", "Tanggal acuan"]) expect(h).toMatch(new RegExp(`<label[^>]*>${label}</label>`));
    expect(h.match(/type="date"/g)).toHaveLength(3);
    expect(h).toContain("memakai 7 hari terakhir sampai tanggal acuan");
    expect(h).toContain("Tidak butuh kunci penyimpanan.");
    expect(h).not.toContain("cadangan");
  });

  it("rentang terbalik menonaktifkan tombol dengan alasan; tanpa export tidak bisa dibandingkan", () => {
    expect(html({ options: { from: "2026-12-20", to: "2026-12-10", today: "" } })).toContain("Tanggal Dari harus sebelum atau sama dengan Sampai.");
    expect(html({ view: stepView("compare", { source: { ok: false, missing: [], ambiguous: null } }) })).toContain("Belum ada export yang bisa dibandingkan");
  });
});

describe("dialog simpan (ApplyDialog)", () => {
  const html = (run = runView(), over: Partial<Parameters<typeof ApplyDialog>[0]> = {}) =>
    renderToStaticMarkup(<ApplyDialog run={run} rememberedBackup={false} pending={false} error={null} onSubmit={noop} onClose={noop} {...over} />);

  it("standar: ringkasan baris, pengakuan cadangan, tombol Simpan ke database nonaktif sampai dicentang, tanpa frasa", () => {
    const h = html();
    expect(h).toContain("Simpan Topologi");
    expect(h).toContain("3 baris akan ditulis ke Topologi. Dibuat: Area 3.");
    expect(h).not.toContain("Diperbarui:");
    expect(h).toContain("Cadangan database sudah dibuat");
    expect(h).toContain("Simpan ke database");
    expect(h).toContain("Yang masih kurang:");
    expect(h).toContain("Centang bahwa cadangan database sudah dibuat.");
    expect(buttonTag(h, "Simpan ke database")).toMatch(DISABLED);
    expect(h).not.toContain("untuk melanjutkan");
    expect(h).not.toContain("Catatan cadangan");
    expect(h).not.toContain("Langkah ini mengubah angka keuangan");
  });

  it("standar dengan pengakuan cadangan yang diingat di sesi: kotak sudah tercentang dan tombol aktif", () => {
    const h = html(runView(), { rememberedBackup: true });
    expect(h).toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
    expect(h).not.toContain("Yang masih kurang:");
  });

  it("peringatan: kotak pembaca peringatan dengan jumlahnya", () => {
    const h = html(runView({ warningCount: 12, outcome: "ada-peringatan", issueCounts: { error: 0, warning: 12, info: 0 } }));
    expect(h).toContain("Saya sudah membaca 12 peringatan");
    expect(h).toContain("Centang bahwa semua peringatan sudah dibaca.");
  });

  it("keuangan: peringatan bahaya, angka rupiah, tabel total, catatan cadangan, frasa ketik, tombol bahaya", () => {
    const h = html(financeRun());
    expect(h).toContain("Langkah ini mengubah angka keuangan atau stok.");
    expect(h).toMatch(/Rp\s?12\.500\.000/);
    expect(h).toContain("Total per akun");
    expect(h).toContain("COCOK");
    expect(h).toContain("Catatan cadangan");
    expect(h).toContain("SIMPAN 40 PEMBAYARAN");
    expect(h).toContain("untuk melanjutkan");
    expect(h).toContain("Simpan Pembayaran ke database");
    expect(h).toContain("Isi catatan cadangan (3 sampai 80 karakter).");
    expect(h).toContain("Ketik frasa konfirmasi persis seperti yang tertulis.");
    expect(h).toContain("login yang masih baru");
    // Masuk ulang membuang sesi impor: pesan harus menyebut berkas perlu diunggah lagi
    expect(h).toContain("berkas yang sudah diunggah dibuang saat Anda masuk lagi");
    expect(h).toContain("bg-danger");
  });

  it("timpa: pemberitahuan dengan jumlah data yang berubah dan ringkasan kolom, tombol Timpa n data", () => {
    const run = runView({ update: true, counts: [{ label: "Area", created: 0, updated: 3, skipped: 0 }], writes: 3, confirmPhrase: "TIMPA 3 DATA TOPOLOGI", requiresBackupNote: true, requiresOwner: true, requiresFreshSession: true });
    const h = html(run);
    expect(h).toContain("Mode timpa aktif: nilai dari spreadsheet menimpa data yang sudah ada (3 data akan berubah).");
    expect(h).toContain("Isi area, RK, dan ODP yang sudah ada");
    expect(h).toContain("Timpa 3 data");
    expect(h).toContain("TIMPA 3 DATA TOPOLOGI");
    expect(applyButtonLabel(run)).toBe("Timpa 3 data");
  });

  it("galat dari server tampil di dalam dialog sebagai alert", () => {
    expect(html(runView(), { error: "Frasa konfirmasi tidak cocok." })).toMatch(/role="alert"[^>]*>[\s\S]*Frasa konfirmasi tidak cocok\./);
  });

  it("tombol dialog: Batal dan simpan terhubung ke form lewat atribut form, isian pertama ditandai autofocus", () => {
    const h = html();
    expect(h).toContain("Batal");
    expect(h).toMatch(/<button[^>]*type="submit"[^>]*form="/);
    expect(h).toContain("data-autofocus");
  });
});
