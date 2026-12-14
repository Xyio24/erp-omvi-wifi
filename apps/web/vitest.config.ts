import { defineConfig } from "vitest/config";

// Uji modul murni PWA (antrean, langkah form, kebijakan cache, ...): tanpa DOM, tanpa React.
export default defineConfig({
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
