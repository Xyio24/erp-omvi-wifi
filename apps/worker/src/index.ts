/**
 * Worker OMVI ERP:
 * - antrean WhatsApp (message_outbox) dikirim lewat WAHA dengan jeda acak, batas harian, dan
 *   percobaan ulang;
 * - antrean aksi jaringan MikroTik ("network-actions": isolir, buka isolir, sinkron/nonaktifkan
 *   secret, putus sesi), dry-run sampai pemilik mematikannya di Pengaturan MikroTik.
 * - job harian penagihan (antrean "billing-jobs", zona Asia/Jakarta): isolir jatuh tempo (hanya mode
 *   otomatis), reminder H-n, dan penghitungan kandidat cabut; riwayatnya di tabel job_runs.
 * - antrean aksi OLT ZTE ("olt-actions": provisioning ONU, reboot/WiFi/hapus ONU, rotasi password PPPoE), dry-run
 *   sampai pemilik mengaktifkan live (pengaturan zte + live per OLT).
 * - penyapu aksi OLT: baris olt_action_runs yang macet di queued/running digagalkan ("hasil tidak pasti" untuk aksi
 *   tulis, tidak pernah dikirim ulang) atau diulang (aksi baca saja).
 * - antrean voucher hotspot ("hotspot-actions": kirim/tarik voucher, baca pemakaian berkala), dry-run sampai pemilik
 *   mengaktifkan live pada router (pengaturan mikrotik + live per router).
 * - antrean aksi GenieACS (TR-069: "acs-actions", sinkron perangkat ONT berkala, reboot/ganti WiFi), mati sampai pemilik
 *   mengaktifkannya di Pengaturan; tugas tulis dry-run sampai liveWrites dinyalakan.
 * - mesin alarm NOC (antrean "alarm-engine", tiap interval poll): korelasi root cause ONU -> ODP -> RK -> PON -> OLT, tiket
 *   otomatis dan notifikasi grup NOC; diam bila poller NOC nonaktif (docs/alarm-noc.md).
 * - retensi Kotak Masuk WhatsApp (antrean "inbox-retention"): hapus pesan pelanggan yang lewat masa simpan, tiap malam 03:30 WIB.
 * - job payment gateway (antrean "payment-gateway-jobs"): kedaluwarsa QR/VA, cek status ke provider (hanya bila kunci
 *   provider sungguhan tersimpan) dan rekonsiliasi harian charge vs pembayaran vs kas.
 * Sesi CLI per OLT dijaga kunci Valkey (olt-lock.ts) sehingga dua instance worker tidak membuka sesi paralel ke OLT.
 * Jeda antar pesan WhatsApp dihitung per proses: untuk pengiriman WhatsApp tetap jalankan satu instance.
 *
 *   corepack pnpm --filter @omvi/worker dev     # development (ikut "corepack pnpm dev")
 *   corepack pnpm --filter @omvi/worker build   # bundel produksi -> dist/index.mjs (tools/bundle.mjs)
 *   corepack pnpm --filter @omvi/worker start   # produksi (node dist/index.mjs; di Docker: service "worker")
 */
import { formatErrorForLog } from "@omvi/core";
import { createDb } from "@omvi/db";
import { Redis } from "ioredis";
import { createWahaClient, wahaConfigFromEnv } from "@omvi/waha";
import { createAlarmEngine, describeAlarmCycle } from "./alarm-engine";
import { createValkeyStatusReader } from "./alarm-data";
import { startAlarmEngineRunner } from "./alarm-queue";
import { loadWorkerEnv } from "./env";
import { startBillingJobsRunner } from "./billing-queue";
import { createAcsActionProcessor, describeAcsOutcome } from "./acs-actions";
import { startAcsActionRunner } from "./acs-queue";
import { createBillingJobsProcessor, describeBillingReports } from "./billing-jobs";
import { createGatewayJobProcessor, describeGatewayReport } from "./gateway-jobs";
import { startGatewayRunner } from "./gateway-queue";
import { createHeartbeat } from "./heartbeat";
import { createHotspotActionProcessor, describeHotspotOutcome } from "./hotspot-actions";
import { startHotspotActionRunner } from "./hotspot-queue";
import { describeInboxRetention, startInboxRetentionRunner } from "./inbox-retention";
import { describeNocReport, startNocReportRunner } from "./noc-report";
import { createNetworkActionProcessor, describeNetworkOutcome } from "./network-actions";
import { startNetworkActionRunner } from "./network-queue";
import { createOltActionProcessor, describeOltOutcome } from "./olt-actions";
import { createValkeyOltLock } from "./olt-lock";
import { createNetworkJobProducer, createOltJobProducer, startOltActionRunner } from "./olt-queue";
import { createOltSweeper, describeSweep, startOltSweeper } from "./olt-sweeper";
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
  onError: (e) => console.error(formatErrorForLog("[wa] Tick antrean WhatsApp gagal:", e)),
});

