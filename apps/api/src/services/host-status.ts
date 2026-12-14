/**
 * Status server dari host: backup malam, uji restore, dan permintaan reboot setelah update kernel.
 *
 * Container API TIDAK bisa menjalankan perintah di host. Pertukaran hanya lewat berkas berformat ketat:
 * - HOST_STATUS_DIR (mount read-only): JSON yang ditulis skrip host (infra/backup/*.sh dan
 *   infra/server/reboot-watch.sh). Berkas dibaca dengan batas ukuran, ditolak bila symlink, dan
 *   divalidasi zod; berkas rusak/tidak ada = "tidak tersedia", bukan error.
 * - HOST_APPROVAL_DIR (satu-satunya folder yang ditulis API): persetujuan reboot dari NOC dalam
 *   format baris ketat. Skrip host memvalidasinya ulang dan tidak pernah mengeksekusi isinya.
 */
import { randomBytes } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { env } from "../env";

const MAX_STATUS_BYTES = 16 * 1024;
/** Pemantau reboot berjalan tiap 5 menit: berkas lebih tua dari ini = pemantau di host mati. */
export const REBOOT_STATUS_STALE_MS = 30 * 60_000;
/** Backup malam: tanpa sukses lebih dari ini dianggap terlambat (satu malam terlewat + jeda). */
export const BACKUP_OVERDUE_MS = 36 * 3_600_000;
/** Backup berstatus "berjalan" lebih lama dari ini dianggap macet. */
export const BACKUP_STUCK_MS = 8 * 3_600_000;

export const APPROVAL_FILE = "reboot-approval.txt";

const text = z.string().max(300);
const isoTime = z.union([z.literal(""), z.iso.datetime({ offset: true })]);
const hostBase = { v: z.literal(1), updated_at: isoTime };

const rebootFileSchema = z.object({
  ...hostBase,
  state: z.enum(["none", "pending", "approved", "rebooting"]),
  request_id: z.union([z.literal(""), z.string().regex(/^[0-9a-f]{16}$/)]),
  requested_at: isoTime,
  kernel_running: text,
  packages: text,
  approved_by: text,
  approved_at: isoTime,
  window_start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  window_minutes: z.number().int().min(1).max(720),
  blocked_by: text,
});

const backupFileSchema = z.object({
  ...hostBase,
  state: z.enum(["running", "ok", "failed"]),
  started_at: isoTime,
  finished_at: isoTime.optional(),
  last_success_at: isoTime,
  snapshot_id: text.optional(),
  duration_sec: z.number().int().nonnegative().optional(),
  dump_bytes: z.number().int().nonnegative().optional(),
  tables: z.number().int().nonnegative().optional(),
  storage_files: z.number().int().nonnegative().optional(),
  env_included: z.number().int().min(0).max(1).optional(),
  keep: text.optional(),
  error: text.optional(),
});

const restoreTestFileSchema = z.object({
  ...hostBase,
  state: z.enum(["running", "ok", "failed"]),
  started_at: isoTime,
  finished_at: isoTime.optional(),
  last_success_at: isoTime,
  snapshot_id: text.optional(),
  tables: z.number().int().nonnegative().optional(),
  env_included: z.number().int().min(0).max(1).optional(),
  error: text.optional(),
});

/** Baca & validasi satu berkas status; null bila tidak ada, symlink, terlalu besar, atau formatnya salah. */
async function readHostJson<S extends z.ZodType>(name: string, schema: S): Promise<z.infer<S> | null> {
  const dir = env.HOST_STATUS_DIR;
  if (!dir) return null;
  const path = join(dir, name);
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAX_STATUS_BYTES) return null;
    const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const toDate = (iso: string | undefined): Date | null => (iso ? new Date(iso) : null);
const emptyToNull = (s: string | undefined) => (s ? s : null);

export type RebootState = "none" | "pending" | "approved" | "rebooting";

export interface RebootStatus {
  /** false = pemantau di host belum terpasang / berkas tidak terbaca. */
  available: boolean;
  /** Berkas tidak diperbarui lebih dari 30 menit: pemantau di host kemungkinan mati. */
  stale: boolean;
  state: RebootState;
  requestId: string | null;
  requestedAt: string | null;
  kernelRunning: string | null;
  packages: string[];
  approvedBy: string | null;
  approvedAt: string | null;
  windowStart: string | null;
  windowMinutes: number | null;
  /** Layanan host yang menunda reboot (mis. "omvi-backup"), kosong bila tidak ada. */
  blockedBy: string | null;
}

export async function getRebootStatus(now = new Date()): Promise<RebootStatus> {
  const f = await readHostJson("reboot-status.json", rebootFileSchema);
  if (!f) {
    return {
      available: false,
      stale: false,
      state: "none",
      requestId: null,
      requestedAt: null,
      kernelRunning: null,
      packages: [],
      approvedBy: null,
      approvedAt: null,
      windowStart: null,
      windowMinutes: null,
      blockedBy: null,
    };
  }
  const updated = toDate(f.updated_at);
  return {
    available: true,
    stale: !updated || now.getTime() - updated.getTime() > REBOOT_STATUS_STALE_MS,
    state: f.state,
    requestId: emptyToNull(f.request_id),
    requestedAt: emptyToNull(f.requested_at),
    kernelRunning: emptyToNull(f.kernel_running),
    packages: f.packages ? f.packages.split(",").map((p) => p.trim()).filter(Boolean) : [],
    approvedBy: emptyToNull(f.approved_by),
    approvedAt: emptyToNull(f.approved_at),
    windowStart: f.window_start,
    windowMinutes: f.window_minutes,
    blockedBy: emptyToNull(f.blocked_by),
  };
}

