/**
 * Penyapu berkala untuk olt_action_runs yang macet di "queued" atau "running" terlalu lama (job hilang dari Valkey,
 * worker mati di tengah aksi, job stalled yang tidak pernah diambil lagi). Aturan:
 *
 * - Aksi TULIS tidak pernah dikirim ulang. "running" terlalu lama -> gagal dengan "hasil tidak pasti" (perintah
 *   mungkin sudah terkirim ke ONU/OLT; periksa dulu). "queued" terlalu lama -> gagal dengan pesan bahwa aksi tidak
 *   pernah dimulai (pasti belum ada yang dikirim; buat ulang aksinya bila masih perlu).
 * - Aksi BACA (tes koneksi, scan, detail ONU) dicoba ulang: dikembalikan ke "queued" dan job dimasukkan lagi ke
 *   antrean, sampai batas percobaan; sesudahnya gagal.
 * - Rotasi PPPoE terkait mengikuti aturan yang sama dengan pemroses (olt-actions.ts): aksi sempat "running" ->
 *   rotasi "onu_unsure" (ONU mungkin sudah memakai password baru; password baru tetap tersimpan; hanya bisa diulang
 *   dengan password yang sama); aksi tidak pernah dimulai -> rotasi "failed" (pasti belum ada yang berubah).
 * - Aman dijalankan bersamaan oleh beberapa instance worker: setiap perubahan bersyarat pada status dan umur baris
 *   (compare-and-set), sehingga satu baris hanya disapu sekali dan tidak menimpa pemroses yang sedang bekerja.
 */
import { OLT_ACTION_LABELS, isOltReadAction, type OltAction } from "@omvi/core";
import { and, eq, lt, or, type Db } from "@omvi/db";
import { auditLogs, oltActionRuns, pppoeRotations } from "@omvi/db/schema";

/** Keputusan owner #127: antre lebih dari 15 menit atau berjalan tanpa hasil lebih dari 5 menit dianggap macet. */
export const OLT_SWEEP_QUEUED_AFTER_MS = 15 * 60_000;
export const OLT_SWEEP_RUNNING_AFTER_MS = 5 * 60_000;
/** Batas total klaim (percobaan BullMQ + percobaan ulang penyapu) untuk aksi baca. */
export const OLT_SWEEP_MAX_READ_ATTEMPTS = 6;
export const OLT_SWEEP_INTERVAL_MS = 60_000;

export interface OltSweeperOptions {
  db: Db;
  /** Memasukkan lagi job aksi BACA ke antrean "olt-actions". Tanpa ini aksi baca yang macet langsung digagalkan. */
  enqueueRead?: (runId: string, action: OltAction) => Promise<void>;
  queuedAfterMs?: number;
  runningAfterMs?: number;
  maxReadAttempts?: number;
  now?: () => Date;
}

