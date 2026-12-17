/**
 * Alur 6: halaman publik tanpa login. /cek-tagihan menampilkan nama tersamar; masukan salah selalu memberi
 * satu pesan generik (tidak membocorkan apakah ID ada). /isolir tampil untuk sambungan yang tidak dikenali.
 */
import { maskCustomerName } from "@omvi/core";
import { expect, test } from "@playwright/test";
import { clearRateLimits, fixtures } from "../src/support";

// Batas laju halaman publik (10 permintaan / 5 menit) dikosongkan supaya spec bisa diulang berturut-turut
test.beforeEach(async () => {
  await clearRateLimits();
});

test("cek tagihan: nama tersamar, masukan salah dijawab generik", async ({ page }) => {
  const cust = fixtures().customers.publik!;
  const last4 = cust.phone.slice(-4);
  const GENERIC = "Data tidak ditemukan. Periksa ID pelanggan dan 4 digit terakhir nomor HP Anda, atau hubungi admin.";

  await page.goto("/cek-tagihan");
  await expect(page).toHaveTitle(/Cek tagihan/);

  // 4 digit salah untuk ID yang ada
  await page.getByLabel("ID pelanggan").fill(cust.code);
  await page.getByLabel("4 digit terakhir nomor HP").fill("9999");
  await page.getByRole("button", { name: "Cek tagihan" }).click();
  const wrongDigits = page.getByRole("alert");
  await expect(wrongDigits).toHaveText(GENERIC);

  // ID yang tidak ada: pesan yang sama persis
  await page.getByLabel("ID pelanggan").fill("TIDAKADA999");
  await page.getByLabel("4 digit terakhir nomor HP").fill(last4);
  await page.getByRole("button", { name: "Cek tagihan" }).click();
  await expect(page.getByRole("alert")).toHaveText(GENERIC);

  // Masukan benar: tagihan tampil dengan nama tersamar
  await page.getByLabel("ID pelanggan").fill(cust.code);
  await page.getByLabel("4 digit terakhir nomor HP").fill(last4);
  await page.getByRole("button", { name: "Cek tagihan" }).click();
  await expect(page.getByRole("heading", { name: "Tagihan internet" })).toBeVisible();
  const masked = maskCustomerName(cust.name);
  expect(masked).not.toBe(cust.name);
  await expect(page.getByText(masked, { exact: true })).toBeVisible();
  await expect(page.getByText(cust.name)).toHaveCount(0);
  // Jatuh tempo masih 6 hari lagi: belum ada yang harus dibayar, tagihan berikutnya satu periode paket
  await expect(page.getByText("Tagihan berikutnya", { exact: true })).toBeVisible();
  await expect(page.getByText(/Rp\s?120\.000/)).toBeVisible();
  // Cara pembayaran dari pengaturan (data fiktif)
  await expect(page.getByRole("heading", { name: "Cara pembayaran" })).toBeVisible();
  await expect(page.getByText("Bank Contoh")).toBeVisible();
});

test("halaman /isolir tampil untuk sambungan yang tidak dikenali", async ({ page }) => {
  await page.goto("/isolir");
  await expect(page).toHaveTitle(/Layanan internet dibatasi/);
  await expect(page.getByText("Kami tidak dapat mengenali sambungan ini secara otomatis")).toBeVisible();
  await expect(page.getByRole("link", { name: "Cek tagihan dengan ID pelanggan" })).toHaveAttribute("href", "/cek-tagihan");
  // Tanpa login: tidak ada menu aplikasi
  await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
});
