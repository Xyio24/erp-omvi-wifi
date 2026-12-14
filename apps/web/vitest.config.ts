import { defineConfig } from "vitest/config";

// Uji modul murni PWA (antrean, langkah form, kebijakan cache, ...) dan plugin build service worker: tanpa DOM, tanpa React.
export default defineConfig({
  test: { environment: "node", include: ["src/**/*.test.ts", "tools/**/*.test.ts"], testTimeout: 30_000 },
});
