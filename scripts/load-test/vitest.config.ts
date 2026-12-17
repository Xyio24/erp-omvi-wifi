import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tes generator membuat database sementara "<nama>_load" sendiri (lihat test/generate.test.ts)
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
