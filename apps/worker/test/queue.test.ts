/**
 * Penjadwal BullMQ terhadap Valkey lokal (REDIS_URL). Memakai prefix & nama antrean unik per tes
 * lalu menghapus semua kuncinya, karena Valkey dipakai bersama. Di CI (env CI) tes ini wajib jalan;
 * di lokal dilewati bila Valkey tidak aktif.
 */
import { randomUUID } from "node:crypto";
import { createDb, eq } from "@omvi/db";
import { messageOutbox, settings } from "@omvi/db/schema";
import { createWahaClient } from "@omvi/waha";
import { startFakeWaha, type FakeWaha } from "@omvi/waha/testing";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOutboxProcessor } from "../src/outbox";
import { OUTBOX_SCHEDULER_ID, startOutboxRunner } from "../src/queue";
import { redisConnection } from "../src/redis";

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

async function redisReachable(): Promise<boolean> {
  const probe = new Redis(REDIS_URL, { lazyConnect: true, connectTimeout: 1500, maxRetriesPerRequest: 0, retryStrategy: () => null });
  probe.on("error", () => {});
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const reachable = await redisReachable();
if (!reachable && process.env.CI) throw new Error(`Valkey tidak bisa dihubungi di CI (${new URL(REDIS_URL).host})`);

const { db, pool } = createDb({ max: 3, applicationName: "omvi-worker-queue-test" });
let waha: FakeWaha;
let redis: Redis;

beforeAll(async () => {
  waha = await startFakeWaha();
  if (reachable) redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
});
afterAll(async () => {
  await waha.close();
  redis?.disconnect();
  await pool.end();
});

/** Hapus semua kunci milik antrean uji (SCAN, bukan KEYS, supaya aman di Valkey bersama). */
async function deleteKeys(pattern: string): Promise<string[]> {
  const found: string[] = [];
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 200);
    cursor = next;
    found.push(...keys);
  } while (cursor !== "0");
  if (found.length) await redis.del(...found);
  return found;
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Waktu tunggu habis");
}

describe.skipIf(!reachable)("BullMQ di Valkey", () => {
  it("job terjadwal memproses antrean: pesan terkirim sekali, lalu berhenti bersih", async () => {
    await db.delete(messageOutbox);
    await db
      .update(settings)
      .set({ value: { autoEnabled: true, minDelaySec: 0, maxDelaySec: 0, dailyLimit: 200 } })
      .where(eq(settings.key, "whatsapp"));
    const [m] = await db
      .insert(messageOutbox)
      .values({ channel: "waha", status: "queued", toChatId: "6281200000002@c.us", body: "Halo Pelanggan Contoh (uji antrean)" })
      .returning();

    const processor = createOutboxProcessor({
      db,
      waha: createWahaClient({ baseUrl: waha.url, apiKey: waha.apiKey, session: waha.session, timeoutMs: 2000 }),
      random: () => 0,
    });
    const prefix = "omvi-uji";
    const queueName = `wa-uji-${randomUUID()}`;
    let ticks = 0;
    const errors: unknown[] = [];
    const runner = await startOutboxRunner({
      connection: redisConnection(REDIS_URL),
      prefix,
      queueName,
      tickMs: 200,
      tick: async () => {
        ticks += 1;
        return processor.tick();
      },
      onError: (e) => errors.push(e),
    });

    try {
      await waitFor(async () => {
        const [row] = await db.select({ status: messageOutbox.status }).from(messageOutbox).where(eq(messageOutbox.id, m!.id));
        return row?.status === "sent";
      }, 15_000);
      // Beberapa tick lagi tidak mengirim ulang
      const after = ticks;
      await waitFor(async () => ticks >= after + 3, 10_000);
      expect(waha.sent).toHaveLength(1);
      expect(errors).toEqual([]);
      expect((await runner.queue.getJobSchedulers()).map((s) => s.key)).toContain(OUTBOX_SCHEDULER_ID);
    } finally {
      await runner.worker.close();
      await runner.queue.removeJobScheduler(OUTBOX_SCHEDULER_ID);
      await runner.queue.obliterate({ force: true });
      await runner.queue.close();
      await deleteKeys(`${prefix}:${queueName}:*`);
    }
    expect(await deleteKeys(`${prefix}:${queueName}:*`)).toEqual([]);
  });
});