export interface OltSweepReport {
  /** Aksi tulis yang digagalkan (tidak dikirim ulang). */
  failedWrites: string[];
  /** Aksi baca yang dikembalikan ke antrean. */
  retriedReads: string[];
  /** Aksi baca yang digagalkan (batas percobaan habis / gagal masuk antrean). */
  failedReads: string[];
  /** Rotasi PPPoE yang ikut diubah statusnya. */
  rotations: { id: string; status: "onu_unsure" | "failed" }[];
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function createOltSweeper(opts: OltSweeperOptions) {
  const { db } = opts;
  const queuedAfterMs = opts.queuedAfterMs ?? OLT_SWEEP_QUEUED_AFTER_MS;
  const runningAfterMs = opts.runningAfterMs ?? OLT_SWEEP_RUNNING_AFTER_MS;
  const maxReadAttempts = opts.maxReadAttempts ?? OLT_SWEEP_MAX_READ_ATTEMPTS;
  const now = opts.now ?? (() => new Date());

  /** Gagalkan satu run secara bersyarat (status & umur belum berubah). Mengembalikan true bila baris ini yang berubah. */
  async function failRun(
    run: typeof oltActionRuns.$inferSelect,
    from: "queued" | "running",
    cutoff: Date,
    message: string,
    rotationStatus: "onu_unsure" | "failed" | null,
    report: OltSweepReport,
  ): Promise<boolean> {
    const at = now();
    return db.transaction(async (tx) => {
      const changed = await tx
        .update(oltActionRuns)
        .set({ status: "failed", error: clip(message, 1_500), secretPayloadEnc: null, finishedAt: at })
        .where(and(eq(oltActionRuns.id, run.id), eq(oltActionRuns.status, from), lt(oltActionRuns.updatedAt, cutoff)))
        .returning({ id: oltActionRuns.id });
      if (changed.length === 0) return false;
      if (rotationStatus && run.rotationId) {
        const moved = await tx
          .update(pppoeRotations)
          .set({ status: rotationStatus, error: clip(message, 1_500) })
          .where(and(eq(pppoeRotations.id, run.rotationId), eq(pppoeRotations.status, "pending")))
          .returning({ id: pppoeRotations.id });
        if (moved.length > 0) report.rotations.push({ id: run.rotationId, status: rotationStatus });
      }
      await tx.insert(auditLogs).values({
        actorUserId: run.actorUserId,
        actorLabel: "Penyapu aksi OLT",
        action: `olt.${run.action}`,
        entityType: run.subscriptionId ? "subscription" : "olt",
        entityId: run.subscriptionId ?? run.oltId,
        after: { runId: run.id, status: "failed", swept: true, from, error: clip(message, 500) },
      });
      return true;
    });
  }

  async function sweep(): Promise<OltSweepReport> {
    const report: OltSweepReport = { failedWrites: [], retriedReads: [], failedReads: [], rotations: [] };
    const current = now();
    const queuedCutoff = new Date(current.getTime() - queuedAfterMs);
    const runningCutoff = new Date(current.getTime() - runningAfterMs);

    const stale = await db
      .select()
      .from(oltActionRuns)
      .where(
        or(
          and(eq(oltActionRuns.status, "queued"), lt(oltActionRuns.updatedAt, queuedCutoff)),
          and(eq(oltActionRuns.status, "running"), lt(oltActionRuns.updatedAt, runningCutoff)),
        ),
      );

    for (const run of stale) {
      const from = run.status as "queued" | "running";
      const cutoff = from === "queued" ? queuedCutoff : runningCutoff;
      const label = OLT_ACTION_LABELS[run.action] ?? run.action;
      const isRead = run.action in OLT_ACTION_LABELS && isOltReadAction(run.action);

      if (!isRead) {
        // Aksi tulis: tidak pernah dikirim ulang
        const message =
          from === "running"
            ? `${label}: hasil tidak pasti. Proses macet atau berhenti di tengah aksi (lebih dari ${Math.round(runningAfterMs / 60_000)} menit tanpa hasil) sehingga perintah mungkin sudah terkirim ke OLT. Periksa ONU di OLT dulu; aksi tulis tidak dikirim ulang otomatis.`
            : `${label}: tidak pernah dimulai (menunggu lebih dari ${Math.round(queuedAfterMs / 60_000)} menit di antrean; job hilang atau worker mati). Tidak ada perintah yang dikirim ke OLT dan aksi tidak dikirim ulang otomatis; buat ulang bila masih perlu.`;
        const rotationStatus = run.action === "rotate_pppoe" ? (from === "running" ? "onu_unsure" : "failed") : null;
        if (await failRun(run, from, cutoff, message, rotationStatus, report)) report.failedWrites.push(run.id);
        continue;
      }

      // Aksi baca: coba ulang sampai batas, sesudahnya gagal
      if (!opts.enqueueRead || run.attempts >= maxReadAttempts) {
        const why = !opts.enqueueRead ? "antrean tidak tersedia untuk percobaan ulang" : `sudah dicoba ${run.attempts} kali`;
        const message = `${label} macet lebih dari ${Math.round((from === "queued" ? queuedAfterMs : runningAfterMs) / 60_000)} menit dan ${why}. Tidak ada perubahan di OLT (aksi baca).`;
        if (await failRun(run, from, cutoff, message, null, report)) report.failedReads.push(run.id);
        continue;
      }
      const reset = await db
        .update(oltActionRuns)
        .set({ status: "queued", error: clip(`Percobaan ulang oleh penyapu (percobaan ke-${run.attempts + 1}): proses sebelumnya tidak selesai`, 1_500) })
        .where(and(eq(oltActionRuns.id, run.id), eq(oltActionRuns.status, from), lt(oltActionRuns.updatedAt, cutoff)))
        .returning({ id: oltActionRuns.id });
      if (reset.length === 0) continue;
      try {
        await opts.enqueueRead(run.id, run.action);
        report.retriedReads.push(run.id);
      } catch (e) {
        const message = `${label}: gagal memasukkan percobaan ulang ke antrean (${e instanceof Error ? e.message : String(e)}). Tidak ada perubahan di OLT (aksi baca).`;
        // Baris baru saja diperbarui, jadi umurnya 0: gagalkan tanpa syarat umur
        await db
          .update(oltActionRuns)
          .set({ status: "failed", error: clip(message, 1_500), secretPayloadEnc: null, finishedAt: now() })
          .where(and(eq(oltActionRuns.id, run.id), eq(oltActionRuns.status, "queued")));
        report.failedReads.push(run.id);
      }
    }
    return report;
  }

  return { sweep };
}

export type OltSweeper = ReturnType<typeof createOltSweeper>;

export interface OltSweeperRunner {
  close(): Promise<void>;
}

/** Jalankan penyapu berkala (satu tick pada satu waktu; kegagalan dicatat, penyapu terus berjalan). */
export function startOltSweeper(opts: {
  sweeper: OltSweeper;
  intervalMs?: number;
  onReport?: (report: OltSweepReport) => void;
  onError?: (e: unknown) => void;
}): OltSweeperRunner {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const report = await opts.sweeper.sweep();
      if (report.failedWrites.length + report.retriedReads.length + report.failedReads.length > 0) opts.onReport?.(report);
    } catch (e) {
      opts.onError?.(e);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? OLT_SWEEP_INTERVAL_MS);
  timer.unref();
  void tick();
  return {
    async close() {
      clearInterval(timer);
    },
  };
}

export function describeSweep(report: OltSweepReport): string {
  return `[olt] Penyapu: ${report.failedWrites.length} aksi tulis digagalkan (hasil tidak pasti/tidak dimulai), ${report.retriedReads.length} aksi baca diulang, ${report.failedReads.length} aksi baca digagalkan, ${report.rotations.length} rotasi PPPoE diperbarui`;
}
