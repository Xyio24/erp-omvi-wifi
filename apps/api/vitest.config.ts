import { defineConfig } from "vitest/config";
import { baseDatabaseUrl, testDatabaseUrl } from "./test/test-db.ts";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    env: {
      NODE_ENV: "test",
      OMVI_BASE_DATABASE_URL: baseDatabaseUrl(),
      DATABASE_URL: testDatabaseUrl(),
      // Tes tidak pernah memakai WAHA dari .env; tes WhatsApp mengarahkannya ke WAHA palsu lokal.
      WAHA_URL: "",
      WAHA_API_KEY: "",
      WAHA_SESSION: "default",
      WAHA_WEBHOOK_HMAC_KEY: "",
    },
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
