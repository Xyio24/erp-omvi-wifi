import { defineConfig } from "vitest/config";
import { baseDatabaseUrl, pollerTestDatabaseUrl } from "./test/test-db.ts";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    // Pengaturan (tabel settings) dipulihkan setelah tiap berkas tes: tidak ada kebocoran antar berkas
    setupFiles: ["./test/isolate-settings.ts"],
    env: {
      NODE_ENV: "test",
      OMVI_BASE_DATABASE_URL: baseDatabaseUrl(),
      DATABASE_URL: pollerTestDatabaseUrl(),
    },
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
