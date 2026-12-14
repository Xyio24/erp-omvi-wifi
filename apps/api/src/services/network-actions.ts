/**
 * Antrean aksi jaringan (MikroTik). SATU-SATUNYA cara modul lain (kasir, isolir otomatis, work order,
 * profil pelanggan) meminta perubahan di router. API hanya memasukkan job BullMQ ke antrean
 * "network-actions" di Valkey; apps/worker yang menjalankannya ke router (dry-run sampai pemilik
 * mematikannya di Pengaturan MikroTik), mencoba ulang saat koneksi gagal, lalu mencatat hasilnya:
 * isolate/restore ke riwayat isolir (isolation_events), aksi lain ke audit log.
 *
 * Kapan memanggil apa (panggil SETELAH transaksi yang mengubah status/data di-commit: worker membaca
 * data terbaru dari database dan melewati job yang sudah tidak sesuai, mis. isolir yang keduluan
 * pembayaran):
 *
 *   isolate         status menjadi isolated: isolir otomatis telat bayar (reason "overdue") atau
 *                   manual (reason "manual"). Router: profil isolir + putus sesi.
 *   restore         status kembali active: pembayaran di kasir (reason "payment") atau buka isolir
 *                   manual. Router: profil paket + putus sesi.
 *   sync_secret     buat/perbarui secret PPPoE (nama = username PPPoE, password, profil sesuai status,
 *                   service pppoe, comment = penanda "omvi:<ID pelanggan>"). Hanya secret bertanda ERP
 *                   yang diubah; secret lama harus diadopsi dulu (Rekonsiliasi MikroTik). Dipicu oleh:
 *                   - aktivasi layanan (PSB selesai / menunggu pasang -> aktif)  [modul work order]
 *                   - ganti paket                    [sudah dipanggil PATCH /api/subscriptions/:id]
 *                   - ganti password PPPoE           [sudah dipanggil PUT /api/subscriptions/:id/pppoe-password,
 *                     lewat enqueueNetworkJob dengan syncPassword: true]
 *                   - pindah / relokasi layanan ke router atau area lain  [modul work order relokasi]
 *                   - layanan ditangguhkan -> aktif kembali (secret diaktifkan lagi)
 *   disable_secret  layanan berhenti (terminated) atau ditangguhkan (suspended). Router: secret
 *                   dinonaktifkan + putus sesi.
 *
 * Di tes (NODE_ENV=test) job hanya dicatat di memori: tes tidak pernah menyentuh antrean Valkey
 * yang dipakai worker development.
 */
import { NETWORK_ACTIONS_QUEUE, NETWORK_JOB_ACTIONS, NETWORK_ACTION_REASONS, type NetworkJobAction, type NetworkJobData } from "@omvi/core";
import { auditLogs, eq, isolationEvents, user as userTable } from "@omvi/db";
import { Queue, type JobsOptions } from "bullmq";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";

export type NetworkAction = "isolate" | "restore" | "sync_secret" | "disable_secret";

export interface NetworkActionRequest {
  action: NetworkAction;
  subscriptionId: string;
  reason: "overdue" | "payment" | "manual";
  actorUserId?: string | null;
}

/** Kontrak publik: masukkan aksi ke antrean. Tidak pernah melempar error (kegagalan dicatat). */
export async function enqueueNetworkAction(req: NetworkActionRequest): Promise<void> {
  await enqueueNetworkJob(req);
}

/** Percobaan ulang saat router tidak terjangkau: 30 dtk, 1, 2, 4 menit (total 5 percobaan). */
export const NETWORK_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: { age: 7 * 86_400, count: 2_000 },
  removeOnFail: { age: 30 * 86_400, count: 2_000 },
};

const JobRequest = z.object({
  action: z.enum(NETWORK_JOB_ACTIONS),
  subscriptionId: z.uuid(),
  reason: z.enum(NETWORK_ACTION_REASONS),
  actorUserId: z.string().min(1).max(100).nullish(),
  syncPassword: z.boolean().optional(),
  rotationId: z.uuid().optional(),
});

export interface NetworkJobRequest {
  action: NetworkJobAction;
  subscriptionId: string;
  reason: "overdue" | "payment" | "manual";
  actorUserId?: string | null;
  /**
   * Hanya sync_secret: tulis juga password PPPoE ERP ke secret yang sudah ada di router (ganti
   * password PPPoE). Tanpa ini sinkron hanya menyamakan profil/status, supaya ganti paket tidak
   * menimpa password lama yang masih dipakai modem pelanggan.
   */
  syncPassword?: boolean;
  /** Hanya sync_secret: langkah router rotasi password PPPoE (pppoe_rotations.id); lihat NetworkJobData.rotationId. */
  rotationId?: string;
}

/**
 * Seperti enqueueNetworkAction, juga untuk aksi internal "kick_session" (putus sesi dari profil).
 * Mengembalikan true bila job masuk antrean. Tidak pernah melempar error.
 */
