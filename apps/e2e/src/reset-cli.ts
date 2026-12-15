/**
 * CLI reset database E2E:  corepack pnpm --filter @omvi/e2e reset
 * Membuat state run baru (rahasia acak), menghapus & membuat ulang database *_e2e, lalu mengisi fixture.
 * Dipanggil juga oleh global setup Playwright. Mencetak password akun uji agar bisa login manual ke server E2E.
 */
import { loadRunState, newRunState, saveRunState } from "./env";
import { resetAll } from "./reset";

const state = process.env.E2E_REUSE_STATE ? loadRunState() : newRunState();
if (!process.env.E2E_REUSE_STATE) saveRunState(state);
const started = Date.now();
await resetAll(state);
console.log(`[e2e] Database ${new URL(state.databaseUrl).pathname.slice(1)} direset dalam ${((Date.now() - started) / 1000).toFixed(1)} dtk.`);
if (process.stdout.isTTY) console.log(`[e2e] Akun uji: *@test.local (owner, superadmin, admin, kasir, noc, teknisi, teknisi2, sales); password sementara: ${state.password}`);
process.exit(0);
