/**
 * Antrean "network-actions" di BullMQ/Valkey: percobaan ulang dengan backoff untuk error koneksi.
 * Memakai prefix & nama antrean unik lalu menghapus semua kuncinya (Valkey dipakai bersama).
 * Di CI wajib jalan; di lokal dilewati bila Valkey tidak aktif.
 */
import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NetworkActionOutcome, NetworkAttempt } from "../src/network-actions";
import { startNetworkActionRunner } from "../src/network-queue";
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

let redis: Redis;
beforeAll(() => {
  if (reachable) redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
});
afterAll(() => redis?.disconnect());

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

async function waitFor(check: () => boolean, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Waktu tunggu habis");
}

const outcome = (over: Partial<NetworkActionOutcome>): NetworkActionOutcome => ({
  result: "ok",
  detail: "",
  commands: [],
  changes: [],
  verified: false,
  routerName: null,
  retry: false,
  ...over,
});

describe.skipIf(!reachable)("antrean network-actions (BullMQ di Valkey)", () => {
  it("error koneksi dicoba ulang dengan backoff sampai berhasil; job yang sudah selesai tidak diulang", async () => {
    const prefix = "omvi-uji";
    const queueName = `net-uji-${randomUUID()}`;
    const attempts: NetworkAttempt[] = [];
    const errors: unknown[] = [];
    const runner = await startNetworkActionRunner({
      connection: redisConnection(REDIS_URL),
      prefix,
      queueName,
      process: async (_data, attempt) => {
        attempts.push(attempt);
        return outcome(attempt.attempt < 3 ? { result: "failed", retry: true, detail: "router tidak terjangkau" } : { result: "ok" });
      },
      onError: (e) => errors.push(e),
    });
    const queue = new Queue(queueName, { connection: redisConnection(REDIS_URL), prefix });
    try {
      await queue.add("isolate", { action: "isolate", subscriptionId: randomUUID(), reason: "manual" }, { attempts: 3, backoff: { type: "exponential", delay: 50 } });
      await waitFor(() => attempts.length >= 3, 15_000);
      await new Promise((r) => setTimeout(r, 300));
      expect(attempts).toEqual([
        { attempt: 1, maxAttempts: 3 },
        { attempt: 2, maxAttempts: 3 },
        { attempt: 3, maxAttempts: 3 },
      ]);
      expect(errors).toEqual([]); // percobaan ulang bukan error worker
      const counts = await queue.getJobCounts("completed", "failed", "waiting", "delayed", "active");
      expect(counts).toMatchObject({ completed: 1, failed: 0, waiting: 0, delayed: 0, active: 0 });
    } finally {
      await runner.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await deleteKeys(`${prefix}:${queueName}:*`);
    }
  });

  it("hasil gagal non-sementara tidak dicoba ulang", async () => {
    const prefix = "omvi-uji";
    const queueName = `net-uji-${randomUUID()}`;
    let calls = 0;
    const runner = await startNetworkActionRunner({
      connection: redisConnection(REDIS_URL),
      prefix,
      queueName,
      process: async () => {
        calls += 1;
        return outcome({ result: "failed", retry: false, detail: "login ditolak" });
      },
    });
    const queue = new Queue(queueName, { connection: redisConnection(REDIS_URL), prefix });
    try {
      await queue.add("isolate", { action: "isolate", subscriptionId: randomUUID(), reason: "manual" }, { attempts: 5, backoff: { type: "exponential", delay: 50 } });
      await waitFor(() => calls >= 1, 10_000);
      await new Promise((r) => setTimeout(r, 400));
      expect(calls).toBe(1);
    } finally {
      await runner.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await deleteKeys(`${prefix}:${queueName}:*`);
    }
    expect(await deleteKeys(`${prefix}:${queueName}:*`)).toEqual([]);
  });
});
