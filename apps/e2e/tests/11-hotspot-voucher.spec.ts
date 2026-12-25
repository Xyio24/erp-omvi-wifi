/**
 * Alur 11: voucher hotspot. Profil + batch (sinkron ke router berjalan dry-run lewat worker), halaman cetak kartu,
 * jual voucher, dan transaksi kas. Router sungguhan tidak dihubungi; voucher tetap "Dibuat" selama dry-run, jadi
 * pengaturan "boleh dijual sebelum tersinkron" (hotspot.allowSaleUnsynced) dinyalakan khusus untuk uji ini.
 */
import { expect, test } from "@playwright/test";
import { apiAs, eventually, fixtures, loginUI, query } from "../src/support";

test("profil -> batch (dry-run) -> halaman cetak -> jual -> catatan kas", async ({ page }) => {
  const fx = fixtures();
  const owner = await apiAs("owner");
  await owner.put("/api/settings/hotspot", {
    routerId: fx.routerId,
    server: "",
    loginUrl: "http://hotspot.contoh.test/login",
    dnsName: "wifi.contoh.test",
    cardNote: "Kartu uji (data fiktif)",
    allowSaleUnsynced: true,
    resellerCommissionPercent: 0,
    usageIntervalMinutes: 0,
  });

  const stamp = Date.now().toString().slice(-6);
  const profileName = `Voucher 3 Jam E2E ${stamp}`;

  await loginUI(page, "admin", { path: "/voucher-hotspot" });
  await expect(page.getByRole("heading", { name: "Voucher Hotspot" })).toBeVisible();

  // --- Profil & harga ---
  await page.getByRole("tab", { name: "Profil & harga" }).click();
  await page.getByRole("button", { name: "Tambah profil" }).click();
  const profileDialog = page.getByRole("dialog", { name: "Tambah profil hotspot" });
  await profileDialog.getByLabel("Nama (tampil di kartu)").fill(profileName);
  await profileDialog.getByLabel("Batas waktu pakai").fill("3h");
  await profileDialog.getByLabel("Harga (Rp)").fill("5000");
  await profileDialog.getByRole("button", { name: "Simpan" }).click();
  await expect(profileDialog).toBeHidden();
  await expect(page.getByText(profileName)).toBeVisible();

  // --- Batch: 5 voucher ---
  await page.getByRole("tab", { name: "Batch" }).click();
  await page.getByRole("button", { name: "Buat batch" }).click();
  const batchDialog = page.getByRole("dialog", { name: "Buat batch voucher" });
  const profileValue = await batchDialog.locator("option", { hasText: profileName }).first().getAttribute("value");
  await batchDialog.getByLabel("Profil & harga").selectOption(profileValue!);
  await batchDialog.getByLabel("Jumlah (maks. 500)").fill("5");
  await batchDialog.getByRole("button", { name: /^Buat/ }).last().click();
  await expect(batchDialog).toBeHidden();

  const [batch] = await query<{ id: string; code: string; n: string }>(
    "select b.id, b.code, (select count(*) from vouchers v where v.batch_id = b.id) as n from voucher_batches b join hotspot_profiles p on p.id = b.profile_id where p.name = $1",
    [profileName],
  );
  expect(Number(batch!.n)).toBe(5);

  // Sinkron ke router berjalan sebagai dry-run oleh worker (tidak ada perintah ke router sungguhan)
  const run = await eventually(async () => {
    const rows = await query<{ status: string; mode: string | null }>("select status, mode from hotspot_action_runs where batch_id = $1 order by created_at desc", [batch!.id]);
    return rows.length && rows[0]!.status !== "queued" && rows[0]!.status !== "running" ? rows[0] : null;
  }, "sinkron batch hotspot");
  expect(run.mode).toBe("dry_run");

  // --- Halaman cetak kartu ---
  await page.reload();
  await page.getByRole("tab", { name: "Batch" }).click();
  const card = page.locator("div").filter({ hasText: batch!.code }).filter({ has: page.getByRole("link", { name: "Cetak" }) }).last();
  const popupPromise = page.waitForEvent("popup");
  await card.getByRole("link", { name: "Cetak" }).click();
  const print = await popupPromise;
  await expect(print).toHaveTitle("Cetak voucher hotspot");
  await expect(print.getByText("5 kartu")).toBeVisible();
  await expect(print.getByText("Kode voucher").first()).toBeVisible();
  await expect(print.getByText(/WiFi: OMVI-/).first()).toBeVisible();
  await print.close();

  // --- Jual voucher 1..2 (rentang nomor) ---
  const cashBefore = Number((await query<{ n: string }>("select count(*) as n from cash_transactions where ref_type = 'hotspot_sale'"))[0]!.n);
  await page.getByRole("tab", { name: "Voucher" }).click();
  await page.getByRole("button", { name: "Jual voucher" }).first().click();
  const sell = page.getByRole("dialog", { name: "Jual voucher" });
  await sell.getByRole("tab", { name: "Rentang nomor" }).click();
  const batchValue = await sell.locator("option", { hasText: batch!.code }).first().getAttribute("value");
  await sell.getByLabel("Batch").selectOption(batchValue!);
  await sell.getByLabel("Dari nomor").fill("1");
  await sell.getByLabel("Sampai nomor").fill("2");
  await sell.getByRole("button", { name: "Catat penjualan" }).click();
  await expect(sell).toBeHidden();

  const sales = await query<{ id: string; total: number; voucher_count: number }>("select s.id, s.total, s.voucher_count from hotspot_sales s join vouchers v on v.sale_id = s.id where v.batch_id = $1 group by s.id", [batch!.id]);
  expect(sales).toHaveLength(1);
  expect(sales[0]!.total).toBe(10_000);
  const cash = await query<{ amount: number; direction: string }>("select t.amount, t.direction from cash_transactions t join hotspot_sales s on s.cash_transaction_id = t.id where s.id = $1", [sales[0]!.id]);
  expect(cash).toHaveLength(1);
  expect(cash[0]!.amount).toBe(10_000);
  expect(cash[0]!.direction).toBe("in");
  expect(Number((await query<{ n: string }>("select count(*) as n from cash_transactions where ref_type = 'hotspot_sale'"))[0]!.n)).toBe(cashBefore + 1);

  // Tab Penjualan menampilkan hasilnya
  await page.getByRole("tab", { name: "Penjualan" }).click();
  // exact: toast sukses "2 voucher terjual, total ..." juga memuat teks ini (substring)
  await expect(page.getByText("Voucher terjual", { exact: true })).toBeVisible();
});
