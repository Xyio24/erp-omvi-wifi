import type { ConnectionOptions } from "bullmq";

/**
 * Opsi koneksi BullMQ dari REDIS_URL (Valkey). BullMQ membuat koneksi ioredis sendiri;
 * maxRetriesPerRequest null wajib untuk koneksi blocking milik Worker.
 */
export function redisConnection(url: string): ConnectionOptions {
  return { url, maxRetriesPerRequest: null };
}
