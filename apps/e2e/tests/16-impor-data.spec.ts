/**
 * Alur 16: menu Impor Data (impor spreadsheet lewat web, owner dan super admin).
 *
 * Alur utama owner: unggah dua export sintetis -> dikenali -> simulasi Topologi (tidak menulis apa pun) -> penyimpanan
 * terkunci -> buka kunci -> dialog konfirmasi -> simpan -> area ada di database -> simulasi ulang "tidak ada perubahan"
 * -> unduh laporan -> Bandingkan. Lalu keadaan galat (berkas salah, tab kurang, urutan salah) dan pembatasan peran.
 *
 * Semua berkas dibuat di tes (apps/e2e/src/import-fixtures.ts, fiktif); singkatan area, nama area dan kode PON dibuat
 * acak tiap putaran sehingga spec bisa diulang di database yang sama. Tiap tes menghapus sesi impornya (server hanya
 * mengizinkan dua sesi impor sekaligus) dan mengunci kembali penyimpanan.
 */
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { PPPOE_SHARED_KEY } from "@omvi/core";
import { attach, judge, scan } from "../a11y/axe";
import { apiAs, clearRateLimits, loginUI, query } from "../src/support";
import { fakeXlsx, IMPORT_FIXTURE_TODAY, newImportTag, notSpreadsheet, topologyFiles, unrecognizedFile, type FixtureXlsx } from "../src/import-fixtures";

const verdict = (page: Page) => page.getByTestId("vonis-impor");
const step = (page: Page, id: string) => page.getByTestId(`langkah-${id}`);

/** Buka baris langkah bila terlipat (langkah yang sudah tersimpan terlipat sendiri). */
async function openStep(page: Page, id: string): Promise<Locator> {
  const row = step(page, id);
  const details = row.locator("details").first();
  if ((await details.getAttribute("open")) === null) await details.locator("summary").first().click();
  await expect(details).toHaveAttribute("open", "");
  return row;
}

const upload = (page: Page, files: FixtureXlsx[]) => page.getByTestId("input-berkas").setInputFiles(files);

/** Catat galat skrip halaman (pageerror) dan respons 5xx dari /api/sheet-import selama tes. */
function watchPage(page: Page): () => string[] {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", (r) => {
    if (r.url().includes("/api/sheet-import") && r.status() >= 500) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return () => problems;
}

/** Hapus sesi impor milik login ini (tidak apa-apa bila tidak ada atau tidak berhak). */
async function dropSession(page: Page): Promise<void> {
  try {
    await page.request.delete("/api/sheet-import/session");
  } catch {
    /* sesi sudah hilang */
  }
}

async function lockStorage(closed: boolean): Promise<void> {
  const owner = await apiAs("owner");
  try {
    await owner.put("/api/sheet-import/lock", { applyEnabled: !closed });
  } finally {
    await owner.dispose();
  }
}

/** Dokumen dan <main> tidak boleh meluap ke samping (R-03). */
async function expectNoHorizontalOverflow(page: Page, where: string): Promise<void> {
  const o = await page.evaluate(() => {
    const main = document.querySelector("main");
    return { doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, main: main ? main.scrollWidth - main.clientWidth : 0 };
  });
  expect(o.doc, `dokumen meluap ke samping di ${where}`).toBeLessThanOrEqual(0);
  expect(o.main, `<main> meluap ke samping di ${where}`).toBeLessThanOrEqual(0);
}

/** Pindai axe (WCAG 2.2 AA) pada keadaan yang sedang tampil; hanya pelanggaran serius atau kritis yang menggagalkan. */
async function expectAxeClean(page: Page, info: TestInfo, label: string): Promise<void> {
  await page.waitForTimeout(400);
  const res = await scan(page);
  await attach(info, label, res);
  const { failures } = judge(label, res.blocking);
  expect(failures, `pelanggaran axe di ${label}`).toEqual([]);
}

// Kunci penyimpanan berlaku untuk seluruh server, jadi tiap tes mulai dari keadaan terkunci. Server juga membatasi
// unggahan per owner (10 per 10 menit); spec ini sendiri mengunggah lebih banyak dari itu.
test.beforeEach(async () => {
  await clearRateLimits();
  await lockStorage(true);
});

test.afterAll(async () => {
  await lockStorage(true);
});

test.afterEach(async ({ page }) => {
  await dropSession(page);
});

