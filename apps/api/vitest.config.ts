import { defineConfig } from "vitest/config";
import { baseDatabaseUrl, testDatabaseUrl, testKeyPrefix } from "./test/test-db.ts";
import { testHostDirs, testStorageDir } from "./test/test-storage.ts";

const hostDirs = testHostDirs(testDatabaseUrl());

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    // Pengaturan (tabel settings) dipulihkan setelah tiap berkas tes: tidak ada kebocoran antar berkas
    setupFiles: ["./test/isolate-settings.ts"],
    env: {
      NODE_ENV: "test",
      OMVI_BASE_DATABASE_URL: baseDatabaseUrl(),
      DATABASE_URL: testDatabaseUrl(),
      // Upload tes ke folder temp (bukan storage/ asli) dengan batas kecil supaya tes ukuran cepat
      STORAGE_DIR: testStorageDir(testDatabaseUrl()),
      MAX_UPLOAD_MB: "1",
      // Pertukaran status dengan host (backup, reboot): folder temp, diisi tes dengan berkas palsu
      HOST_STATUS_DIR: hostDirs.status,
      HOST_APPROVAL_DIR: hostDirs.approval,
      // Dipercaya hanya dari loopback: tes memakai alamat sambungan palsu 127.0.0.1 / 198.51.100.x
      API_TRUSTED_PROXIES: "loopback",
      // Halaman isolir publik: pelanggan di 198.51.100.0/24 (TEST-NET-2); "peer Caddy" = loopback
      PUBLIC_ISOLIR_TRUSTED_NETS: "198.51.100.0/24",
      PUBLIC_ISOLIR_PROXIES: "127.0.0.1",
      // Tes tidak pernah memakai WAHA dari .env; tes WhatsApp mengarahkannya ke WAHA palsu lokal.
      WAHA_URL: "",
      WAHA_API_KEY: "",
      WAHA_SESSION: "default",
      WAHA_WEBHOOK_HMAC_KEY: "",
      // Status NOC di Valkey memakai prefix khusus tes (unik per database uji) supaya tidak bentrok dengan poller sungguhan
      // maupun proses tes lain di mesin yang sama
      NOC_KEY_PREFIX: testKeyPrefix("noc_apitest"),
      // Titik pusat peta untuk impor spreadsheet (fixture sintetis memakai titik acuan ini)
      VITE_MAP_CENTER: "-6.18,106.83",
    },
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
