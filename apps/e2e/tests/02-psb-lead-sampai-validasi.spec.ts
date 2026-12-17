/**
 * Alur 2 (utama): Lead -> konversi PSB -> WO PSB ditugaskan -> teknisi di HP (/teknisi, viewport mobile):
 * mulai, isi tahap (SN, redaman, foto lewat unggah file, material), kirim -> super admin melihat pratinjau efek
 * -> validasi -> pelanggan aktif, pembayaran pertama masuk buku kas, stok material berkurang, pesan AKTIVASI
 * tertahan (manual) dengan tautan wa.me. Perangkat jaringan tidak disentuh (dry-run).
 */
import { expect, test } from "@playwright/test";
import { apiAs, fixtures, loginUI, makeJpeg, query } from "../src/support";

test("lead -> PSB -> teknisi mengisi di HP -> validasi super admin", async ({ browser }) => {
  const fx = fixtures();
  const stamp = Date.now().toString().slice(-6);
  const leadName = `Calon Pelanggan Contoh ${stamp}`;
  const package15 = fx.packages.find((p) => p.name === "15 Mbps")!;
  const odp = fx.odps[4]!;

  // --- 1. Sales membuat lead (lewat API; formulir lead punya pemilih peta yang tidak relevan di sini) ---
  const sales = await apiAs("sales");
  const lead = await sales.post("/api/leads", {
    name: leadName,
    phone: "0812-0000-0701",
    address: "Jl. Contoh Merdeka No. 7, Jakarta Pusat",
    location: { lat: -6.1769, lng: 106.8283 },
    packageId: package15.id,
    source: "sales_form",
    closingByStaffId: fx.users.sales.staffId,
  });

  // --- 2. Admin menkonversi lead lewat UI ---
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await loginUI(admin, "admin", { path: `/leads/${lead.id}` });
  await expect(admin.getByRole("heading", { name: leadName })).toBeVisible();
  await admin.getByRole("button", { name: /Konversi ke WO PSB/ }).click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByLabel("Area").selectOption(fx.area.id);
  await dialog.getByLabel("ODP", { exact: true }).selectOption(odp.id);
  await dialog.getByRole("button", { name: /^\d+\s*kosong$/ }).first().click();
  await dialog.getByLabel("Paket").selectOption(package15.id);
  await dialog.getByRole("checkbox", { name: fx.users.teknisi.name }).check();
  await dialog.getByRole("button", { name: "Konversi & tugaskan" }).click();
  await expect(admin).toHaveURL(/\/work-orders\/[0-9a-f-]{36}/);
  const woId = admin.url().match(/work-orders\/([0-9a-f-]{36})/)![1]!;
  await adminCtx.close();

  const [wo] = await query<{ code: string; status: string; customer_id: string; subscription_id: string }>(
    "select code, status, customer_id, subscription_id from work_orders where id = $1",
    [woId],
  );
  expect(wo!.status).toBe("assigned");
  const customerId = wo!.customer_id;
  const subscriptionId = wo!.subscription_id;

  // Stok awal material (sebelum validasi)
  const stockOf = async (itemId: string) =>
    Number((await query<{ s: string }>("select coalesce(sum(case when type in ('in','return') then qty when type = 'out' then -qty else qty end), 0) as s from stock_movements where item_id = $1", [itemId]))[0]!.s);
  const kabelBefore = await stockOf(fx.items.kabel);

  // Nomor ONU harus unik per PON: ambil yang belum terpakai supaya spec bisa diulang tanpa reset database
  const [maxOnu] = await query<{ m: number }>("select coalesce(max(onu_index), 0)::int as m from subscriptions");
  const onuNo = Math.max(20, maxOnu!.m + 1);

  // --- 3. Teknisi di HP ---
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const phone = await phoneCtx.newPage();
  await loginUI(phone, "teknisi");
  await expect(phone).toHaveURL(/\/teknisi/);
  await phone.goto(`/teknisi/wo/${woId}`);
  await phone.getByRole("button", { name: /Mulai kerjakan/ }).click();
  await expect(phone.getByRole("link", { name: /Isi hasil kerja/ })).toBeVisible();
  // Halaman detail memuat ulang data setelah mulai kerja (tautan sempat terlepas dari DOM): buka formulir lewat alamatnya
  await expect.poll(async () => (await query<{ status: string }>("select status from work_orders where id = $1", [woId]))[0]!.status).toBe("in_progress");
  await phone.goto(`/teknisi/wo/${woId}/isi`);

  // Langkah 1: registrasi ONT
  await phone.getByLabel("Kode PON OLT").fill("1.1.1");
  await phone.getByLabel("SN ONT").fill(`ZTEG0000${stamp.slice(-4)}`);
  await phone.getByLabel("Model ONT").selectOption({ index: 1 });
  await phone.getByLabel("Nomor ONU").fill(String(onuNo));
  await phone.getByRole("button", { name: /Lanjut/ }).click();

  // Langkah 2: redaman ONU
  await phone.getByLabel("Redaman TX ONU (dBm)").fill("2.5");
  await phone.getByLabel("Redaman RX ONU (dBm)").fill("-20.1");
  await phone.getByRole("button", { name: /Lanjut/ }).click();

  // Langkah 3: foto (unggah berkas JPEG kecil buatan) & pengukuran
  for (let i = 0; i < 3; i++) {
    const chooser = phone.waitForEvent("filechooser");
    await phone.getByRole("button", { name: "Galeri" }).nth(i).click();
    await (await chooser).setFiles(await makeJpeg(phone, i + 1));
    await expect(phone.getByText(`${1}/`, { exact: false }).first()).toBeVisible();
  }
  await expect(phone.getByAltText("Foto 1")).toHaveCount(3);
  await phone.getByLabel("Redaman port ODP (dBm)").fill("-18.2");
  await phone.getByLabel("Panjang kabel drop (m)").fill("45");
  await phone.getByRole("button", { name: /Lanjut/ }).click();

  // Langkah 4: pembayaran pertama
  await phone.getByLabel("Nominal pembayaran pertama (Rp)").fill(String(package15.price));
  await phone.getByLabel("Metode pembayaran").selectOption({ label: "Tunai" });
  await phone.getByLabel("Akun kas penerima").selectOption({ label: "Kas Tunai" });
  await phone.getByRole("button", { name: /Lanjut/ }).click();

  // Langkah 5: material
  await phone.getByRole("button", { name: "Tambah material" }).click();
  await phone.getByLabel("Barang").selectOption({ label: "Kabel Drop E2E (m)" });
  await phone.getByLabel("Jumlah").fill("45");
  await phone.getByRole("button", { name: "Periksa", exact: true }).click();

  // Periksa & kirim
  await expect(phone.getByText("Semua isian wajib sudah terisi")).toBeVisible();
  await phone.getByRole("button", { name: "Kirim hasil kerja" }).click();
  // Konfirmasi memakai dialog aplikasi (bukan kotak bawaan browser)
  await phone.getByRole("dialog", { name: "Kirim hasil kerja?" }).getByRole("button", { name: "Ya, kirim" }).click();
  await expect(phone).toHaveURL(new RegExp(`/teknisi/wo/${woId}$`));
  await expect.poll(async () => (await query<{ status: string }>("select status from work_orders where id = $1", [woId]))[0]!.status, { timeout: 30_000 }).toBe("submitted");
  await phoneCtx.close();

  // --- 4. Super admin: pratinjau efek -> validasi ---
  const superCtx = await browser.newContext();
  const sa = await superCtx.newPage();
  await loginUI(sa, "superAdmin", { path: `/work-orders/${woId}` });
  await expect(sa.getByText("Siap divalidasi")).toBeVisible();
  await expect(sa.getByText("Yang akan terjadi saat divalidasi")).toBeVisible();
  await expect(sa.getByText("Aktivasi layanan").first()).toBeVisible();
  await expect(sa.getByText("Pembayaran pertama").first()).toBeVisible();
  await sa.getByRole("button", { name: "Validasi", exact: true }).click();
  await sa.getByRole("button", { name: "Ya, validasi" }).click();

  const result = sa.getByRole("dialog", { name: "Work order tervalidasi" });
  await expect(result).toBeVisible();
  await expect(result.getByText("Pesan aktivasi untuk pelanggan")).toBeVisible();
  const wa = result.getByRole("link", { name: /Buka WhatsApp/ });
  await expect(wa).toHaveAttribute("href", /^https:\/\/wa\.me\/6281200000701/);
  await superCtx.close();

  // --- 5. Efek di data ---
  const [sub] = await query<{ status: string; next_due_date: string | null }>("select status, next_due_date from subscriptions where id = $1", [subscriptionId]);
  expect(sub!.status).toBe("active");
  expect(sub!.next_due_date).not.toBeNull();

  const pay = await query<{ amount: number; method: string; source: string }>("select amount, method, source from payments where subscription_id = $1 and voided_at is null", [subscriptionId]);
  expect(pay).toHaveLength(1);
  expect(pay[0]!.amount).toBe(package15.price);
  const cash = await query<{ amount: number; direction: string }>(
    "select t.amount, t.direction from cash_transactions t join payments p on p.id = t.ref_id where t.ref_type = 'payment' and p.subscription_id = $1",
    [subscriptionId],
  );
  expect(cash).toHaveLength(1);
  expect(cash[0]!.amount).toBe(package15.price);

  expect(await stockOf(fx.items.kabel)).toBe(kabelBefore - 45);

  const msgs = await query<{ status: string; template_key: string }>(
    "select status, template_key from message_outbox where template_key = 'AKTIVASI' and ref_type = 'work_order' and ref_id = $1",
    [woId],
  );
  expect(msgs).toHaveLength(1);
  expect(["held", "manual_pending"]).toContain(msgs[0]!.status);
  const [done] = await query<{ status: string }>("select status from work_orders where id = $1", [woId]);
  expect(done!.status).toBe("closed");
});
