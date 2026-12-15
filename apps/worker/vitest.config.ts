import { defineConfig } from "vitest/config";
import { baseDatabaseUrl, workerTestDatabaseUrl } from "./test/test-db.ts";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    // Pengaturan (tabel settings) dipulihkan setelah tiap berkas tes: tidak ada kebocoran antar berkas
    setupFiles: ["./test/isolate-settings.ts"],
    env: {
      NODE_ENV: "test",
      OMVI_BASE_DATABASE_URL: baseDatabaseUrl(),
      DATABASE_URL: workerTestDatabaseUrl(),
      // Tes tidak pernah memakai WAHA dari .env; klien selalu diarahkan ke WAHA palsu lokal.
      WAHA_URL: "",
      WAHA_API_KEY: "",
    },
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
