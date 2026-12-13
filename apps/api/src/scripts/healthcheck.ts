/**
 * Health check container: `node dist/healthcheck.mjs` (exit 0 = sehat, 1 = tidak sehat).
 * Sengaja tidak mengimpor ../env supaya ringan dan tidak butuh seluruh konfigurasi API.
 * Mode & variabelnya dijelaskan di ../lib/healthcheck.ts.
 */
import { healthTarget, runHealthCheck } from "../lib/healthcheck";

const result = await runHealthCheck(healthTarget(process.env));
if (!result.ok) console.error(`Tidak sehat: ${result.detail}`);
process.exit(result.ok ? 0 : 1);
