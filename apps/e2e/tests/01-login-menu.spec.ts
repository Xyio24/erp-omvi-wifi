/**
 * Alur 1: login per role, menu yang tampil sesuai role (keputusan owner), dan URL terlarang menampilkan
 * keadaan "tidak punya akses" (bukan halaman kosong / data bocor).
 */
import { expect, test, type Page } from "@playwright/test";
import { loginUI, type UserKey } from "../src/support";

const ALL_MENU = [
  "Dashboard",
  "Pelanggan",
  "Lead & Sales",
  "Work Order",
  "Menunggu Validasi",
  "Tiket",
  "Inbox WhatsApp",
  "Tugas Saya",
  "Aplikasi Teknisi (HP)",
  "Kasir",
  "Penagihan",
  "Keuangan",
  "Inventaris",
  "Laporan",
  "Topologi FTTH",
  "Peta Jaringan",
  "NOC",
  "Alarm",
  "Provisioning ONU",
  "Perangkat ACS",
  "Router MikroTik",
  "Voucher Hotspot",
  "Rekonsiliasi MikroTik",
  "Pesan WhatsApp",
  "Template Pesan",
  "Pegawai & Akses",
  "Pengaturan",
  "Status Server",
  "Kesiapan Go-Live",
  "Impor Data",
  "Bantuan",
];

const MANAGER_MENU = ALL_MENU.filter((m) => m !== "Tugas Saya" && m !== "Aplikasi Teknisi (HP)");
/** Peran admin memegang semua menu manajer kecuali Impor Data (khusus owner dan super admin, sama dengan API /api/sheet-import). */
const ADMIN_MENU = MANAGER_MENU.filter((m) => m !== "Impor Data");

/** Menu tanpa pembatas role di navigasi (halaman mengatur sendiri apa yang boleh dilihat). */
// Template Pesan, Pegawai & Akses dan Pengaturan disembunyikan bagi kasir, sales, teknisi (keputusan owner #130/#153).
const COMMON = ["Dashboard", "Topologi FTTH", "Peta Jaringan", "Bantuan"];

const MATRIX: { user: UserKey; label: string; visible: string[]; forbiddenUrl: string }[] = [
  { user: "owner", label: "owner", visible: MANAGER_MENU, forbiddenUrl: "" },
  { user: "superAdmin", label: "super admin", visible: MANAGER_MENU, forbiddenUrl: "" },
  { user: "admin", label: "admin", visible: ADMIN_MENU, forbiddenUrl: "/impor-data" },
  {
    user: "kasir",
    label: "kasir",
    visible: ["Dashboard", "Pelanggan", "Tiket", "Inbox WhatsApp", "Kasir", "Penagihan", "Keuangan", "Laporan", "Topologi FTTH", "Peta Jaringan", "Voucher Hotspot", "Pesan WhatsApp"],
    forbiddenUrl: "/work-orders/validation",
  },
  {
    user: "noc",
    label: "NOC",
    visible: ["Dashboard", "Pelanggan", "Work Order", "Tiket", "Inbox WhatsApp", "Inventaris", "Laporan", "Topologi FTTH", "Peta Jaringan", "NOC", "Alarm", "Provisioning ONU", "Perangkat ACS", "Router MikroTik", "Voucher Hotspot", "Rekonsiliasi MikroTik", "Pesan WhatsApp", "Template Pesan", "Pegawai & Akses", "Pengaturan", "Status Server"],
    forbiddenUrl: "/kasir",
  },
  {
    user: "teknisi",
    label: "teknisi",
    visible: ["Dashboard", "Pelanggan", "Work Order", "Tiket", "Tugas Saya", "Aplikasi Teknisi (HP)", "Inventaris", "Topologi FTTH", "Peta Jaringan"],
    forbiddenUrl: "/finance",
  },
  {
    user: "sales",
    label: "sales",
    visible: ["Dashboard", "Pelanggan", "Lead & Sales", "Work Order", "Topologi FTTH", "Peta Jaringan"],
    forbiddenUrl: "/kasir",
  },
];

/**
 * Tautan menu utama (nama diawali label; lencana angka boleh menyusul). Hanya satu landmark "Menu utama" ada di
 * pohon aksesibilitas: sidebar di layar lebar, atau laci <dialog> di HP saat dibuka.
 */
