/**
 * Worker OMVI ERP. Saat ini: antrean WhatsApp (message_outbox) dikirim lewat WAHA dengan jeda acak,
 * batas harian, dan percobaan ulang. Jalankan satu instance saja (jeda antar pesan dihitung per proses).
 *
 *   corepack pnpm --filter @omvi/worker dev     # development (ikut "corepack pnpm dev")
 *   corepack pnpm --filter @omvi/worker build   # bundel produksi -> dist/index.mjs (tools/bundle.mjs)
 *   corepack pnpm --filter @omvi/worker start   # produksi (node dist/index.mjs; di Docker: service "worker")
 */
import { createDb } from "@omvi/db";
import { createWahaClient, wahaConfigFromEnv } from "@omvi/waha";
import { loadWorkerEnv } from "./env";
import { createHeartbeat } from "./heartbeat";
import { createOutboxProcessor, describeTick } from "./outbox";
import { startOutboxRunner } from "./queue";
import { redisConnection } from "./redis";

const env = loadWorkerEnv();
const { db, pool } = createDb({ url: env.DATABASE_URL, max: 3, applicationName: "omvi-worker" });

const waha = wahaConfigFromEnv(process.env);
if (!waha.configured) console.warn(`[wa] WAHA belum dikonfigurasi (${waha.reason}); pesan otomatis akan ditahan.`);

const processor = createOutboxProcessor({
  db,
  waha: waha.configured ? createWahaClient(waha.config) : null,
  wahaProblem: waha.configured ? undefined : waha.reason,
  // Harus lebih lama dari batas waktu permintaan WAHA supaya kiriman yang masih berjalan tidak dianggap basi.
  staleSendingMs: Math.max(2 * 60_000, (waha.configured ? waha.config.timeoutMs : 0) * 3),
});

// Health check container (mode file heartbeat): diperbarui setiap kali loop antrean menjalankan tick
const heartbeat = createHeartbeat(env.HEALTHCHECK_FILE);

const runner = await startOutboxRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  tickMs: env.WORKER_TICK_MS,
  tick: async () => {
    heartbeat.beat();
    const result = await processor.tick();
    const line = describeTick(result);
    if (line) console.log(line);
    return result;
  },
  onError: (e) => console.error("[wa] Tick antrean WhatsApp gagal:", e),
});
heartbeat.beat();
console.log(`OMVI worker berjalan: antrean WhatsApp dicek setiap ${env.WORKER_TICK_MS} ms (${env.NODE_ENV})`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} diterima, menghentikan worker...`);
  setTimeout(() => process.exit(1), 30_000).unref();
  try {
    await runner.close();
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