if (!env.OMVI_ENCRYPTION_KEY) console.warn("[jaringan] OMVI_ENCRYPTION_KEY belum diisi; aksi MikroTik live akan gagal (dry-run tetap jalan).");
const networkProcessor = createNetworkActionProcessor({ db, encryptionKey: env.OMVI_ENCRYPTION_KEY ?? null });
const networkRunner = await startNetworkActionRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  process: async (data, attempt) => {
    heartbeat.beat();
    return networkProcessor.process(data, attempt);
  },
  onOutcome: (data, outcome) => console.log(describeNetworkOutcome(data, outcome)),
  onError: (e) => console.error(formatErrorForLog("[jaringan] Aksi jaringan gagal:", e)),
});

// Satu produsen antrean "network-actions" dipakai bersama oleh job penagihan dan rantai rotasi PPPoE
const networkProducer = createNetworkJobProducer({ connection: redisConnection(env.REDIS_URL), prefix: env.WORKER_QUEUE_PREFIX });
const billingProcessor = createBillingJobsProcessor({
  db,
  enqueueNetwork: (req) => networkProducer.add({ ...req, requestedAt: new Date().toISOString() }),
  waha: waha.configured ? { configured: true } : { configured: false, reason: waha.reason },
  log: (line) => console.warn(line),
});
const billingRunner = await startBillingJobsRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  db,
  process: async (data) => {
    heartbeat.beat();
    const reports = await billingProcessor.run(data as Parameters<typeof billingProcessor.run>[0]);
    console.log(`[penagihan] ${describeBillingReports(reports)}`);
    return reports.map((r) => ({ job: r.job, outcome: r.outcome, counts: r.counts }));
  },
  onError: (e) => console.error(formatErrorForLog("[penagihan] Job harian gagal:", e)),
});

// Aksi OLT ZTE (provisioning, aksi jarak jauh ONU, rotasi PPPoE): dry-run sampai pemilik mengaktifkan live di Pengaturan + OLT
const oltLock = createValkeyOltLock({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
const oltProcessor = createOltActionProcessor({
  db,
  encryptionKey: env.OMVI_ENCRYPTION_KEY ?? null,
  lock: oltLock,
  enqueueNetworkJob: (data) => networkProducer.add(data),
});
const oltRunner = await startOltActionRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  process: async (data, attempt) => {
    heartbeat.beat();
    return oltProcessor.process(data, attempt);
  },
  onOutcome: (data, outcome) => console.log(describeOltOutcome(data, outcome)),
  onError: (e) => console.error(formatErrorForLog("[olt] Aksi OLT gagal:", e)),
});

const oltProducer = createOltJobProducer({ connection: redisConnection(env.REDIS_URL), prefix: env.WORKER_QUEUE_PREFIX });
const oltSweeper = startOltSweeper({
  sweeper: createOltSweeper({ db, enqueueRead: (runId, action) => oltProducer.addRead(runId, action) }),
  onReport: (report) => console.warn(describeSweep(report)),
  onError: (e) => console.error(formatErrorForLog("[olt] Penyapu aksi OLT gagal:", e)),
});

// Voucher hotspot (kirim/tarik/baca pemakaian): dry-run sampai pemilik mematikan dry-run MikroTik dan mengaktifkan live pada router
const hotspotProcessor = createHotspotActionProcessor({ db, encryptionKey: env.OMVI_ENCRYPTION_KEY ?? null });
const hotspotRunner = await startHotspotActionRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  process: async (data, attempt) => {
    heartbeat.beat();
    return hotspotProcessor.process(data, attempt);
  },
  tick: async () => {
    heartbeat.beat();
    return hotspotProcessor.tick();
  },
  onOutcome: (data, outcome) => console.log(describeHotspotOutcome(data, outcome)),
  onError: (e) => console.error(formatErrorForLog("[hotspot] Aksi voucher hotspot gagal:", e)),
});