test("owner: unggah, simulasi tidak menulis, simpan lewat dialog, simulasi ulang, laporan, bandingkan", async ({ page }, info) => {
  const problems = watchPage(page);
  const tag = newImportTag();
  await loginUI(page, "owner", { path: "/impor-data" });
  await expect(page.getByRole("heading", { level: 1, name: "Impor Data" })).toBeVisible();

  // Keadaan kosong: belum ada berkas, simulasi nonaktif beserta alasannya
  await expect(verdict(page)).toHaveText("Langkah berikutnya: unggah berkas export.");
  await expect(page.getByText("Belum ada berkas", { exact: true })).toBeVisible();
  await expect(page.getByTestId("kunci-impor")).toContainText("Penyimpanan dikunci");
  await openStep(page, "topology");
  const simulate = page.getByRole("button", { name: "Simulasikan Topologi" });
  await expect(simulate).toBeDisabled();
  await expect(step(page, "topology").getByText("Belum ada berkas. Unggah berkas export dulu.")).toBeVisible();
  await expect(simulate).toHaveAccessibleDescription(/Belum ada berkas/);

  // Unggah dua export lewat tombol (pemilih berkas asli): dikenali dari nama tab, bukan nama berkas
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Pilih berkas .xlsx" }).click();
  await (await chooser).setFiles(topologyFiles(tag));
  await expect(page.getByTestId("berkas")).toHaveCount(2);
  await expect(page.getByTestId("berkas").filter({ hasText: "contoh-das.xlsx" })).toContainText("Dikenali sebagai DAS INPUT PELANGGAN");
  await expect(page.getByTestId("berkas").filter({ hasText: "contoh-database-all.xlsx" })).toContainText("Dikenali sebagai DATABASE ALL");
  await expect(page.getByTestId("catatan-sesi")).toContainText("Berkas hanya ada di memori server");
  // Langkah berikutnya bergantung pada isi database (database E2E bisa sudah berisi topologi dari putaran lain)
  await expect(verdict(page)).toHaveText(/^Langkah berikutnya: (simulasikan|lengkapi berkas untuk) /);
  await expect(page.getByText(/Sebelum menyimpan, buat cadangan database dengan pg_dump/)).toBeVisible();

  // Perpanjang sesi: permintaan benar-benar dikirim dan dijawab server
  const extended = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/sheet-import/session/extend"));
  await page.getByRole("button", { name: "Perpanjang sesi" }).click();
  expect((await extended).status()).toBe(200);

  // Simulasi: hasil tampil, fokus pindah ke judul hasil, database tidak berubah
  await openStep(page, "topology");
  await page.getByLabel("Nama OLT").fill("OLT Contoh E2E");
  await expect(simulate).toBeEnabled();
  await simulate.click();
  const resultHeading = page.getByRole("heading", { name: "Hasil simulasi Topologi" });
  await expect(resultHeading).toBeVisible();
  await expect(resultHeading).toBeFocused();
  await expect(verdict(page)).toContainText("Simulasi Topologi tidak menemukan error");
  await expect(page.getByTestId("hasil-topology")).toContainText("Ini baru simulasi: tidak ada data yang tersimpan sampai Anda menyimpannya.");
  expect(await query("select 1 from areas where short_code = $1", [tag.short]), "simulasi tidak boleh menulis area").toHaveLength(0);

  // Penyimpanan terkunci: tombol simpan nonaktif dengan alasan tertulis yang dirujuk aria-describedby
  const save = page.getByRole("button", { name: /^Simpan \d+ perubahan ke database$/ });
  await expect(save).toBeDisabled();
  await expect(save).toHaveAccessibleDescription(/Penyimpanan dikunci\./);
  await expectAxeClean(page, info, "impor-data-hasil-simulasi");

  // Buka kunci: vonis dan tombol ikut berubah
  await page.getByRole("button", { name: "Buka kunci penyimpanan" }).click();
  await expect(page.getByTestId("kunci-impor")).toContainText("Penyimpanan terbuka sampai");
  await expect(save).toBeEnabled();

  // Dialog konfirmasi tingkat standar: batal menutup tanpa menulis, simpan butuh pengakuan cadangan
  await save.click();
  const dialog = page.getByRole("dialog", { name: "Simpan Topologi" });
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("ringkasan-simpan")).toContainText("baris akan ditulis ke Topologi.");
  const confirm = dialog.getByRole("button", { name: "Simpan ke database" });
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByText("Yang masih kurang:")).toBeVisible();
  await expectAxeClean(page, info, "impor-data-dialog-simpan");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await query("select 1 from areas where short_code = $1", [tag.short])).toHaveLength(0);

  await save.click();
  await dialog.getByRole("checkbox", { name: "Cadangan database sudah dibuat" }).check();
  const warnings = dialog.getByRole("checkbox", { name: /^Saya sudah membaca \d+ peringatan$/ });
  if (await warnings.count()) await warnings.check();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(verdict(page)).toContainText("Topologi tersimpan,");
  await expect(verdict(page)).toContainText("Berikutnya: Pelanggan.");
  await expect(page.getByRole("heading", { name: "Hasil penyimpanan Topologi" })).toBeFocused();
  await expect(page.getByText(/^Tersimpan\. \d+ baris ditulis\.$/)).toBeVisible();
  const [area] = await query<{ name: string }>("select name from areas where short_code = $1", [tag.short]);
  expect(area?.name, "area dari impor harus ada di database").toBe(tag.areaName);

  // Laporan markdown diunduh (isi tidak dibaca di sini; hanya nama dan ukuran)
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Unduh laporan (.md)" }).first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^migrasi-topologi-.+\.md$/);

  // Simulasi ulang setelah tersimpan: tidak ada perubahan lagi
  await openStep(page, "topology");
  await page.getByRole("button", { name: "Simulasikan Topologi" }).click();
  await expect(verdict(page)).toContainText("Simulasi Topologi tidak menemukan perubahan");

  // Bandingkan: hanya membaca, tidak butuh kunci
  await page.getByRole("button", { name: "Kunci penyimpanan" }).click();
  await expect(page.getByTestId("kunci-impor")).toContainText("Penyimpanan dikunci");
  const compare = page.getByTestId("bagian-bandingkan");
  await compare.getByLabel("Tanggal acuan").fill(IMPORT_FIXTURE_TODAY);
  await compare.getByRole("button", { name: "Bandingkan dengan database" }).click();
  await expect(page.getByRole("heading", { name: "Hasil perbandingan" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Hasil perbandingan" })).toBeFocused();

  // Tata letak: tanpa luapan ke samping di HP, laptop dan layar sangat lebar
  for (const size of [
    { width: 390, height: 844 },
    { width: 1366, height: 768 },
    { width: 3439, height: 1440 },
  ]) {
    await page.setViewportSize(size);
    await expectNoHorizontalOverflow(page, `${size.width}px`);
  }

  // Hapus berkas: kembali ke keadaan kosong
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole("button", { name: "Hapus semua berkas" }).click();
  const confirmDelete = page.getByRole("dialog", { name: "Hapus semua berkas?" });
  await expect(confirmDelete).toBeVisible();
  // Batal menutup tanpa menghapus
  await confirmDelete.getByRole("button", { name: "Batal" }).click();
  await expect(confirmDelete).toBeHidden();
  await expect(page.getByTestId("berkas")).toHaveCount(2);
  await page.getByRole("button", { name: "Hapus semua berkas" }).click();
  await confirmDelete.getByRole("button", { name: "Hapus semua berkas" }).click();
  await expect(page.getByText("Belum ada berkas", { exact: true })).toBeVisible();
  await expect(verdict(page)).toHaveText("Langkah berikutnya: unggah berkas export.");
  expect(problems()).toEqual([]);
});

test("berkas salah: bukan .xlsx ditolak di browser, bukan zip ditolak server, tanpa tab dipakai tetap tercatat", async ({ page }) => {
  const problems = watchPage(page);
  await loginUI(page, "owner", { path: "/impor-data" });
  await expect(page.getByRole("heading", { level: 1, name: "Impor Data" })).toBeVisible();

  // Bukan spreadsheet: ditolak sebelum dikirim ke server
  const apiCalls: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/sheet-import/files")) apiCalls.push(r.url());
  });
  await upload(page, [notSpreadsheet()]);
  const rejected = page.getByRole("list", { name: "Antrean unggah" }).getByRole("listitem").filter({ hasText: "catatan.txt" });
  await expect(rejected).toContainText("Ditolak");
  await expect(rejected).toContainText(".xlsx");
  expect(apiCalls, "berkas .txt tidak boleh sampai ke server").toHaveLength(0);

  // Berekstensi .xlsx tetapi rusak: server menolak dan pesannya tampil di baris yang sama. Dua berkas sekaligus
  // mengganti antrean sebelumnya dan diproses satu per satu.
  await upload(page, [notSpreadsheet(), fakeXlsx()]);
  const broken = page.getByRole("list", { name: "Antrean unggah" }).getByRole("listitem").filter({ hasText: "rusak.xlsx" });
  await expect(broken).toContainText("Ditolak");
  await expect(rejected).toContainText("Ditolak");
  await expect(page.getByTestId("berkas")).toHaveCount(0);
  expect(apiCalls, "hanya berkas .xlsx yang dikirim ke server").toHaveLength(1);

  // Pesan bisa ditutup satu per satu
  await page.getByRole("button", { name: "Tutup pesan untuk catatan.txt" }).click();
  await expect(rejected).toHaveCount(0);
  await expect(broken).toBeVisible();
  await page.getByRole("button", { name: "Tutup pesan untuk rusak.xlsx" }).click();
  await expect(page.getByRole("list", { name: "Antrean unggah" })).toHaveCount(0);

  // .xlsx sah tanpa tab yang dikenali: diterima tetapi dinyatakan tidak dipakai, dan tidak membuka langkah mana pun
  await upload(page, [unrecognizedFile()]);
  await expect(page.getByTestId("berkas").filter({ hasText: "catatan-bebas.xlsx" })).toContainText("Tidak ada tab yang dipakai impor.");
  await openStep(page, "topology");
  await expect(page.getByRole("button", { name: "Simulasikan Topologi" })).toBeDisabled();
  await expect(page.getByText(/^Berkas belum lengkap\./).first()).toBeVisible();
  expect(problems()).toEqual([]);
});

