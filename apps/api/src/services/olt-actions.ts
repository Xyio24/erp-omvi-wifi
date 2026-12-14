/**
 * Antrean aksi OLT ZTE. SATU-SATUNYA cara modul lain meminta perubahan/pembacaan di OLT: API membuat baris
 * olt_action_runs ("queued"; perintah asli yang berisi password hanya tersimpan terenkripsi di baris itu),
 * lalu memasukkan job {runId} ke antrean BullMQ "olt-actions". apps/worker menjalankannya (dry-run sampai
 * pemilik mengaktifkan live di Pengaturan + OLT yang bersangkutan) dan mengisi hasilnya.
 *
 * Panggil enqueueOltRun SETELAH transaksi yang membuat baris run di-commit (worker membaca baris itu).
 * Di tes (NODE_ENV=test) job hanya dicatat di memori: tes tidak pernah menyentuh antrean Valkey development.
 */
import {
  OLT_ACTIONS_QUEUE,
  OLT_READ_JOB_ATTEMPTS,
  isOltReadAction,
  type OltAction,
  type OltJobData,
} from "@omvi/core";
import { eq, oltActionRuns, type DbOrTx } from "@omvi/db";
import { Queue, type JobsOptions } from "bullmq";
import { db } from "../db";
import { env } from "../env";
import { createSecretBox } from "../lib/secrets";
import type { AuditActor } from "../lib/audit";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

/** Aksi baca dicoba ulang (error koneksi); aksi tulis TIDAK pernah diulang otomatis. */
export function oltJobOptions(action: OltAction): JobsOptions {
  return {
    attempts: isOltReadAction(action) ? OLT_READ_JOB_ATTEMPTS : 1,
    backoff: { type: "exponential", delay: 10_000 },
    removeOnComplete: { age: 7 * 86_400, count: 2_000 },
    removeOnFail: { age: 30 * 86_400, count: 2_000 },
  };
}

/** Perintah asli (berisi password) + rahasia yang harus disamarkan; terenkripsi di baris run. */
export interface OltSecretPayload {
  commands: string[];
  secrets: string[];
  /** Password PPPoE yang harus terbaca di ONU saat verifikasi (provisioning/rotasi). */
  pppoePassword?: string;
}

export interface CreateOltRunInput {
  action: OltAction;
  oltId: string;
  subscriptionId?: string | null;
  workOrderId?: string | null;
  rotationId?: string | null;
  /** Parameter TANPA rahasia. */
  params: Record<string, unknown>;
  /** Pratinjau perintah yang sudah disamarkan (ditampilkan di riwayat sebelum dijalankan). */
  previewCommands?: string[];
  payload?: OltSecretPayload;
  actor: AuditActor;
}

/** Buat baris run "queued" (di transaksi pemanggil). */
export async function createOltRun(tx: DbOrTx, input: CreateOltRunInput) {
  const [run] = await tx
    .insert(oltActionRuns)
    .values({
      action: input.action,
      oltId: input.oltId,
      subscriptionId: input.subscriptionId ?? null,
      workOrderId: input.workOrderId ?? null,
      rotationId: input.rotationId ?? null,
      params: input.params,
      commands: input.previewCommands ?? [],
      secretPayloadEnc: input.payload ? box.encrypt(JSON.stringify(input.payload)) : null,
      actorUserId: input.actor.userId,
      actorLabel: input.actor.label,
    })
    .returning();
  return run!;
}

/**
 * Masukkan job ke antrean. Mengembalikan true bila masuk. Tidak melempar error: kegagalan antrean (mis. Valkey
 * mati) dicatat di baris run sebagai "failed" supaya terlihat di riwayat.
 */
export async function enqueueOltRun(runId: string, action: OltAction): Promise<boolean> {
  try {
    await getTransport().add({ runId }, oltJobOptions(action));
    return true;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[olt] Gagal memasukkan aksi OLT ke antrean:", message);
    try {
      await db
        .update(oltActionRuns)
        .set({
          status: "failed",
          error: `Gagal memasukkan aksi ke antrean OLT (OLT tidak diubah): ${message}`.slice(0, 1000),
          secretPayloadEnc: null,
          finishedAt: new Date(),
        })
        .where(eq(oltActionRuns.id, runId));
    } catch (inner) {
      console.error("[olt] Gagal mencatat kegagalan antrean:", inner instanceof Error ? inner.message : inner);
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Transport antrean (BullMQ di Valkey; memori untuk tes)
// ---------------------------------------------------------------------------

export interface OltJobTransport {
  add(data: OltJobData, options: JobsOptions): Promise<void>;
  close(): Promise<void>;
}

export function createBullmqOltTransport(opts: { url: string; prefix: string; queueName?: string; timeoutMs?: number }): OltJobTransport & { queue: Queue } {
  const queue = new Queue(opts.queueName ?? OLT_ACTIONS_QUEUE, {
    // Produsen: gagal cepat bila Valkey tidak terjangkau (tanpa antrean offline ioredis)
    connection: { url: opts.url, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 3_000 },
    prefix: opts.prefix,
  });
  queue.on("error", (e) => console.error("[olt] Koneksi antrean bermasalah:", e.message));
  const timeoutMs = opts.timeoutMs ?? 5_000;
  return {
    queue,
    async add(data, options) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Valkey tidak membalas dalam ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        await Promise.race([queue.add("olt-action", data, options), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => queue.close(),
  };
}

export interface MemoryOltTransport extends OltJobTransport {
  readonly jobs: { data: OltJobData; options: JobsOptions }[];
  /** Isi = add() berikutnya gagal dengan pesan ini. */
  failWith: string | null;
}

export function createMemoryOltTransport(): MemoryOltTransport {
  const transport: MemoryOltTransport = {
    jobs: [],
    failWith: null,
    async add(data, options) {
      if (transport.failWith) throw new Error(transport.failWith);
      transport.jobs.push({ data, options });
    },
    async close() {},
  };
  return transport;
}

let transport: OltJobTransport | null = null;

function getTransport(): OltJobTransport {
  transport ??= env.NODE_ENV === "test" ? createMemoryOltTransport() : createBullmqOltTransport({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
  return transport;
}

/** Ganti transport (tes). Mengembalikan transport sebelumnya. */
export function setOltJobTransport(next: OltJobTransport | null): OltJobTransport | null {
  const previous = transport;
  transport = next;
  return previous;
}

/** Transport saat ini bila memori (tes). */
export function memoryOltTransport(): MemoryOltTransport {
  const t = getTransport() as Partial<MemoryOltTransport>;
  if (!t.jobs) throw new Error("Transport antrean OLT bukan memori");
  return t as MemoryOltTransport;
}

export async function closeOltJobTransport(): Promise<void> {
  const t = transport;
  transport = null;
  await t?.close();
}
