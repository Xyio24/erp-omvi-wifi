/**
 * Produsen antrean "network-actions" untuk job harian: isolir otomatis meminta aksi "isolate" lewat
 * antrean yang sama dengan API (apps/api/src/services/network-actions.ts). Eksekusinya tetap lewat
 * pemroses aksi jaringan worker (dry-run bawaan, verifikasi baca-ulang, isolation_events).
 */
import { NETWORK_ACTIONS_QUEUE, NETWORK_JOB_RETRY_OPTIONS, type NetworkJobData } from "@omvi/core";
import { Queue, type ConnectionOptions } from "bullmq";

export type NetworkEnqueue = (req: Pick<NetworkJobData, "action" | "subscriptionId" | "reason" | "actorUserId">) => Promise<void>;

export interface NetworkEnqueuer {
  enqueue: NetworkEnqueue;
  close(): Promise<void>;
}

export function createNetworkEnqueuer(opts: { connection: ConnectionOptions; prefix: string; queueName?: string }): NetworkEnqueuer {
  const queue = new Queue(opts.queueName ?? NETWORK_ACTIONS_QUEUE, { connection: opts.connection, prefix: opts.prefix });
  queue.on("error", (e) => console.error("[penagihan] Koneksi antrean jaringan bermasalah:", e.message));
  return {
    async enqueue(req) {
      const data: NetworkJobData = { ...req, requestedAt: new Date().toISOString() };
      await queue.add(data.action, data, NETWORK_JOB_RETRY_OPTIONS);
    },
    close: () => queue.close(),
  };
}
