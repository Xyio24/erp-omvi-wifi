/**
 * Poller NOC OMVI ERP: status & redaman ONU dari OLT ZTE (SNMP v2c) dan sesi PPPoE & traffic dari
 * MikroTik (RouterOS API), disimpan ke TimescaleDB (onu_state_samples, onu_optical,
 * traffic_samples) dan status perangkat ke Valkey. NONAKTIF secara bawaan: aktifkan lewat
 * Pengaturan > NOC. Hanya membaca perangkat, tidak pernah mengubah konfigurasinya.
 * Jalankan satu instance saja (patokan counter traffic & backoff disimpan per proses).
 *
 *   corepack pnpm --filter @omvi/poller dev        # development (ikut "corepack pnpm dev")
 *   corepack pnpm --filter @omvi/poller build      # bundel produksi -> dist/index.mjs (tools/bundle.mjs)
 *   corepack pnpm --filter @omvi/poller start      # produksi (node dist/index.mjs; di Docker: service "poller")
 *   corepack pnpm --filter @omvi/poller poll-once [--olt <nama|id>] [--router <nama|id>] [--write]
 *                                                  # diagnosa: poll sekali perangkat terdaftar (bawaan: tanpa simpan)
 */
import { once } from "node:events";
import { parseArgs } from "node:util";
import { createDb, createSecretBox } from "@omvi/db";
import { Redis } from "ioredis";
import { loadPollerEnv } from "./env";
import { createHeartbeat } from "./heartbeat";
import { createLogger, SecretRedactor } from "./log";
import { pollOnce } from "./once";
import { attachLiveTrafficHandler, LiveTrafficHandler } from "./live";
import { readRouter, readRouterUser } from "./router";
import { PollerService } from "./service";
import { createNetSnmpClient } from "./snmp/session";
import { createValkeyStore, MemoryNocStore } from "./store";

// pnpm meneruskan "--" apa adanya pada sebagian versi
const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    once: { type: "boolean", default: false },
    write: { type: "boolean", default: false },
    olt: { type: "string" },
    router: { type: "string" },
  },
});

const env = loadPollerEnv();
const redactor = new SecretRedactor();
const log = createLogger({ redactor, base: { app: "poller" }, level: env.NODE_ENV === "production" ? "info" : "debug" });
const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const { db, pool } = createDb({ url: env.DATABASE_URL, max: 3, applicationName: "omvi-poller" });

/**
 * Koneksi Valkey tanpa antrean offline: bila Valkey mati perintah gagal cepat (dicatat) dan polling
 * tetap jalan. Tunggu sebentar sampai siap supaya tulisan pertama tidak langsung gagal.
 */
async function connectValkey(): Promise<Redis> {
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 5000 });
  let warned = false;
  redis.on("error", (error) => {
    if (warned) return;
    warned = true;
    log.warn("Valkey tidak bisa dihubungi; status perangkat NOC tidak diperbarui", { error });
  });
  redis.on("ready", () => (warned = false));
  await Promise.race([once(redis, "ready"), new Promise((resolve) => setTimeout(resolve, 5000).unref())]).catch(() => {});
  return redis;
}

if (args.once) {
  // Mode diagnosa: hanya perangkat terdaftar, tanpa menyimpan kecuali --write
  const redis = args.write ? await connectValkey() : undefined;
  let code = 1;
  try {
    const result = await pollOnce({
      db,
      box,
      redactor,
      ctx: { snmpFactory: createNetSnmpClient, routerReader: readRouter },
      store: redis ? createValkeyStore(redis, env.NOC_KEY_PREFIX, log) : new MemoryNocStore(),
      write: args.write,
      ...(args.olt !== undefined ? { oltFilter: args.olt } : {}),
      ...(args.router !== undefined ? { routerFilter: args.router } : {}),
      print: (line) => console.log(redactor.redact(line)),
    });
    code = result.ok ? 0 : 1;
  } catch (error) {
    console.error(`Poll sekali gagal: ${redactor.redact(error instanceof Error ? error.message : String(error))}`);
  } finally {
    redis?.disconnect();
    await pool.end();
  }
  process.exit(code);
}

const redis = await connectValkey();
const heartbeat = createHeartbeat(env.HEALTHCHECK_FILE);
const service = new PollerService({
  db,
  box,
  store: createValkeyStore(redis, env.NOC_KEY_PREFIX, log),
  log,
  redactor,
  onBeat: () => heartbeat.beat(),
});
service.start();
heartbeat.beat();

// Traffic live on-demand: API meminta lewat Valkey pub/sub, poller membaca satu pelanggan dari router
const liveSubscriber = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, connectTimeout: 5000 });
liveSubscriber.on("error", () => {});
const stopLive = await attachLiveTrafficHandler(
  new LiveTrafficHandler({
    db,
    redactor,
    log,
    keyPrefix: env.NOC_KEY_PREFIX,
    getSettings: () => service.currentSettings(),
    getInventory: () => service.currentInventory(),
    readUser: readRouterUser,
    publish: (channel, message) => redis.publish(channel, message),
  }),
  liveSubscriber,
  log,
);
log.info(`OMVI poller NOC berjalan (${env.NODE_ENV}); status aktif/nonaktif dibaca dari Pengaturan > NOC`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  log.info(`${signal} diterima, menghentikan poller...`);
  setTimeout(() => process.exit(1), 30_000).unref();
  try {
    await service.stop(25_000);
    await stopLive();
    liveSubscriber.disconnect();
    redis.disconnect();
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
