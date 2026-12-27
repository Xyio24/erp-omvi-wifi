import { defineConfig } from "vitest/config";

// Tes golden membuat dan menghapus database sendiri (lihat test/golden-db.ts), jadi tidak ada globalSetup.
export default defineConfig({
  test: {
    env: { NODE_ENV: "test" },
    // Perintah golden berurutan di satu database: satu berkas sekali jalan
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 600_000,
  },
});
