import { defineConfig } from "vitest/config";
import { baseDatabaseUrl, testDatabaseUrl } from "./test/test-db.ts";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    env: {
      NODE_ENV: "test",
      // Tes penulisan berjalan di database <nama>_migrate_test, bukan database development
      OMVI_BASE_DATABASE_URL: baseDatabaseUrl(),
      DATABASE_URL: testDatabaseUrl(),
    },
    // Tes apply memakai kode & nama yang sama di transaksi masing-masing: jalankan berurutan
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
