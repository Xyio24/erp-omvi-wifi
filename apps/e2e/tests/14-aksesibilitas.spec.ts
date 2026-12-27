/**
 * Alur 14: aksesibilitas otomatis dengan axe (WCAG 2.0 A/AA, 2.1 AA, 2.2 AA) pada halaman kunci: masuk, kerangka
 * aplikasi (daftar pelanggan), dashboard dan Bantuan, masing-masing di layar desktop dan HP (sentuh).
 *
 * Gerbang: 0 pelanggaran serius atau kritis. Pada keadaan sebelum redesain, pelanggaran lama dicatat di
 * apps/e2e/a11y/known-issues.json sebagai ratchet (tidak boleh bertambah); E2E_AXE_STRICT=1 mengabaikan daftar itu.
 * Hasil "incomplete" (perlu ditinjau manusia) dilampirkan ke laporan dan dicetak ke konsol, tidak menggagalkan tes.
 * Alat lain yang melengkapi: tools/qa/crawl.mjs --axe (semua halaman dan role), lihat docs/qa-tampilan.md.
 */
import { expect, test, type Page } from "@playwright/test";
import { attach, judge, scan, STRICT } from "../a11y/axe";
import { loginUI } from "../src/support";

const VIEWPORTS = [
  { name: "desktop", size: { width: 1366, height: 768 }, touch: false },
  { name: "hp", size: { width: 390, height: 844 }, touch: true },
] as const;

interface Target {
  key: string;
  login: boolean;
  path: string;
  /** Elemen yang harus tampil sebelum dipindai. */
  ready: (page: Page) => Promise<void>;
  /** Selektor pihak ketiga yang dikecualikan (bukan markup aplikasi). */
  exclude?: string[];
}

const TARGETS: Target[] = [
  { key: "login", login: false, path: "/login", ready: (p) => expect(p.getByRole("button", { name: "Masuk" })).toBeVisible() },
  { key: "kerangka", login: true, path: "/customers", ready: (p) => expect(p.getByRole("heading", { level: 1 }).first()).toBeVisible() },
  // ECharts menggambar ke canvas; teks di dalamnya tidak dinilai axe
  { key: "dashboard", login: true, path: "/", ready: (p) => expect(p.locator("canvas").first()).toBeVisible(), exclude: ["canvas"] },
  { key: "bantuan", login: true, path: "/bantuan", ready: (p) => expect(p.getByRole("heading", { name: "Bantuan" }).first()).toBeVisible() },
  { key: "impor-data", login: true, path: "/impor-data", ready: (p) => expect(p.getByRole("heading", { name: "Impor Data" }).first()).toBeVisible() },
];

for (const vp of VIEWPORTS) {
  test.describe(`axe di ${vp.name}`, () => {
    test.use({ viewport: vp.size, hasTouch: vp.touch, isMobile: vp.touch });

    for (const t of TARGETS) {
      test(`${t.key}: tanpa pelanggaran serius atau kritis`, async ({ page }, info) => {
        if (t.login) await loginUI(page, "owner");
        await page.goto(t.path);
        await t.ready(page);
        await page.waitForLoadState("networkidle");
        // Animasi masuk dan font yang belum stabil mengubah hasil kontras; tunggu sebentar
        await page.waitForTimeout(400);

        const label = `${t.key}-${vp.name}`;
        const res = await scan(page, t.exclude);
        await attach(info, label, res);
        const { failures, ratchet } = judge(label, res.blocking);

        if (res.minor.length) console.log(`[axe ${label}] sedang/ringan: ${res.minor.map((m) => `${m.rule}(${m.nodes})`).join(", ")}`);
        if (res.incomplete.length) console.log(`[axe ${label}] perlu ditinjau manual: ${res.incomplete.map((m) => `${m.rule}(${m.nodes})`).join(", ")}`);
        for (const r of ratchet) console.log(`[axe ratchet] ${r}`);

        expect(failures, `${STRICT ? "mode ketat: " : ""}pelanggaran axe di ${label}`).toEqual([]);
      });
    }
  });
}