export interface JobStatus {
  available: boolean;
  state: "running" | "ok" | "failed" | null;
  /** Backup/uji sukses terakhir terlalu lama lalu, atau berstatus berjalan terlalu lama (macet). */
  warning: "overdue" | "stuck" | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastSuccessAt: string | null;
  snapshotId: string | null;
  durationSec: number | null;
  dumpBytes: number | null;
  tables: number | null;
  storageFiles: number | null;
  /** .env.production ikut dalam snapshot. */
  envIncluded: boolean | null;
  keep: string | null;
  error: string | null;
}

const NO_JOB: JobStatus = {
  available: false,
  state: null,
  warning: null,
  startedAt: null,
  finishedAt: null,
  lastSuccessAt: null,
  snapshotId: null,
  durationSec: null,
  dumpBytes: null,
  tables: null,
  storageFiles: null,
  envIncluded: null,
  keep: null,
  error: null,
};

function toJobStatus(f: z.infer<typeof backupFileSchema> | null, now: Date): JobStatus {
  if (!f) return NO_JOB;
  const lastSuccess = toDate(f.last_success_at);
  const started = toDate(f.started_at);
  const stuck = f.state === "running" && started && now.getTime() - started.getTime() > BACKUP_STUCK_MS;
  const overdue = !lastSuccess || now.getTime() - lastSuccess.getTime() > BACKUP_OVERDUE_MS;
  return {
    available: true,
    state: f.state,
    warning: stuck ? "stuck" : overdue ? "overdue" : null,
    startedAt: emptyToNull(f.started_at),
    finishedAt: emptyToNull(f.finished_at),
    lastSuccessAt: emptyToNull(f.last_success_at),
    snapshotId: emptyToNull(f.snapshot_id),
    durationSec: f.duration_sec ?? null,
    dumpBytes: f.dump_bytes ?? null,
    tables: f.tables ?? null,
    storageFiles: f.storage_files ?? null,
    envIncluded: f.env_included === undefined ? null : f.env_included === 1,
    keep: emptyToNull(f.keep),
    error: emptyToNull(f.error),
  };
}

export async function getBackupStatus(now = new Date()): Promise<JobStatus> {
  return toJobStatus(await readHostJson("backup-status.json", backupFileSchema), now);
}

export async function getRestoreTestStatus(now = new Date()): Promise<JobStatus> {
  // Uji restore berjalan mingguan: terlambat bila tidak sukses lebih dari ±8 hari
  const f = await readHostJson("restore-test-status.json", restoreTestFileSchema);
  const status = toJobStatus(f, now);
  if (status.warning === "overdue") {
    const last = toDate(status.lastSuccessAt ?? undefined);
    if (last && now.getTime() - last.getTime() <= 8 * 24 * 3_600_000) status.warning = null;
  }
  return status;
}

// --- Persetujuan reboot ---------------------------------------------------------------------------------

/** Nama untuk berkas persetujuan: hanya karakter yang diterima skrip host (maks 40). */
export function approvalLabel(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || "NOC";
}

export function renderApproval(input: { requestId: string; approvedBy: string; now?: Date }): string {
  if (!/^[0-9a-f]{16}$/.test(input.requestId)) throw new Error("request_id tidak valid");
  const epoch = Math.floor((input.now ?? new Date()).getTime() / 1000);
  return `omvi-reboot-approval v1\nrequest_id=${input.requestId}\napproved_epoch=${epoch}\napproved_by=${approvalLabel(input.approvedBy)}\n`;
}

export class HostFolderError extends Error {}

/** Tulis persetujuan secara atomik (berkas sementara + rename) di HOST_APPROVAL_DIR. */
export async function writeRebootApproval(input: { requestId: string; approvedBy: string; now?: Date }): Promise<void> {
  const dir = env.HOST_APPROVAL_DIR;
  if (!dir) throw new HostFolderError("Folder persetujuan reboot belum dikonfigurasi (HOST_APPROVAL_DIR)");
  const content = renderApproval(input);
  const tmp = join(dir, `.${APPROVAL_FILE}.${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(tmp, content, { mode: 0o640, flag: "wx" });
    await rename(tmp, join(dir, APPROVAL_FILE));
  } catch (e) {
    await rm(tmp, { force: true });
    throw new HostFolderError(`Gagal menulis persetujuan reboot: ${e instanceof Error ? e.message : "kesalahan tidak diketahui"}`);
  }
}

/** Hapus persetujuan (mis. NOC membatalkan sebelum jendela reboot). */
export async function removeRebootApproval(): Promise<void> {
  const dir = env.HOST_APPROVAL_DIR;
  if (!dir) throw new HostFolderError("Folder persetujuan reboot belum dikonfigurasi (HOST_APPROVAL_DIR)");
  await rm(join(dir, APPROVAL_FILE), { force: true });
}
