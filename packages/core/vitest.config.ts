import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Jaring pengaman saat CPU mesin penuh: batas bawaan 5 detik terlalu ketat untuk tes acak kriptografis.
    testTimeout: 20_000,
  },
});