test("tab kurang: hanya satu export diunggah, simulasi Topologi tetap nonaktif sampai berkas kedua ada", async ({ page }) => {
  const problems = watchPage(page);
  const tag = newImportTag();
  const [das, dbAll] = topologyFiles(tag);
  await loginUI(page, "owner", { path: "/impor-data" });
  await expect(page.getByRole("heading", { level: 1, name: "Impor Data" })).toBeVisible();

  await upload(page, [das]);
  await expect(page.getByTestId("berkas")).toHaveCount(1);
  await expect(verdict(page)).toContainText("lengkapi berkas untuk");
  await openStep(page, "topology");
  await expect(page.getByText(/DB RK: belum ada/)).toBeVisible();
  const simulate = page.getByRole("button", { name: "Simulasikan Topologi" });
  await expect(simulate).toBeDisabled();
  await expect(simulate).toHaveAccessibleDescription(/Berkas belum lengkap\. Tab yang belum ada:/);

  // Berkas kedua melengkapi
  await upload(page, [dbAll]);
  await expect(page.getByTestId("berkas")).toHaveCount(2);
  await expect(simulate).toBeEnabled();

  // Berkas ganda (dua berkas untuk satu jenis export) ditandai dan menahan simulasi
  await upload(page, [{ ...dbAll, name: "salinan-database-all.xlsx" }]);
  await expect(page.getByTestId("berkas")).toHaveCount(3);
  await expect(page.getByText("Berkas ganda").first()).toBeVisible();
  await expect(simulate).toBeDisabled();
  await expect(simulate).toHaveAccessibleDescription(/Ada dua berkas untuk satu jenis export/);
  await page.getByRole("button", { name: "Hapus salinan-database-all.xlsx" }).click();
  await expect(page.getByTestId("berkas")).toHaveCount(2);
  await expect(simulate).toBeEnabled();

  // Hapus satu berkas: kembali tidak lengkap
  await page.getByRole("button", { name: "Hapus contoh-das.xlsx" }).click();
  await expect(page.getByTestId("berkas")).toHaveCount(1);
  await expect(simulate).toBeDisabled();
  expect(problems()).toEqual([]);
});

