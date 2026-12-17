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
  "Bantuan",
];

const MANAGER_MENU = ALL_MENU.filter((m) => m !== "Tugas Saya" && m !== "Aplikasi Teknisi (HP)");

/** Menu tanpa pembatas role di navigasi (halaman mengatur sendiri apa yang boleh dilihat). */
// Template Pesan, Pegawai & Akses dan Pengaturan disembunyikan bagi kasir, sales, teknisi (keputusan owner #130/#153).
const COMMON = ["Dashboard", "Topologi FTTH", "Peta Jaringan", "Bantuan"];

const MATRIX: { user: UserKey; label: string; visible: string[]; forbiddenUrl: string }[] = [
  { user: "owner", label: "owner", visible: MANAGER_MENU, forbiddenUrl: "" },
  { user: "superAdmin", label: "super admin", visible: MANAGER_MENU, forbiddenUrl: "" },
  { user: "admin", label: "admin", visible: MANAGER_MENU, forbiddenUrl: "" },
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

/** Tautan menu samping (nama diawali label; lencana angka boleh menyusul). */
const menuLink = (page: Page, label: string) =>
  page.getByRole("navigation").getByRole("link", { name: new RegExp(`^${label.replace(/[()&]/g, "\\$&")}( \\d+)?$`) });

for (const row of MATRIX) {
  test(`login ${row.label}: menu sesuai role${row.forbiddenUrl ? " dan URL terlarang ditolak" : ""}`, async ({ page }) => {
    await loginUI(page, row.user);
    // Mulai dari dashboard supaya semua menu sudah dirender
    await page.goto("/");
    await expect(menuLink(page, "Dashboard")).toBeVisible();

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

test("tanpa login, halaman staf mengarahkan ke formulir masuk dan password salah ditolak", async ({ page }) => {
  await page.goto("/customers");
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Email").fill("owner@test.local");
  await page.getByLabel("Password").fill("password-salah-123");
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page.getByText("Email atau password salah")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});
