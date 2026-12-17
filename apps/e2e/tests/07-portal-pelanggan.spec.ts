/**
 * Alur 7: portal pelanggan. Staf membuat link login (sekali pakai) -> pelanggan membukanya -> Beranda,
 * Riwayat pembayaran, Lapor gangguan (saluran "portal"), Ganti WiFi (membuat aksi OLT dry-run).
 * Portal dimatikan = halaman /portal tampil sebagai 404.
 */
import { expect, test } from "@playwright/test";
import { apiAs, eventually, fixtures, loginUI, query } from "../src/support";

test.describe.configure({ mode: "serial" });

test("portal: link login dari staf, beranda, riwayat, lapor gangguan, ganti WiFi", async ({ browser }) => {
  const fx = fixtures();
  const cust = fx.customers.portal!;
  const owner = await apiAs("owner");
  await owner.put("/api/settings/portal", { enabled: true, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true });

  // Pelanggan perlu minimal satu pembayaran agar riwayat tidak kosong (dibuat sekali, lewat API kasir)
  const kasir = await apiAs("kasir");
  const existing = await query("select 1 from payments where subscription_id = $1 and voided_at is null", [cust.subscriptionId]);
  if (existing.length === 0) {
    await kasir.post("/api/payments", { subscriptionId: cust.subscriptionId, periods: 1, method: "cash", cashAccountId: fx.cashAccounts.cashId, sendWhatsapp: false }, undefined, { "Idempotency-Key": `e2e-portal-${Date.now()}` });
  }

  // --- 1. Staf (admin) membuat link login di profil pelanggan ---
  const staffCtx = await browser.newContext();
  const staff = await staffCtx.newPage();
  await loginUI(staff, "admin", { path: `/customers/${cust.id}` });
  await staff.getByRole("button", { name: "Buat link login portal" }).click();
  const dialog = staff.getByRole("dialog", { name: "Login portal pelanggan" });
  await dialog.getByRole("button", { name: "Buat link login portal" }).click();
  await expect(dialog.getByText("Tautan ini hanya tampil sekarang")).toBeVisible();
  const url = (await dialog.getByText(/\/portal\/masuk#t=/).innerText()).trim();
  expect(url).toMatch(/\/portal\/masuk#t=\S+/);
  await staffCtx.close();

  // --- 2. Pelanggan membuka link (konteks bersih, tanpa sesi staf) ---
  const customerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await customerCtx.newPage();
  await page.goto(url);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByText(cust.name)).toBeVisible();
  await expect(page.getByRole("link", { name: "Beranda" })).toBeVisible();

  // Tautan sekali pakai: tidak bisa dipakai lagi di perangkat lain
  const otherCtx = await browser.newContext();
  const other = await otherCtx.newPage();
  await other.goto(url);
  await expect(other.getByRole("alert")).toBeVisible();
  await expect(other).not.toHaveURL(/\/portal$/);
  await otherCtx.close();

  const nav = page.getByRole("navigation", { name: "Menu portal" });

  // --- 3. Riwayat pembayaran ---
  await nav.getByRole("link", { name: "Riwayat" }).click();
  await expect(page.getByRole("heading", { name: "Riwayat pembayaran" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Kuitansi" }).first()).toBeVisible();

  // --- 4. Lapor gangguan (saluran portal) ---
  await nav.getByRole("link", { name: "Gangguan" }).click();
  await page.getByLabel("Jenis masalah").selectOption({ label: "Internet mati" });
  const story = `Lampu LOS merah sejak pagi (data uji ${Date.now().toString().slice(-6)}).`;
  await page.getByLabel("Ceritakan masalahnya").fill(story);
  await page.getByRole("button", { name: "Kirim laporan" }).click();
  await expect(page.getByText(/Laporan diterima|sudah kami tambahkan/)).toBeVisible();
  const tickets = await query<{ channel: string; customer_id: string }>("select channel, customer_id from tickets where customer_id = $1 order by created_at desc limit 1", [cust.id]);
  expect(tickets[0]!.channel).toBe("portal");

  // --- 5. Ganti WiFi: membuat aksi OLT dry-run (OLT sungguhan tidak dihubungi) ---
  const runsBefore = Number((await query<{ n: string }>("select count(*) as n from olt_action_runs where subscription_id = $1 and action = 'onu_wifi'", [cust.subscriptionId]))[0]!.n);
  await nav.getByRole("link", { name: "WiFi" }).click();
  await page.getByLabel("Nama WiFi baru (opsional)").fill(`WifiContoh${Date.now().toString().slice(-5)}`);
  await page.getByLabel("Password WiFi baru (opsional)").fill("sandi-contoh-123");
  await page.getByRole("button", { name: "Kirim permintaan" }).click();
  await expect(page.getByRole("status").first()).toBeVisible();
  const run = await eventually(async () => {
    const rows = await query<{ status: string; mode: string | null; params: { source?: string } }>("select status, mode, params from olt_action_runs where subscription_id = $1 and action = 'onu_wifi' order by created_at desc", [cust.subscriptionId]);
    return rows.length > runsBefore ? rows[0] : null;
  }, "aksi OLT onu_wifi");
  expect(run.params.source).toBe("portal");
  // Diproses worker; mode dry-run (tidak ada perintah ke OLT sungguhan)
  const finished = await eventually(async () => {
    const [r] = await query<{ status: string; mode: string | null }>("select status, mode from olt_action_runs where subscription_id = $1 and action = 'onu_wifi' order by created_at desc limit 1", [cust.subscriptionId]);
    return r && r.status !== "queued" && r.status !== "running" ? r : null;
  }, "aksi OLT selesai diproses");
  expect(finished.mode).toBe("dry_run");
  await customerCtx.close();
});

test("portal dinonaktifkan: halaman /portal tampil 404", async ({ page }) => {
  const owner = await apiAs("owner");
  await owner.put("/api/settings/portal", { enabled: false, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true });
  try {
    await page.goto("/portal");
    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(page.getByText("Halaman tidak ditemukan.")).toBeVisible();
    // Tanpa menu portal & tanpa petunjuk bahwa portal ada
    await expect(page.getByRole("navigation", { name: "Menu portal" })).toHaveCount(0);
  } finally {
    await owner.put("/api/settings/portal", { enabled: true, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true });
  }
});
