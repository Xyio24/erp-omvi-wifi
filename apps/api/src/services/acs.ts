/**
 * Antrean aksi GenieACS (TR-069). SATU-SATUNYA cara modul lain meminta pekerjaan ACS: API membuat baris
 * acs_action_runs ("queued"; password WiFi baru hanya tersimpan terenkripsi di baris itu), lalu memasukkan job
 * {runId} ke antrean BullMQ "acs-actions". apps/worker yang berbicara dengan NBI GenieACS (tugas tulis dry-run
 * sampai pemilik menyalakan liveWrites) dan mengisi hasilnya.
 *
 * Panggil enqueueAcsRun SETELAH transaksi yang membuat baris run di-commit. Di tes (NODE_ENV=test) job hanya
 * dicatat di memori: tes tidak pernah menyentuh antrean Valkey development.
 */
import { ACS_ACTIONS_QUEUE, ACS_CREDENTIALS_KEY, ACS_SYNC_STATE_KEY, ACS_JOB_ATTEMPTS, DEFAULT_GENIEACS_SETTINGS, resolveAcsMode, type AcsAction, type AcsJobData } from "@omvi/core";
import { eq, acsActionRuns, settings, type DbOrTx } from "@omvi/db";
import { Queue, type JobsOptions } from "bullmq";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { env } from "../env";
import type { AuditActor } from "../lib/audit";
import { createSecretBox } from "../lib/secrets";
import { getSettingOrDefault } from "../routes/settings";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);


export async function loadAcsSettings() {
  return getSettingOrDefault("genieacs", DEFAULT_GENIEACS_SETTINGS);
}

export async function hasAcsCredentials(tx: DbOrTx = db): Promise<boolean> {
  const [row] = await tx.select().from(settings).where(eq(settings.key, ACS_CREDENTIALS_KEY));
  const v = row?.value as { usernameEnc?: string | null; passwordEnc?: string | null } | undefined;
  return Boolean(v?.usernameEnc);
}

export async function loadAcsSyncState(): Promise<{ lastSyncAt: string | null; lastStatus: string | null; lastError: string | null; deviceCount: number | null }> {
  const [row] = await db.select().from(settings).where(eq(settings.key, ACS_SYNC_STATE_KEY));
  const v = (row?.value ?? {}) as Record<string, unknown>;
  return {
    lastSyncAt: typeof v.lastSyncAt === "string" ? v.lastSyncAt : null,
    lastStatus: typeof v.lastStatus === "string" ? v.lastStatus : null,
    lastError: typeof v.lastError === "string" ? v.lastError : null,
    deviceCount: typeof v.deviceCount === "number" ? v.deviceCount : null,
  };
}

/** Pastikan integrasi menyala sebelum aksi dimasukkan ke antrean; mengembalikan mode yang akan berlaku. */
export async function requireAcsMode(action: AcsAction) {
  const settingsValue = await loadAcsSettings();
  const decision = resolveAcsMode(settingsValue, action);
  if (!decision.allowed) throw new HTTPException(409, { message: decision.reason });
  return { settings: settingsValue, mode: decision.mode, reason: decision.reason };
}

export function acsJobOptions(): JobsOptions {
  return {
    attempts: ACS_JOB_ATTEMPTS,
    removeOnComplete: { age: 7 * 86_400, count: 2_000 },
    removeOnFail: { age: 30 * 86_400, count: 2_000 },
  };
}

export interface CreateAcsRunInput {
  action: AcsAction;
  deviceId?: string | null;
  subscriptionId?: string | null;
  /** Parameter TANPA rahasia. */
  params: Record<string, unknown>;
  /** Rahasia (mis. password WiFi baru); disimpan terenkripsi dan dikosongkan setelah job selesai. */
  secret?: Record<string, unknown>;
  actor: AuditActor;
}

/** Buat baris run "queued" (di transaksi pemanggil). */
export async function createAcsRun(tx: DbOrTx, input: CreateAcsRunInput) {
  const [run] = await tx
    .insert(acsActionRuns)
    .values({
      action: input.action,
      deviceId: input.deviceId ?? null,
      subscriptionId: input.subscriptionId ?? null,
      params: input.params,
      secretPayloadEnc: input.secret ? box.encrypt(JSON.stringify(input.secret)) : null,
      actorUserId: input.actor.userId,
      actorLabel: input.actor.label,
    })
    .returning();
  return run!;
}

/**
 * Masukkan job ke antrean. Mengembalikan true bila masuk. Tidak melempar error: kegagalan antrean (mis. Valkey mati)
 * dicatat di baris run sebagai "failed".
 */
export async function enqueueAcsRun(runId: string): Promise<boolean> {
  try {
    await getTransport().add({ runId }, acsJobOptions());
    return true;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[acs] Gagal memasukkan aksi ACS ke antrean:", message);
    try {
      await db
        .update(acsActionRuns)
        .set({
          status: "failed",
          error: `Gagal memasukkan aksi ke antrean ACS (perangkat tidak diubah): ${message}`.slice(0, 1000),
          secretPayloadEnc: null,
          finishedAt: new Date(),
        })
        .where(eq(acsActionRuns.id, runId));
    } catch (inner) {
      console.error("[acs] Gagal mencatat kegagalan antrean:", inner instanceof Error ? inner.message : inner);
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Transport antrean (BullMQ di Valkey; memori untuk tes)
// ---------------------------------------------------------------------------

export interface AcsJobTransport {
  add(data: AcsJobData, options: JobsOptions): Promise<void>;
  close(): Promise<void>;
}

export function createBullmqAcsTransport(opts: { url: string; prefix: string; queueName?: string; timeoutMs?: number }): AcsJobTransport & { queue: Queue } {
  const queue = new Queue(opts.queueName ?? ACS_ACTIONS_QUEUE, {
    connection: { url: opts.url, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 3_000 },
    prefix: opts.prefix,
  });
  queue.on("error", (e) => console.error("[acs] Koneksi antrean bermasalah:", e.message));
  const timeoutMs = opts.timeoutMs ?? 5_000;
  return {
    queue,
    async add(data, options) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Valkey tidak membalas dalam ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        await Promise.race([queue.add("acs-action", data, options), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => queue.close(),
  };
}

export interface MemoryAcsTransport extends AcsJobTransport {
  readonly jobs: { data: AcsJobData; options: JobsOptions }[];
  failWith: string | null;
}

export function createMemoryAcsTransport(): MemoryAcsTransport {
  const transport: MemoryAcsTransport = {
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

let transport: AcsJobTransport | null = null;

function getTransport(): AcsJobTransport {
  transport ??= env.NODE_ENV === "test" ? createMemoryAcsTransport() : createBullmqAcsTransport({ url: env.REDIS_URL, prefix: env.WORKER_QUEUE_PREFIX });
  return transport;
}

/** Ganti transport (tes). Mengembalikan transport sebelumnya. */
export function setAcsJobTransport(next: AcsJobTransport | null): AcsJobTransport | null {
  const previous = transport;
  transport = next;
  return previous;
}

export function memoryAcsTransport(): MemoryAcsTransport {
  const t = getTransport() as Partial<MemoryAcsTransport>;
  if (!t.jobs) throw new Error("Transport antrean ACS bukan memori");
  return t as MemoryAcsTransport;
}

export async function closeAcsJobTransport(): Promise<void> {
  const t = transport;
  transport = null;
  await t?.close();
}