test("urutan salah dan isi bermasalah: Pelanggan disimulasikan sebelum Topologi tersimpan tidak bisa disimpan", async ({ page }) => {
  const problems = watchPage(page);
  const tag = newImportTag();
  await loginUI(page, "owner", { path: "/impor-data" });
  await expect(page.getByRole("heading", { level: 1, name: "Impor Data" })).toBeVisible();
  await upload(page, topologyFiles(tag));
  await expect(page.getByTestId("berkas")).toHaveCount(2);

  // Buka kunci dulu: bila simpan tetap tertahan, penyebabnya benar-benar isi simulasi, bukan kunci
  await page.getByRole("button", { name: "Buka kunci penyimpanan" }).click();
  await expect(page.getByTestId("kunci-impor")).toContainText("Penyimpanan terbuka sampai");

  const row = await openStep(page, "customers");
  await row.getByRole("button", { name: "Simulasikan Pelanggan" }).click();
  await expect(row.getByRole("heading", { name: "Hasil simulasi Pelanggan" })).toBeVisible();

  // Simulasi tidak bersih: ada error atau penahan, dan tombol simpan tidak aktif (atau tidak ada)
  await expect(verdict(page)).toContainText(/error|diblokir|belum bisa disimpan/);
  const save = row.getByRole("button", { name: /^Simpan \d+ perubahan ke database$/ });
  if (await save.count()) await expect(save).toBeDisabled();
  expect(await query("select 1 from areas where short_code = $1", [tag.short]), "simulasi tidak boleh menulis area").toHaveLength(0);
  expect(await query("select 1 from customers where code = any($1)", [["123111", "123112", "123121", "123131"]]), "simulasi tidak boleh menulis pelanggan").toHaveLength(0);
  expect(problems()).toEqual([]);
});

