import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tes integrasi memakai PostgreSQL asli (PostGIS + Timescale); saat mesin sibuk satu transaksi
    // pembangun topologi bisa melewati batas bawaan 5 detik. Batas ini hanya jaring pengaman, bukan sinkronisasi.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
