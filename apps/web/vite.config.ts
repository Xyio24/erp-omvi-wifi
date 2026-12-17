import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { defineConfig } from "vite";
import { serviceWorkerPlugin } from "./tools/sw-plugin";

const apiTarget = process.env.OMVI_API_URL ?? "http://127.0.0.1:3100";

/**
 * ID build yang tampil di kaki menu ("Versi <id>") untuk keperluan dukungan. Urutan: OMVI_BUILD_ID (diisi
 * pipeline rilis), lalu hash commit git pendek, lalu "lokal" (mis. build Docker tanpa folder .git). Sengaja
 * bukan jam build: build ulang commit yang sama menghasilkan berkas yang sama sehingga cache service worker
 * teknisi tidak berganti tanpa alasan.
 */
function buildId(command: "build" | "serve"): string {
  if (command === "serve") return "dev";
  const fromEnv = process.env.OMVI_BUILD_ID?.trim();
  if (fromEnv && /^[\w.-]{1,40}$/.test(fromEnv)) return fromEnv;
  try {
    return execFileSync("git", ["rev-parse", "--short=10", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "lokal";
  } catch {
    return "lokal";
  }
}

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), serviceWorkerPlugin()],
  // Baca VITE_* dari .env di root repo (hanya variabel berawalan VITE_ yang masuk ke bundle)
  envDir: "../..",
  define: { __APP_BUILD_ID__: JSON.stringify(buildId(command)) },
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
}));
