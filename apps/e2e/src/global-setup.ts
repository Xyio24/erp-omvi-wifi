/**
 * Global setup Playwright: reset database E2E + fixture, bersihkan antrean Valkey khusus E2E, lalu jalankan
 * API, worker dan web. Mengembalikan fungsi teardown yang menghentikan semuanya.
 *
 * Variabel opsional: E2E_SKIP_RESET=1 (pakai database yang ada), E2E_SKIP_BUILD=1 (pakai build web sebelumnya),
 * E2E_WEB_MODE=dev (vite dev server), E2E_REUSE_SERVERS=1 (server sudah berjalan: tidak dijalankan lagi).
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { E2E_DIR, loadRunState, newRunState, saveRunState } from "./env";
import { startServers, stopServers } from "./servers";

export default async function globalSetup() {
  const reuse = process.env.E2E_REUSE_SERVERS === "1";
  let state;
  if (process.env.E2E_SKIP_RESET === "1" || reuse) {
    state = loadRunState();
  } else {
    state = newRunState();
    saveRunState(state);
    const reset = spawnSync(process.execPath, ["--import", "tsx", resolve(E2E_DIR, "src/reset-cli.ts")], {
      cwd: E2E_DIR,
      env: { ...process.env, E2E_REUSE_STATE: "1" },
      stdio: "inherit",
    });
    if (reset.status !== 0) throw new Error("Reset database E2E gagal (lihat keluaran di atas).");
  }
  // Env untuk worker Playwright (spec & helper membaca password dari state.json / env ini)
  process.env.E2E_PASSWORD = state.password;
  if (!reuse) {
    await startServers(state, { skipBuild: process.env.E2E_SKIP_BUILD === "1", webMode: process.env.E2E_WEB_MODE === "dev" ? "dev" : "preview" });
  }
  return async () => {
    if (!reuse) stopServers();
  };
}
