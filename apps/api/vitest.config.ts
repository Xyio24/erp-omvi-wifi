import { defineConfig } from "vitest/config";
import { baseDatabaseUrl, testDatabaseUrl } from "./test/test-db.ts";
import { testStorageDir } from "./test/test-storage.ts";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    env: {
      NODE_ENV: "test",
      OMVI_BASE_DATABASE_URL: baseDatabaseUrl(),
      DATABASE_URL: testDatabaseUrl(),
      // Upload tes ke folder temp (bukan storage/ asli) dengan batas kecil supaya tes ukuran cepat
      STORAGE_DIR: testStorageDir(testDatabaseUrl()),
      MAX_UPLOAD_MB: "1",
      // Tes tidak pernah memakai WAHA dari .env; tes WhatsApp mengarahkannya ke WAHA palsu lokal.
      WAHA_URL: "",
      WAHA_API_KEY: "",
      WAHA_SESSION: "default",
      WAHA_WEBHOOK_HMAC_KEY: "",
      // Status NOC di Valkey memakai prefix khusus tes supaya tidak bentrok dengan poller sungguhan
      NOC_KEY_PREFIX: "noc_apitest",
    },
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
