/**
 * Alur 15: kerangka aplikasi staf tidak pernah membuat dokumen ikut bisa digulir.
 *
 * Seluruh isi staf bergulir di dalam <main>; dokumen (viewport) harus setinggi layar dan tidak punya ruang gulir
 * sendiri. Bila dokumen bisa digulir, roda mouse di atas bilah atas atau sidebar, PageDown dan End menggeser seluruh
 * kerangka ke atas: merek dan bilah atas hilang dan area di bawahnya kosong (laporan owner, dua scrollbar berdampingan).
 *
 * Penyebab yang dijaga: elemen sr-only (position: absolute tanpa offset) memakai ancestor berposisi terdekat sebagai
 * acuan. Bila <main> tidak berposisi, acuannya pembungkus di luar wadah gulir: elemen itu tidak terpotong, dan
 * posisinya yang melewati tinggi layar memperluas dokumen. Posisi itu bergantung pada panjang isi, jadi luapan
 * muncul di jendela pendek dan halaman panjang; maka diukur di 1280x720 dan HP 390x844, bukan di layar tinggi.
 */
import { expect, test, type Page } from "@playwright/test";
import { loginUI } from "../src/support";

/** Setiap rute menu staf yang bisa dibuka owner (nav-model.ts), tanpa rute berparameter dan rute teknisi. */
const OFFICE_ROUTES = [
  "/",
  "/customers",
  "/leads",
  "/work-orders",
  "/work-orders/validation",
  "/tickets",
  "/inbox",
  "/kasir",
  "/penagihan",
  "/finance",
  "/inventory",
  "/laporan",
  "/topology",
  "/map",
  "/noc",
  "/noc/alarms",
  "/noc/provisioning",
  "/noc/acs",
  "/network/routers",
  "/voucher-hotspot",
  "/network/reconciliation",
  "/messages",
  "/templates",
  "/staff",
  "/settings",
  "/system",
  "/go-live",
  "/impor-data",
  "/bantuan",
];

interface Metrics {
  /** Tinggi gulir dokumen dikurangi tinggi layar; harus 0. */
  overflow: number;
  scrollY: number;
  /** Elemen absolut di dalam <main> yang acuan posisinya di luar <main>: sumber luapan dokumen. */
  escaped: string[];
}

async function settle(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("main").first()).toBeVisible();
  // Peta dan grafik meminta sumber luar yang diblokir di E2E: jangan menunggu jaringan sepi tanpa batas
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(400);
}

async function measure(page: Page): Promise<Metrics> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const main = document.querySelector("main");
    const escaped = [...document.querySelectorAll("main *")]
      .filter((el) => getComputedStyle(el).position === "absolute")
      .filter((el) => {
        const anchor = (el as HTMLElement).offsetParent;
        return !anchor || !main?.contains(anchor);
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.getAttribute("class") ?? "").split(/\s+/).slice(0, 3).join(".")}@y${Math.round(el.getBoundingClientRect().top + window.scrollY)}`);
    return { overflow: root.scrollHeight - root.clientHeight, scrollY: window.scrollY, escaped };
  });
}

function verdict(path: string, m: Metrics): string | null {
  if (m.overflow <= 0 && m.scrollY === 0) return null;
  return `${path}: dokumen bisa digulir ${m.overflow}px (scrollY ${m.scrollY}); sumber: ${m.escaped.join(", ") || "tidak ditemukan"}`;
}

test.describe("kerangka staf di desktop 1280x720", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("dokumen tidak bisa digulir di semua menu, dan roda di bilah atas serta tombol End tidak menggesernya", async ({ page }) => {
    test.setTimeout(240_000);
    await loginUI(page, "owner");
    const failures: string[] = [];
    for (const path of OFFICE_ROUTES) {
      await settle(page, path);
      // Roda di atas bilah atas (bukan wadah gulir) dan End dengan fokus di body: dua jalur yang menggulir dokumen
      await page.mouse.move(640, 28);
      await page.mouse.wheel(0, 900);
      await page.keyboard.press("End");
      await page.waitForTimeout(200);
      const bad = verdict(path, await measure(page));
      if (bad) failures.push(bad);
    }
    expect(failures, "rute yang membuat dokumen ikut bergulir").toEqual([]);
  });

  test("teks sr-only di bawah lipatan terpotong <main>, dokumen tetap setinggi layar", async ({ page }) => {
    // Penyapuan rute hanya menangkap halaman yang kebetulan punya teks tersembunyi di bawah lipatan pada data uji.
    // Ini menguji sifat kerangkanya langsung: satu teks sr-only 1.500px di bawah awal isi <main>.
    await loginUI(page, "owner", { path: "/bantuan" });
    await settle(page, "/bantuan");
    await page.evaluate(() => {
      const block = document.createElement("div");
      block.style.paddingTop = "1500px";
      const label = document.createElement("span");
      label.className = "sr-only";
      label.textContent = "penanda uji";
      block.append(label);
      document.querySelector("main")!.append(block);
    });
    expect(verdict("/bantuan", await measure(page))).toBeNull();
  });
});

test.describe("kerangka staf di HP 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("dokumen tidak bisa digulir di semua menu", async ({ page }) => {
    test.setTimeout(240_000);
    await loginUI(page, "owner");
    const failures: string[] = [];
    for (const path of OFFICE_ROUTES) {
      await settle(page, path);
      const bad = verdict(path, await measure(page));
      if (bad) failures.push(bad);
    }
    expect(failures, "rute yang membuat dokumen ikut bergulir").toEqual([]);
  });
});
