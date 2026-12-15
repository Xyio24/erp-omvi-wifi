/**
 * Alur 3: kasir menerima pembayaran pelanggan yang sedang isolir.
 * Hasil: layanan aktif lagi, aksi pulihkan (restore) tercatat oleh worker (dry-run, tanpa router sungguhan),
 * pesan KONFIRMASI_BAYAR tertahan (kirim otomatis WhatsApp mati), kuitansi bisa dicetak.
 */
import { expect, test } from "@playwright/test";
import { eventually, fixtures, loginUI, query } from "../src/support";

test("kasir membayar pelanggan isolir -> aktif, restore dry-run tercatat, kuitansi tampil", async ({ page }) => {
  const fx = fixtures();
  const cust = fx.customers.kasirIsolated!;

  // Bisa diulang: kembalikan pelanggan ke kondisi isolir lewat jatuh tempo
  await query("update subscriptions set status = 'isolated', isolated_since = current_date - 10, next_due_date = current_date - 12 where id = $1", [cust.subscriptionId]);
  const eventsBefore = Number((await query<{ n: string }>("select count(*) as n from isolation_events where subscription_id = $1 and action = 'restore'", [cust.subscriptionId]))[0]!.n);

  await loginUI(page, "kasir", { path: "/kasir" });
  await page.getByLabel("Cari pelanggan").fill(cust.code);
  await page.getByRole("button", { name: new RegExp(cust.pppoeUsername) }).click();

  await expect(page.getByText("Layanan isolir: masa aktif dihitung ulang dari hari ini.")).toBeVisible();
  await page.getByRole("button", { name: "Tunai" }).click();
  await page.getByRole("button", { name: /^Proses Rp/ }).click();
  const confirm = page.getByRole("dialog", { name: "Konfirmasi pembayaran" });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText("Layanan sedang isolir dan akan dibuka kembali")).toBeVisible();
  await confirm.getByRole("button", { name: "Simpan pembayaran" }).click();

  await expect(page.getByText("Pembayaran berhasil")).toBeVisible();
  await expect(page.getByText("Status isolir dibuka")).toBeVisible();

  // Kuitansi A5 bisa dicetak: tautan mengarah ke /kuitansi/<id> dan halamannya menampilkan data pembayaran
  const href = await page.getByRole("link", { name: "Kuitansi A5" }).getAttribute("href");
  expect(href).toMatch(/^\/kuitansi\/[0-9a-f-]{36}\?layout=a5/);
  const receiptUrl = href!.replace("&print=1", "");
  await page.goto(receiptUrl);
  await expect(page.getByText(cust.name).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Cetak/ }).first()).toBeVisible();

  // Efek di database: layanan aktif, satu pembayaran bertanda isolir, kas masuk
  const [sub] = await query<{ status: string }>("select status from subscriptions where id = $1", [cust.subscriptionId]);
  expect(sub!.status).toBe("active");
  const pays = await query<{ id: string; restored_from_isolation: boolean }>("select id, restored_from_isolation from payments where subscription_id = $1 and voided_at is null order by created_at desc", [cust.subscriptionId]);
  expect(pays[0]!.restored_from_isolation).toBe(true);
  const cash = await query("select 1 from cash_transactions where ref_type = 'payment' and ref_id = $1 and direction = 'in'", [pays[0]!.id]);
  expect(cash).toHaveLength(1);

  // Pesan konfirmasi tertahan (manual), tidak terkirim ke WhatsApp sungguhan
  const msgs = await query<{ status: string; channel: string }>("select status, channel from message_outbox where template_key = 'KONFIRMASI_BAYAR' and ref_type = 'payment' and ref_id = $1", [pays[0]!.id]);
  expect(msgs).toHaveLength(1);
  expect(["held", "manual_pending"]).toContain(msgs[0]!.status);

  // Aksi pulihkan diproses worker dalam mode dry-run
  const ev = await eventually(async () => {
    const rows = await query<{ result: string }>("select result from isolation_events where subscription_id = $1 and action = 'restore' order by executed_at desc", [cust.subscriptionId]);
    return rows.length > eventsBefore ? rows[0] : null;
  }, "isolation_events restore");
  expect(ev.result).toBe("dry_run");
});
