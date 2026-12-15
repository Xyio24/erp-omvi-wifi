/**
 * Alur 10: kotak masuk WhatsApp. Webhook WAHA bertanda tangan (fixture sintetis, WAHA tidak dijalankan) memunculkan
 * percakapan; balasan dibuat manual (teks + tautan wa.me, tidak dikirim otomatis); "Buat tiket" dari pesan masuk.
 */
import { expect, test } from "@playwright/test";
import { fixtures, loginUI, query, sendWahaMessage } from "../src/support";

test("webhook WAHA -> percakapan muncul, balasan manual wa.me, buat tiket dari pesan", async ({ page }) => {
  const cust = fixtures().customers.inbox!;
  const text = `Internet saya lambat sejak semalam, mohon dicek (uji ${Date.now().toString().slice(-6)})`;

  const res = await sendWahaMessage(cust.phone, text);
  expect(res.status, JSON.stringify(res.json)).toBe(200);

  await loginUI(page, "admin", { path: "/inbox" });
  await page.getByLabel("Cari percakapan").fill(cust.phone.slice(-6));
  await page.getByRole("button", { name: new RegExp(cust.name) }).first().click();
  await expect(page.getByRole("heading", { name: cust.name })).toBeVisible();
  // Pratinjau di daftar dan gelembung pesan memuat teks yang sama: ambil yang terakhir (gelembung)
  await expect(page.getByText(text).last()).toBeVisible();

  // Balasan manual: kirim otomatis WhatsApp mati, jadi hanya disiapkan dengan tautan wa.me
  const reply = "Baik Kak, teknisi kami segera menghubungi (data uji).";
  await page.getByLabel("Isi balasan").fill(reply);
  await page.getByRole("button", { name: "Balas" }).click();
  await expect(page.getByText("Kirim otomatis WhatsApp belum menyala")).toBeVisible();
  await expect(page.getByRole("button", { name: "Buka WhatsApp" }).first()).toBeVisible();
  const [msg] = await query<{ status: string; channel: string }>("select status, channel from message_outbox where body = $1", [reply]);
  expect(msg!.channel).toBe("manual");
  expect(["held", "manual_pending"]).toContain(msg!.status);

  // Buat tiket dari pesan masuk
  await page.getByRole("button", { name: "Buat tiket" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Buat tiket dari pesan" });
  await dialog.getByLabel("Subjek").fill(`Internet lambat (inbox uji ${Date.now().toString().slice(-6)})`);
  await dialog.getByRole("button", { name: "Buat tiket" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("link", { name: "Lihat tiket" }).first()).toBeVisible();
  const tickets = await query<{ channel: string }>("select channel from tickets where customer_id = $1 and subject like 'Internet lambat (inbox uji%' order by created_at desc limit 1", [cust.id]);
  expect(tickets[0]!.channel).toBe("whatsapp");
});