// GenieACS (TR-069): sinkron perangkat ONT + aksi reboot/WiFi. Integrasi mati bawaan; tidak ada permintaan jaringan sebelum dinyalakan.
const acsProcessor = createAcsActionProcessor({ db, encryptionKey: env.OMVI_ENCRYPTION_KEY ?? null });
const acsRunner = await startAcsActionRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  db,
  process: async (data) => {
    heartbeat.beat();
    return acsProcessor.process(data);
  },
  onOutcome: (data, outcome) => console.log(describeAcsOutcome(data, outcome)),
  onError: (e) => console.error(formatErrorForLog("[acs] Aksi GenieACS gagal:", e)),
});

// Mesin alarm NOC: baca status poll OLT/router dari Valkey (kunci poller), tulis alarm/tiket/pesan ke database
const nocValkey = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2000 });
nocValkey.on("error", () => {});
const alarmEngine = createAlarmEngine({
  db,
  readDeviceStatus: createValkeyStatusReader(nocValkey, env.NOC_KEY_PREFIX),
  waha: waha.configured ? { configured: true } : { configured: false, reason: waha.reason },
  log: (line) => console.warn(line),
});
const alarmRunner = await startAlarmEngineRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  db,
  process: async () => {
    heartbeat.beat();
    const report = await alarmEngine.runCycle();
    const line = describeAlarmCycle(report);
    if (line) console.log(line);
    return report.status;
  },
  onError: (e) => console.error(formatErrorForLog("[alarm] Siklus mesin alarm gagal:", e)),
});

// Retensi Kotak Masuk WhatsApp: hapus pesan pelanggan yang lewat masa simpan (pengaturan inbox) tiap malam
const inboxRetentionRunner = await startInboxRetentionRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  db,
  onResult: (r) => {
    heartbeat.beat();
    console.log(describeInboxRetention(r));
  },
  onError: (e) => console.error(formatErrorForLog("[kotak-masuk] Job retensi gagal:", e)),
});

// Laporan harian kestabilan koneksi ke grup NOC: tiap hari 16.00 WIB, atau manual dari Pengaturan
const nocReportRunner = await startNocReportRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  deps: { db, waha: waha.configured ? { configured: true } : { configured: false, reason: waha.reason } },
  onResult: (o) => {
    heartbeat.beat();
    console.log(describeNocReport(o));
  },
  onError: (e) => console.error(formatErrorForLog("[laporan-noc] Laporan harian gagal:", e)),
});

// Payment gateway (QRIS/VA): kedaluwarsa, cek status (hanya bila kunci provider tersimpan), rekonsiliasi harian
const gatewayProcessor = createGatewayJobProcessor({ db, encryptionKey: env.OMVI_ENCRYPTION_KEY ?? null, log: (line) => console.warn(line) });
const gatewayRunner = await startGatewayRunner({
  connection: redisConnection(env.REDIS_URL),
  prefix: env.WORKER_QUEUE_PREFIX,
  db,
  process: async (data) => {
    heartbeat.beat();
    const report = await gatewayProcessor.run(data);
    const line = describeGatewayReport(report);
    if (line) console.log(`[gateway] ${line}`);
    return report;
  },
  onError: (e) => console.error(formatErrorForLog("[gateway] Job payment gateway gagal:", e)),
});

heartbeat.beat();
console.log(`OMVI worker berjalan: antrean WhatsApp dicek setiap ${env.WORKER_TICK_MS} ms, antrean aksi jaringan, job harian penagihan, aksi OLT (+ penyapu), voucher hotspot, GenieACS, mesin alarm NOC, retensi Kotak Masuk, laporan harian NOC, dan payment gateway aktif (${env.NODE_ENV})`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} diterima, menghentikan worker...`);
  setTimeout(() => process.exit(1), 30_000).unref();
  try {
    await oltSweeper.close();
    await Promise.all([runner.close(), networkRunner.close(), billingRunner.close(), oltRunner.close(), hotspotRunner.close(), acsRunner.close(), alarmRunner.close(), inboxRetentionRunner.close(), nocReportRunner.close(), gatewayRunner.close()]);
    nocValkey.disconnect();
    await Promise.all([networkProducer.close(), oltProducer.close(), oltLock.close()]);
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
