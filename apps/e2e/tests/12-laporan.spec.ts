/**
 * Alur 12: laporan. Setiap tab dibuka tanpa error, lalu ekspor XLSX (seluruh laporan) dan CSV (setiap tabel)
 * diunduh dan isinya diperiksa (XLSX = berkas zip "PK", CSV = baris judul + data).
 */
import { readFileSync } from "node:fs";
import { expect, test, type Download } from "@playwright/test";
import { loginUI } from "../src/support";

async function readDownload(d: Download): Promise<Buffer> {
  const path = await d.path();
  return readFileSync(path);
}

test("setiap tab laporan terbuka dan bisa diekspor CSV serta XLSX", async ({ page }) => {
  await loginUI(page, "admin", { path: "/laporan" });
  await expect(page.getByRole("heading", { name: "Laporan", exact: true })).toBeVisible();

  const tabs = page.getByRole("tab");
  const names = (await tabs.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  expect(names.length).toBeGreaterThanOrEqual(5);

  let csvCount = 0;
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
    const [xlsx] = await Promise.all([page.waitForEvent("download"), xlsxLink.click()]);
    expect(xlsx.suggestedFilename()).toMatch(/\.xlsx$/i);
    const xbuf = await readDownload(xlsx);
    expect(xbuf.length).toBeGreaterThan(200);
    expect(xbuf.subarray(0, 2).toString("latin1")).toBe("PK");

    // CSV tiap tabel
    const csvLinks = page.getByRole("link", { name: "CSV", exact: true });
    const n = await csvLinks.count();
    for (let i = 0; i < n; i++) {
      const [csv] = await Promise.all([page.waitForEvent("download"), csvLinks.nth(i).click()]);
      expect(csv.suggestedFilename()).toMatch(/\.csv$/i);
      const text = (await readDownload(csv)).toString("utf8").replace(/^﻿/, "");
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text.split(/\r?\n/)[0]).toMatch(/[,;]/);
      csvCount++;
    }
  }
  expect(csvCount).toBeGreaterThanOrEqual(names.length);
});
