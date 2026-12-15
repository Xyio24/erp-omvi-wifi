/**
 * Job harian retensi Kotak Masuk WhatsApp: hapus pesan pelanggan yang lebih tua dari
 * pengaturan inbox.retentionMonths (bawaan 12 bulan) beserta percakapan yang sudah kosong.
 *
 * Penjadwal BullMQ (zona Asia/Jakarta) menjalankannya tiap malam; saat worker start juga dijalankan
 * sekali (mengejar malam yang terlewat). Aman dijalankan berulang: penghapusan idempoten.
 * Skema pengaturan disamakan dengan apps/api/src/routes/settings.ts (worker tidak mengimpor kode API);
 * nilai yang rusak jatuh ke bawaan.
 */
import { BUSINESS_TIMEZONE, DEFAULT_INBOX_SETTINGS, INBOX_LIMITS, inboxRetentionCutoff } from "@omvi/core";
import { eq, purgeInboxBefore, type Db } from "@omvi/db";
import { settings as settingsTable } from "@omvi/db/schema";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { z } from "zod";

export const INBOX_RETENTION_QUEUE = "inbox-retention";
export const INBOX_RETENTION_SCHEDULER_ID = "inbox-retention-daily";
/** Jam jalan harian (WIB): sepi dari lalu lintas pesan dan job penagihan. */
export const INBOX_RETENTION_CRON = "30 3 * * *";

const RetentionSchema = z.object({ retentionMonths: z.number().int().min(INBOX_LIMITS.retentionMonths[0]).max(INBOX_LIMITS.retentionMonths[1]) });

export async function readRetentionMonths(db: Db): Promise<number> {
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "inbox"));
  const parsed = RetentionSchema.safeParse(row?.value);
  return parsed.success ? parsed.data.retentionMonths : DEFAULT_INBOX_SETTINGS.retentionMonths;
}

export interface InboxRetentionResult {
  cutoff: Date;
  months: number;
  messages: number;
  conversations: number;
  replies: number;
}

export async function runInboxRetention(db: Db, now: Date = new Date()): Promise<InboxRetentionResult> {
  const months = await readRetentionMonths(db);
  const cutoff = inboxRetentionCutoff(now, months);
  const purged = await db.transaction((tx) => purgeInboxBefore(tx, cutoff));
  return { cutoff, months, ...purged };
}

export function describeInboxRetention(r: InboxRetentionResult): string {
  return `[kotak-masuk] Retensi ${r.months} bulan: ${r.messages} pesan, ${r.replies} balasan keluar dan ${r.conversations} percakapan kosong dihapus (sebelum ${r.cutoff.toISOString()})`;
}

export interface InboxRetentionRunner {
  queue: Queue;
  worker: Worker;
  close(): Promise<void>;
}

export async function startInboxRetentionRunner(opts: {
  connection: ConnectionOptions;
  prefix: string;
  db: Db;
  queueName?: string;
  /** Jalankan sekali saat start (bawaan true). */
  runOnStart?: boolean;
  onResult?: (r: InboxRetentionResult) => void;
  onError?: (e: unknown) => void;
}): Promise<InboxRetentionRunner> {
  const name = opts.queueName ?? INBOX_RETENTION_QUEUE;
  const queue = new Queue(name, { connection: opts.connection, prefix: opts.prefix });
  await queue.upsertJobScheduler(
    INBOX_RETENTION_SCHEDULER_ID,
    { pattern: INBOX_RETENTION_CRON, tz: BUSINESS_TIMEZONE },
    { name: "purge", data: { trigger: "schedule" }, opts: { removeOnComplete: { count: 14 }, removeOnFail: { count: 30 } } },
  );
  const worker = new Worker(
    name,
    async () => {
      const r = await runInboxRetention(opts.db);
      opts.onResult?.(r);
      return { messages: r.messages, conversations: r.conversations };
    },
    { connection: opts.connection, prefix: opts.prefix, concurrency: 1 },
  );
  worker.on("failed", (_job, err) => opts.onError?.(err));
  worker.on("error", (err) => opts.onError?.(err));
  await worker.waitUntilReady();
  if (opts.runOnStart ?? true) {
    await queue.add("purge-start", { trigger: "start" }, { removeOnComplete: { count: 5 }, removeOnFail: { count: 10 } });
  }
  return {
    queue,
    worker,
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
