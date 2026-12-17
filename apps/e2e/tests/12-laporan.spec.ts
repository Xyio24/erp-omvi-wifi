/**
 * Alur 12: laporan. Setiap tab dibuka tanpa error, lalu ekspor XLSX (seluruh laporan) dan CSV (setiap tabel)
 * diunduh dan isinya diperiksa (XLSX = berkas zip "PK", CSV = baris judul + data).
 *
 * Unduhan lewat browser (event download) diuji untuk XLSX dan CSV pertama di tab pertama. Di CI (Chromium Linux)
 * unduhan beruntun dari satu halaman pernah tidak memicu event download sama sekali, jadi tautan lainnya diambil
 * dengan sesi yang sama lewat page.request (status, nama berkas, dan isi tetap diperiksa).
 */
import { readFileSync } from "node:fs";
import { expect, test, type Download, type Locator, type Page } from "@playwright/test";
import { loginUI } from "../src/support";

async function readDownload(d: Download): Promise<Buffer> {
  const path = await d.path();
  return readFileSync(path);
}

/** Unduh lewat klik (event download) atau, setelah unduhan pertama, lewat page.request dengan cookie sesi yang sama. */
async function download(page: Page, link: Locator, viaBrowser: boolean): Promise<{ filename: string; body: Buffer }> {
  if (viaBrowser) {
    const [d] = await Promise.all([page.waitForEvent("download"), link.click()]);
    return { filename: d.suggestedFilename(), body: await readDownload(d) };
  }
  const href = await link.getAttribute("href");
  expect(href, "tautan ekspor harus punya href").toBeTruthy();
  const res = await page.request.get(href!);
  expect(res.status(), `GET ${href}`).toBe(200);
  const disposition = res.headers()["content-disposition"] ?? "";
  expect(disposition).toMatch(/attachment/i);
  const filename = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] ?? "";
  return { filename: decodeURIComponent(filename), body: await res.body() };
}

test("setiap tab laporan terbuka dan bisa diekspor CSV serta XLSX", async ({ page }) => {
  await loginUI(page, "admin", { path: "/laporan" });
  await expect(page.getByRole("heading", { name: "Laporan", exact: true })).toBeVisible();

  const tabs = page.getByRole("tab");
  const names = (await tabs.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  expect(names.length).toBeGreaterThanOrEqual(5);

  let csvCount = 0;
  let browserXlsx = true;
  let browserCsv = true;
  for (const name of names) {
    await page.getByRole("tab", { name, exact: true }).click();
    await expect(page.getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true");
    // Selesai memuat: tombol XLSX tampil dan tidak ada blok error
    const xlsxLink = page.getByRole("link", { name: /Unduh semua tabel \(XLSX\)/ });
    await expect(xlsxLink).toBeVisible();
    await expect(page.getByText("Per tanggal")).toBeVisible();
    await expect(page.getByRole("status", { name: "Memuat" })).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);

    // XLSX seluruh laporan
    const xlsx = await download(page, xlsxLink, browserXlsx);
    browserXlsx = false;
    expect(xlsx.filename).toMatch(/\.xlsx$/i);
    const xbuf = xlsx.body;
    expect(xbuf.length).toBeGreaterThan(200);
    expect(xbuf.subarray(0, 2).toString("latin1")).toBe("PK");

    // CSV tiap tabel
    const csvLinks = page.getByRole("link", { name: "CSV", exact: true });
    const n = await csvLinks.count();
    for (let i = 0; i < n; i++) {
      const csv = await download(page, csvLinks.nth(i), browserCsv);
      browserCsv = false;
      expect(csv.filename).toMatch(/\.csv$/i);
      const text = csv.body.toString("utf8").replace(/^﻿/, "");
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text.split(/\r?\n/)[0]).toMatch(/[,;]/);
      csvCount++;
    }
  }
  expect(csvCount).toBeGreaterThanOrEqual(names.length);
});
