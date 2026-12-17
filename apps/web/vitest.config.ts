import { defineConfig } from "vitest/config";

// Uji modul murni PWA (antrean, langkah form, kebijakan cache, ...), parser markdown Bantuan, render server-side komponen (tanpa DOM) dan plugin build service worker.
export default defineConfig({
  test: { environment: "node", include: ["src/**/*.test.ts", "src/**/*.test.tsx", "tools/**/*.test.ts"], testTimeout: 30_000 },
});
