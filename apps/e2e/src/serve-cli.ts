/**
 * Menyalakan server E2E (API 3211, worker, web 5211) dan membiarkannya berjalan, supaya spec bisa diulang cepat:
 *
 *   corepack pnpm --filter @omvi/e2e serve            # reset DB + fixture, bangun web, jalankan server (Ctrl+C untuk berhenti)
 *   E2E_REUSE_SERVERS=1 corepack pnpm --filter @omvi/e2e e2e tests/02-psb.spec.ts
 *   corepack pnpm --filter @omvi/e2e down             # hentikan sisa server E2E
 *
 * Variabel: E2E_SKIP_RESET=1, E2E_SKIP_BUILD=1, E2E_WEB_MODE=dev.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { E2E_DIR, loadRunState, newRunState, saveRunState } from "./env";
import { killLeftovers, startServers, stopServers } from "./servers";

if (process.argv[2] === "down") {
  killLeftovers();
  console.log("[e2e] Server E2E dihentikan.");
  process.exit(0);
}

let state;
if (process.env.E2E_SKIP_RESET === "1") state = loadRunState();
else {
  state = newRunState();
  saveRunState(state);
  const reset = spawnSync(process.execPath, ["--import", "tsx", resolve(E2E_DIR, "src/reset-cli.ts")], { cwd: E2E_DIR, env: { ...process.env, E2E_REUSE_STATE: "1" }, stdio: "inherit" });
  if (reset.status !== 0) process.exit(reset.status ?? 1);
}
await startServers(state, { skipBuild: process.env.E2E_SKIP_BUILD === "1", webMode: process.env.E2E_WEB_MODE === "dev" ? "dev" : "preview" });
console.log(`[e2e] Server siap: web http://127.0.0.1:${process.env.E2E_WEB_PORT ?? 5211}, API http://127.0.0.1:${process.env.E2E_API_PORT ?? 3211}. Password akun uji: ${state.password}`);
const stop = () => {
  stopServers();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