const mainNav = (page: Page) => page.getByRole("navigation", { name: "Menu utama" });
const menuLink = (page: Page, label: string) => mainNav(page).getByRole("link", { name: new RegExp(`^${label.replace(/[()&]/g, "\\$&")}( \\d+)?$`) });

for (const row of MATRIX) {
  test(`login ${row.label}: menu sesuai role${row.forbiddenUrl ? " dan URL terlarang ditolak" : ""}`, async ({ page }) => {
    await loginUI(page, row.user);
    // Mulai dari dashboard supaya semua menu sudah dirender
    await page.goto("/");
    await expect(mainNav(page)).toHaveCount(1);
    await expect(menuLink(page, "Dashboard")).toBeVisible();
    await expect(menuLink(page, "Dashboard")).toHaveAttribute("aria-current", "page");

    for (const label of ALL_MENU) {
      const link = menuLink(page, label);
      if (COMMON.includes(label) || row.visible.includes(label)) await expect(link, `menu "${label}" harus tampil untuk ${row.label}`).toBeVisible();
      else await expect(link, `menu "${label}" tidak boleh tampil untuk ${row.label}`).toHaveCount(0);
    }

    if (row.forbiddenUrl) {
      await page.goto(row.forbiddenUrl);
      await expect(page.getByText(/tidak punya akses/i).first()).toBeVisible();
    }
  });
}

test.describe("HP: laci menu", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("menu utama di laci <dialog>: Esc menutup, pindah halaman menutup, satu landmark", async ({ page }) => {
    await loginUI(page, "admin", { path: "/customers" });
    await expect(page).toHaveURL(/\/customers/);
    // Laci tertutup: tidak ada navigasi "Menu utama" sama sekali
    await expect(mainNav(page)).toHaveCount(0);

    const open = page.getByRole("button", { name: "Buka menu" });
    await open.click();
    const drawer = page.getByRole("dialog", { name: "Menu" });
    await expect(drawer).toBeVisible();
    await expect(mainNav(page)).toHaveCount(1);
    await expect(menuLink(page, "Pelanggan")).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(open).toBeFocused();

    await open.click();
    await menuLink(page, "Bantuan").click();
    await expect(page).toHaveURL(/\/bantuan/);
    await expect(drawer).toBeHidden();
  });
});

test.describe("HP: aplikasi teknisi", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("alamat aplikasi teknisi yang tidak ada tetap di kerangka teknisi dan kembali ke tugas", async ({ page }) => {
    await loginUI(page, "teknisi", { path: "/teknisi" });
    await page.goto("/teknisi/alamat-yang-tidak-ada");
    await expect(page.getByRole("heading", { level: 1, name: "Halaman tidak ditemukan" })).toBeVisible();
    await expect(page).toHaveTitle("Halaman tidak ditemukan · OMVI Teknisi");
    // Kerangka kantor (menu utama, tautan dashboard) tidak ikut tampil
    await expect(page.getByRole("button", { name: "Buka menu" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Kembali ke dashboard" })).toHaveCount(0);
    const back = page.getByRole("link", { name: "Kembali ke tugas" });
    expect((await back.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await back.click();
    await expect(page).toHaveURL(/\/teknisi\/?$/);
    await expect(page.getByRole("heading", { level: 1, name: "Tugas Saya" })).toBeVisible();
  });
});

test("tanpa login, halaman staf mengarahkan ke formulir masuk dan password salah ditolak", async ({ page }) => {
  await page.goto("/customers");
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Email").fill("owner@test.local");
  await page.getByLabel("Password").fill("password-salah-123");
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page.getByRole("alert")).toHaveText("Email atau password salah");
  await expect(page).toHaveURL(/\/login/);
});

test("alamat tak dikenal tampil sebagai 404 di dalam kerangka, dengan tautan lewati ke konten", async ({ page }) => {
  await loginUI(page, "kasir");
  await page.goto("/alamat-yang-tidak-ada");
  await expect(page.getByRole("heading", { level: 1, name: "Halaman tidak ditemukan" })).toBeVisible();
  await expect(mainNav(page)).toHaveCount(1);
  await expect(page).toHaveTitle("Halaman tidak ditemukan · OMVI ERP");
  // Tautan lewati adalah elemen pertama yang difokus dengan Tab
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Lewati ke konten" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
});
