/**
 * Alur 8: payment gateway simulator (sandbox, tanpa jaringan). Pelanggan membuat checkout dari portal,
 * webhook "lunas" bertanda tangan masuk (juga dikirim ulang) -> tepat SATU pembayaran dan layanan dipulihkan.
 */
import { SIMULATOR_SIGNATURE_HEADER } from "@omvi/payment-gateway";
import { expect, request as pwRequest, test } from "@playwright/test";
import { API_ORIGIN, apiAs, eventually, fixtures, helper, query, WEB_ORIGIN } from "../src/support";

test("checkout portal -> webhook lunas bertanda tangan -> satu pembayaran, layanan pulih", async ({ browser }) => {
  const fx = fixtures();
  const cust = fx.customers.gateway!;
  const owner = await apiAs("owner");

  // Pengaturan: portal aktif, simulator sandbox, uang masuk ke rekening bank fiktif
  await owner.put("/api/settings/portal", { enabled: true, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true });
  await owner.put("/api/settings/payment_gateway", {
    provider: "simulator",
    environment: "sandbox",
    channels: { qris: true, va: true },
    banks: ["BCA", "BNI"],
    cashAccountId: fx.cashAccounts.bankId,
    expiryMinutes: 1440,
    adminFee: 0,
    recordProviderFee: false,
    providerFee: { qris: { fixed: 0, percentBps: 0 }, va: { fixed: 0, percentBps: 0 } },
    pollAfterMinutes: 15,
  });

  // Bisa diulang: pelanggan kembali isolir dan tagihan online lama ditutup
  await query("update subscriptions set status = 'isolated', isolated_since = current_date - 9, next_due_date = current_date - 9 where id = $1", [cust.subscriptionId]);
  await query("update payment_gateway_charges set status = 'expired' where subscription_id = $1 and status = 'pending'", [cust.subscriptionId]);
  const paymentsBefore = Number((await query<{ n: string }>("select count(*) as n from payments where subscription_id = $1 and voided_at is null", [cust.subscriptionId]))[0]!.n);

  // --- 1. Staf membuat link login portal, pelanggan masuk ---
  const admin = await apiAs("admin");
  const link = await admin.post<{ url: string }>(`/api/customers/${cust.id}/portal/login-link`);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(link.url);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByText(cust.name)).toBeVisible();

  // --- 2. Checkout QRIS dari menu Bayar ---
  await page.getByRole("navigation", { name: "Menu portal" }).getByRole("link", { name: "Bayar" }).click();
  await expect(page.getByRole("heading", { name: "Bayar online" })).toBeVisible();
  await page.getByLabel("Metode").selectOption({ label: "QRIS" });
  await page.getByRole("button", { name: "Buat pembayaran" }).click();
  await expect(page.getByText(/^Total Rp/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Salin kode QRIS" })).toBeVisible();

  const [charge] = await query<{ external_id: string; amount: number; status: string }>("select external_id, amount, status from payment_gateway_charges where subscription_id = $1 and status = 'pending'", [cust.subscriptionId]);
  expect(charge).toBeTruthy();
  expect(charge!.amount).toBe(fx.packages.find((p) => p.name === "15 Mbps")!.price);

  // --- 3. Webhook lunas bertanda tangan (dikirim dua kali: yang kedua tidak boleh mencatat pembayaran lagi) ---
  const eventId = `evt-e2e-${Date.now()}`;
  const hook = helper<{ body: string; signature: string }>("gateway-webhook", { externalId: charge!.external_id, amount: charge!.amount, eventId });
  const raw = await pwRequest.newContext({ baseURL: API_ORIGIN, extraHTTPHeaders: { origin: WEB_ORIGIN } });
  const send = (signature: string) =>
    raw.post("/api/webhooks/payments/simulator", { data: hook.body, headers: { "content-type": "application/json", [SIMULATOR_SIGNATURE_HEADER]: signature } });

  // Tanda tangan palsu ditolak dan tidak mengubah apa pun
  const bad = await send("0".repeat(64));
  expect(bad.status()).toBeGreaterThanOrEqual(400);
  expect(bad.status()).toBeLessThan(500);
  expect(Number((await query<{ n: string }>("select count(*) as n from payments where subscription_id = $1 and voided_at is null", [cust.subscriptionId]))[0]!.n)).toBe(paymentsBefore);

  const first = await send(hook.signature);
  expect(first.status(), await first.text()).toBe(200);
  const again = await send(hook.signature);
  expect(again.status(), await again.text()).toBe(200);

  // --- 4. Tepat satu pembayaran, charge lunas, layanan aktif lagi ---
  const payments = await query<{ id: string; source: string; amount: number }>("select id, source, amount from payments where subscription_id = $1 and voided_at is null order by created_at desc", [cust.subscriptionId]);
  expect(payments).toHaveLength(paymentsBefore + 1);
  expect(payments[0]!.amount).toBe(charge!.amount);
  const [done] = await query<{ status: string; payment_id: string }>("select status, payment_id from payment_gateway_charges where external_id = $1", [charge!.external_id]);
  expect(done!.status).toBe("paid");
  expect(done!.payment_id).toBe(payments[0]!.id);
  const [sub] = await query<{ status: string }>("select status from subscriptions where id = $1", [cust.subscriptionId]);
  expect(sub!.status).toBe("active");
  const cash = await query("select 1 from cash_transactions where ref_type = 'payment' and ref_id = $1 and direction = 'in'", [payments[0]!.id]);
  expect(cash).toHaveLength(1);

  // Aksi pulihkan dari pembayaran dijalankan worker (dry-run)
  const ev = await eventually(async () => (await query<{ result: string }>("select result from isolation_events where subscription_id = $1 and action = 'restore' order by executed_at desc limit 1", [cust.subscriptionId]))[0], "restore tercatat");
  expect(ev.result).toBe("dry_run");

  // Portal menampilkan layanan aktif setelah dimuat ulang
  await page.goto("/portal");
  await expect(page.getByText("Aktif", { exact: true }).first()).toBeVisible();
  await ctx.close();
  await raw.dispose();
});
