import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiTarget = process.env.OMVI_API_URL ?? "http://127.0.0.1:3100";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Baca VITE_* dari .env di root repo (hanya variabel berawalan VITE_ yang masuk ke bundle)
  envDir: "../..",
  server: {
    port: 5173,
    strictPort: true,
    // API di-proxy supaya cookie sesi tetap same-origin saat development
    proxy: { "/api": { target: apiTarget, changeOrigin: false } },
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
