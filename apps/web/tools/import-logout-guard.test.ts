import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Sesi Impor Data hanya ada di memori server dan terikat pada sesi login: keluar akun harus membuangnya. */
describe("menu Keluar membuang sesi Impor Data", () => {
  it("endImportSession dipanggil SEBELUM performLogout (sesi login masih berlaku saat DELETE dikirim)", () => {
    const shell = readFileSync(fileURLToPath(new URL("../src/components/layout/app-shell.tsx", import.meta.url)), "utf8");
    const end = shell.indexOf("await endImportSession(roles);");
    const out = shell.indexOf("await performLogout();");
    expect(end, "endImportSession tidak dipanggil di menu Keluar").toBeGreaterThanOrEqual(0);
    expect(out, "performLogout tidak ditemukan").toBeGreaterThanOrEqual(0);
    expect(end).toBeLessThan(out);
  });
});
