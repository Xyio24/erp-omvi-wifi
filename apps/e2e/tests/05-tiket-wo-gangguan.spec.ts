/**
 * Alur 5: tiket gangguan -> WO gangguan -> teknisi mengisi hasil di HP -> super admin memvalidasi ->
 * tiket otomatis selesai dan pesan TIKET_SELESAI tertahan (kirim otomatis WhatsApp mati).
 */
import { expect, test } from "@playwright/test";
import { fixtures, loginUI, makeJpeg, query } from "../src/support";

test("tiket -> WO gangguan -> teknisi kirim hasil -> validasi -> tiket selesai", async ({ browser }) => {
  const fx = fixtures();
  const cust = fx.customers.tiket!;
  const subject = `Internet mati sejak pagi ${Date.now().toString().slice(-6)}`;

  // --- 1. Admin membuat tiket lewat UI ---
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await loginUI(admin, "admin", { path: "/tickets" });
  await admin.getByRole("button", { name: "Tiket baru" }).click();
  const newDialog = admin.getByRole("dialog", { name: "Tiket baru" });
  await newDialog.getByPlaceholder("Cari kode atau nama pelanggan…").fill(cust.code);
  await newDialog.getByRole("button", { name: new RegExp(cust.code) }).click();
  await newDialog.getByLabel("Subjek").fill(subject);
  await newDialog.getByLabel("Keterangan").fill("Lampu LOS menyala merah (data uji).");
  await newDialog.getByRole("button", { name: "Buat tiket" }).click();
  await expect(admin).toHaveURL(/\/tickets\/[0-9a-f-]{36}/);
  const ticketId = admin.url().match(/tickets\/([0-9a-f-]{36})/)![1]!;
  await expect(admin.getByRole("heading", { name: subject })).toBeVisible();

  // --- 2. Buat WO gangguan dan tugaskan ke teknisi ---
  await admin.getByRole("button", { name: "Buat WO gangguan" }).click();
  const woDialog = admin.getByRole("dialog", { name: "Buat WO gangguan" });
  await woDialog.getByRole("checkbox", { name: fx.users.teknisi.name }).check();
  await woDialog.getByRole("button", { name: "Buat WO" }).click();
  await expect(woDialog).toBeHidden();
  await adminCtx.close();

  const [wo] = await query<{ id: string; status: string; type: string }>("select w.id, w.status, w.type from work_orders w join tickets t on t.work_order_id = w.id where t.id = $1", [ticketId]);
  expect(wo!.type).toBe("gangguan");
  expect(wo!.status).toBe("assigned");
  const woId = wo!.id;

  // --- 3. Teknisi di HP ---
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const phone = await phoneCtx.newPage();
  await loginUI(phone, "teknisi");
  await phone.goto(`/teknisi/wo/${woId}`);
  await phone.getByRole("button", { name: /Mulai kerjakan/ }).click();
  await expect.poll(async () => (await query<{ status: string }>("select status from work_orders where id = $1", [woId]))[0]!.status).toBe("in_progress");
  await phone.goto(`/teknisi/wo/${woId}/isi`);

  await phone.getByLabel("Penyebab gangguan").selectOption({ label: "Kabel drop putus/rusak" });
  await phone.getByLabel("Tindakan perbaikan").fill("Kabel drop diganti dan konektor dirapikan (data uji).");
  const chooser = phone.waitForEvent("filechooser");
  await phone.getByRole("button", { name: "Galeri" }).first().click();
  await (await chooser).setFiles(await makeJpeg(phone, 1));
  await expect(phone.getByAltText("Foto 1")).toHaveCount(1);
  await phone.getByLabel("Redaman setelah perbaikan (dBm)").fill("-19.5");
  await phone.getByRole("button", { name: /Lanjut/ }).click();
  await phone.getByRole("button", { name: "Periksa", exact: true }).click();

  await expect(phone.getByText("Semua isian wajib sudah terisi")).toBeVisible();
  await phone.getByRole("button", { name: "Kirim hasil kerja" }).click();
  // Konfirmasi memakai dialog aplikasi (bukan kotak bawaan browser)
  await phone.getByRole("dialog", { name: "Kirim hasil kerja?" }).getByRole("button", { name: "Ya, kirim" }).click();
  await expect.poll(async () => (await query<{ status: string }>("select status from work_orders where id = $1", [woId]))[0]!.status, { timeout: 30_000 }).toBe("submitted");
  await phoneCtx.close();

  // --- 4. Super admin memvalidasi ---
  const superCtx = await browser.newContext();
  const sa = await superCtx.newPage();
  await loginUI(sa, "superAdmin", { path: `/work-orders/${woId}` });
  await expect(sa.getByText("Siap divalidasi")).toBeVisible();
  await sa.getByRole("button", { name: "Validasi", exact: true }).click();
  await sa.getByRole("button", { name: "Ya, validasi" }).click();
  await expect(sa.getByRole("dialog", { name: "Work order tervalidasi" })).toBeVisible();
  await superCtx.close();

  // --- 5. Tiket selesai + pesan TIKET_SELESAI tertahan ---
  const [ticket] = await query<{ status: string }>("select status from tickets where id = $1", [ticketId]);
  expect(ticket!.status).toBe("resolved");
  const msgs = await query<{ status: string }>("select status from message_outbox where template_key = 'TIKET_SELESAI' and ref_type = 'ticket' and ref_id = $1", [ticketId]);
  expect(msgs).toHaveLength(1);
  expect(["held", "manual_pending"]).toContain(msgs[0]!.status);
  const [done] = await query<{ status: string }>("select status from work_orders where id = $1", [woId]);
  expect(done!.status).toBe("closed");
});