export async function enqueueNetworkJob(req: NetworkJobRequest): Promise<boolean> {
  const parsed = JobRequest.safeParse(req);
  if (!parsed.success) {
    console.error("[jaringan] Permintaan aksi jaringan tidak valid:", parsed.error.issues.map((i) => i.message).join("; "));
    return false;
  }
  const data: NetworkJobData = {
    action: parsed.data.action,
    subscriptionId: parsed.data.subscriptionId,
    reason: parsed.data.reason,
    actorUserId: parsed.data.actorUserId ?? null,
    requestedAt: new Date().toISOString(),
    ...(parsed.data.syncPassword ? { syncPassword: true } : {}),
    ...(parsed.data.rotationId ? { rotationId: parsed.data.rotationId } : {}),
  };
  try {
    await getTransport().add(data);
    return true;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[jaringan] Gagal memasukkan aksi ${data.action} ke antrean:`, message);
    await recordEnqueueFailure(data, message);
    return false;
  }
}

/** Kegagalan antrean (mis. Valkey mati) dicatat supaya terlihat di riwayat pelanggan. */
async function recordEnqueueFailure(data: NetworkJobData, message: string): Promise<void> {
  const detail = `Gagal memasukkan aksi ke antrean jaringan (router tidak diubah): ${message}`.slice(0, 1000);
  try {
    const actor = data.actorUserId
      ? (await db.select({ id: userTable.id, name: userTable.name }).from(userTable).where(eq(userTable.id, data.actorUserId)))[0]
      : undefined;
    if (data.action === "isolate" || data.action === "restore") {
      await db.insert(isolationEvents).values({
        subscriptionId: data.subscriptionId,
        action: data.action,
        reason: data.reason,
        result: "failed",
        detail,
        actorUserId: actor?.id ?? null,
      });
    } else {
      await db.insert(auditLogs).values({
        actorUserId: actor?.id ?? null,
        actorLabel: actor?.name ?? "Sistem",
        action: `network.${data.action}`,
        entityType: "subscription",
        entityId: data.subscriptionId,
        after: { result: "failed", reason: data.reason, detail },
      });
    }
  } catch (e) {
    console.error("[jaringan] Gagal mencatat kegagalan antrean:", e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------------------
// Transport antrean (BullMQ di Valkey; memori untuk tes)
// ---------------------------------------------------------------------------

export interface NetworkJobTransport {
  add(data: NetworkJobData): Promise<void>;
  close(): Promise<void>;
}

export interface BullmqTransportOptions {
  url: string;
  prefix: string;
  queueName?: string;
  /** Batas waktu memasukkan job (ms) supaya request API tidak menggantung saat Valkey mati. */
  timeoutMs?: number;
}

export function createBullmqNetworkTransport(opts: BullmqTransportOptions): NetworkJobTransport & { queue: Queue } {
  const queue = new Queue(opts.queueName ?? NETWORK_ACTIONS_QUEUE, {
    // Produsen: gagal cepat bila Valkey tidak terjangkau (tanpa antrean offline ioredis)
    connection: { url: opts.url, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 3_000 },
    prefix: opts.prefix,
  });
  queue.on("error", (e) => console.error("[jaringan] Koneksi antrean bermasalah:", e.message));
  const timeoutMs = opts.timeoutMs ?? 5_000;
  return {
    queue,
    async add(data) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Valkey tidak membalas dalam ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        await Promise.race([queue.add(data.action, data, NETWORK_JOB_OPTIONS), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => queue.close(),
  };
}

export interface MemoryNetworkTransport extends NetworkJobTransport {
  readonly jobs: NetworkJobData[];
  /** Isi = add() berikutnya gagal dengan pesan ini (uji pencatatan kegagalan). */
  failWith: string | null;
}

export function createMemoryNetworkTransport(): MemoryNetworkTransport {
  const transport: MemoryNetworkTransport = {
    jobs: [],
    failWith: null,
    async add(data) {
      if (transport.failWith) throw new Error(transport.failWith);
      transport.jobs.push(data);
    },
    async close() {},
  };
  return transport;
}

let transport: NetworkJobTransport | null = null;

function getTransport(): NetworkJobTransport {
  transport ??=
    env.NODE_ENV === "test" ? createMemoryNetworkTransport() : createBullmqNetworkTransport({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
  return transport;
}

/** Ganti transport (tes). Mengembalikan transport sebelumnya. */
export function setNetworkJobTransport(next: NetworkJobTransport | null): NetworkJobTransport | null {
  const previous = transport;
  transport = next;
  return previous;
}

/** Tutup koneksi antrean saat API berhenti. */
export async function closeNetworkJobTransport(): Promise<void> {
  const t = transport;
  transport = null;
  await t?.close();
}
