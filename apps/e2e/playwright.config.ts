import { defineConfig, devices } from "@playwright/test";
import { WEB_ORIGIN } from "./src/env";

const CI = Boolean(process.env.CI);

/**
 * Uji E2E OMVI ERP. Satu worker berurutan: semua spec berbagi satu database E2E (direset sekali di global setup),
 * tiap spec memakai data fixture/entitas buatannya sendiri sehingga bisa dijalankan ulang tanpa saling mengganggu.
 * Chromium saja. Retry 1 di CI, 0 lokal.
 */
export default defineConfig({
  testDir: "./tests",
  globalSetup: "./src/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: CI,
  reporter: CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  outputDir: "./test-results",
  use: {
    baseURL: WEB_ORIGIN,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    trace: CI ? "on-first-retry" : "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    // Service worker PWA dimatikan di E2E supaya cache tidak membawa data antar-tes
    serviceWorkers: "block",
    // Tema terang saja (keputusan owner A3) dan tanpa gerak: transisi dan efek kaca tidak membuat tes goyah
    colorScheme: "light",
    reducedMotion: "reduce",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
