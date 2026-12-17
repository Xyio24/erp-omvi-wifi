import { defineConfig } from "vitest/config";

// css.include: uji kontras dan palet membaca styles.css lewat "?raw" (tanpa ini Vitest mengganti CSS dengan string kosong).
// Uji modul murni PWA (antrean, langkah form, kebijakan cache, ...), parser markdown Bantuan, render server-side komponen (tanpa DOM) dan plugin build service worker.
export default defineConfig({
  test: { environment: "node", css: { include: [/styles\.css/] }, include: ["src/**/*.test.ts", "src/**/*.test.tsx", "tools/**/*.test.ts"], testTimeout: 30_000 },
});