test("Password PPPoE bersama kosong: Pelanggan tidak bisa disimpan dan ada tautan ke Pengaturan", async ({ page }) => {
  const problems = watchPage(page);
  const tag = newImportTag();
  // Sisihkan password bersama milik database E2E (nilai terenkripsi, tidak dibaca) lalu pulihkan persis seperti semula
  const [saved] = await query<{ value: unknown; updated_by: string | null }>("select value, updated_by from settings where key = $1", [PPPOE_SHARED_KEY]);
  await query("delete from settings where key = $1", [PPPOE_SHARED_KEY]);
  try {
    await loginUI(page, "owner", { path: "/impor-data" });
    await expect(page.getByRole("heading", { level: 1, name: "Impor Data" })).toBeVisible();
    await upload(page, topologyFiles(tag));
    await expect(page.getByTestId("berkas")).toHaveCount(2);

    // Pemberitahuan di halaman: pesan dari server dan tautan ke blok Password PPPoE di Pengaturan
    const notice = page.getByRole("status").filter({ hasText: "Password PPPoE" }).first();
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("link", { name: "Buka Pengaturan" })).toHaveAttribute("href", /\/settings#blok-pppoe$/);

    // Simulasi tetap boleh dan tidak menulis; simpan tertahan dengan alasan tertulis dan tautan yang sama
    await page.getByRole("button", { name: "Buka kunci penyimpanan" }).click();
    await expect(page.getByTestId("kunci-impor")).toContainText("Penyimpanan terbuka sampai");
    const row = await openStep(page, "customers");
    await row.getByRole("button", { name: "Simulasikan Pelanggan" }).click();
    await expect(row.getByRole("heading", { name: "Hasil simulasi Pelanggan" })).toBeVisible();
    const save = row.getByRole("button", { name: /^Simpan \d+ perubahan ke database$/ });
    if (await save.count()) {
      await expect(save).toBeDisabled();
      await expect(save).toHaveAccessibleDescription(/Password PPPoE/);
    }
    const settingsLink = row.getByRole("link", { name: "Buka Pengaturan" });
    await expect(settingsLink).toBeVisible();
    await settingsLink.click();
    await expect(page).toHaveURL(/\/settings#blok-pppoe$/);
    await expect(page.getByRole("heading", { level: 1, name: "Pengaturan" })).toBeVisible();
  } finally {
    await dropSession(page);
    if (saved) {
      await query("insert into settings (key, value, updated_by) values ($1, $2::jsonb, $3) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by", [
        PPPOE_SHARED_KEY,
        JSON.stringify(saved.value),
        saved.updated_by,
      ]);
    }
  }
  expect(problems()).toEqual([]);
});

test("jawaban server hilang: hasil diperiksa ke status server, bukan ditebak (simulasi dan penyimpanan)", async ({ page }) => {
  const problems = watchPage(page);
  const tag = newImportTag();
  await loginUI(page, "owner", { path: "/impor-data" });
  await expect(page.getByRole("heading", { level: 1, name: "Impor Data" })).toBeVisible();
  await upload(page, topologyFiles(tag));
  await expect(page.getByTestId("berkas")).toHaveCount(2);
  await openStep(page, "topology");
  await page.getByLabel("Nama OLT").fill("OLT Contoh E2E");
  const simulate = page.getByRole("button", { name: "Simulasikan Topologi" });
  const simulateUrl = "**/api/sheet-import/simulate";

  // 1) Permintaan putus sebelum sampai ke server: tidak ada jejak, pengguna diminta mengulang
  await page.route(simulateUrl, (route) => route.abort("connectionreset"));
  await simulate.click();
  await expect(page.getByText("Server tidak mencatat simulasi Topologi. Simulasikan lagi.")).toBeVisible();
  await page.unroute(simulateUrl);

  // 2) Server selesai, jawabannya hilang di jalan: halaman menemukan run-nya di status server
  await page.route(simulateUrl, async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  });
  await simulate.click();
  await expect(page.getByText(/^Simulasi Topologi selesai di server, tetapi hasilnya tidak sampai ke layar ini\./)).toBeVisible();
  await page.unroute(simulateUrl);
  expect(await query("select 1 from areas where short_code = $1", [tag.short]), "simulasi tidak boleh menulis area").toHaveLength(0);

  // 3) Penyimpanan: server benar-benar menyimpan, jawabannya hilang. Halaman tidak boleh menawarkan simpan lagi dan
  //    harus memberi tahu hasil sebenarnya dari server, beserta laporannya
  await simulate.click();
  await expect(page.getByRole("heading", { name: "Hasil simulasi Topologi" })).toBeVisible();
  await page.getByRole("button", { name: "Buka kunci penyimpanan" }).click();
  await expect(page.getByTestId("kunci-impor")).toContainText("Penyimpanan terbuka sampai");
  await page.getByRole("button", { name: /^Simpan \d+ perubahan ke database$/ }).click();
  const dialog = page.getByRole("dialog", { name: "Simpan Topologi" });
  await dialog.getByRole("checkbox", { name: "Cadangan database sudah dibuat" }).check();
  const warnings = dialog.getByRole("checkbox", { name: /^Saya sudah membaca \d+ peringatan$/ });
  if (await warnings.count()) await warnings.check();
  await page.route("**/api/sheet-import/apply", async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  });
  await dialog.getByRole("button", { name: "Simpan ke database" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/^Server mencatat penyimpanan Topologi selesai, \d+ baris ditulis\./)).toBeVisible();
  const [area] = await query<{ name: string }>("select name from areas where short_code = $1", [tag.short]);
  expect(area?.name, "penyimpanan yang jawabannya hilang tetap tersimpan di server").toBe(tag.areaName);
  await page.unroute("**/api/sheet-import/apply");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Unduh laporan", exact: true }).click();
  expect((await downloadPromise).suggestedFilename()).toMatch(/^migrasi-topologi-.+\.md$/);
  expect(problems()).toEqual([]);
});

test("peran: admin tidak melihat menu dan halaman menolak tanpa memanggil API impor; super admin melihat tanpa tombol kunci", async ({ page, browser, baseURL }) => {
  const problems = watchPage(page);
  const importCalls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/sheet-import")) importCalls.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });

  await loginUI(page, "admin", { path: "/impor-data" });
  await expect(page.getByText(/tidak punya akses/i).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Impor Data" })).toHaveCount(0);
  expect(importCalls, "peran tanpa hak tidak boleh memanggil /api/sheet-import").toEqual([]);

  const superAdmin = await browser.newContext({ baseURL: baseURL!, serviceWorkers: "block", locale: "id-ID" });
  const sp = await superAdmin.newPage();
  const spProblems = watchPage(sp);
  await loginUI(sp, "superAdmin", { path: "/impor-data" });
  try {
    await expect(sp.getByRole("heading", { level: 1, name: "Impor Data" })).toBeVisible();
    await expect(sp.getByRole("navigation", { name: "Menu utama" }).getByRole("link", { name: "Impor Data" })).toBeVisible();
    await expect(sp.getByTestId("kunci-impor")).toContainText("Hanya owner yang bisa mengubah kunci.");
    await expect(sp.getByRole("button", { name: "Buka kunci penyimpanan" })).toHaveCount(0);
    expect(spProblems()).toEqual([]);
  } finally {
    await dropSession(sp);
    await superAdmin.close();
  }
  expect(problems()).toEqual([]);
});
