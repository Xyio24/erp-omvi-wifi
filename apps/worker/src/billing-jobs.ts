/**
 * Job harian penagihan (menggantikan sheet "C. Masa Isolir", "REMINDER ISOLIR H-1/H-2" dan script
 * Winbox manual). Tiga job, dijadwalkan di billing-jobs-queue.ts atau dijalankan manual dari API
 * ("Jalankan sekarang" memasukkan job ke antrean yang sama):
 *
 *   isolation  Mode "auto": isolir layanan aktif yang lewat jatuh tempo (fasum, tunda isolir, toleransi
 *              hari, dan layanan yang sudah isolir dilewati). Per layanan SATU transaksi: kunci baris,
 *              cek ulang aturan, status isolir + isolatedSince, audit. Setelah commit: aksi router
 *              "isolate" (reason overdue; pemroses jaringan yang mencatat isolation_events, dry-run
 *              bawaan) dan pesan ISOLIR. Mode "manual" (bawaan): tidak ada yang diisolir; job hanya
 *              menghitung kandidat isolir untuk admin (daftar lengkapnya di menu Penagihan).
 *   reminders  Reminder H-n (reminders.offsetsDays) lewat template REMINDER_H2 / REMINDER_H1 dengan
 *              kunci idempoten per layanan + jatuh tempo + offset: tidak pernah terkirim dua kali.
 *   deadline   Menghitung kandidat cabut (isolir melewati batas bulan) dan umur isolir. Tidak pernah
 *              membuat WO atau mengubah layanan: pembuatan WO Dismantle selalu oleh admin.
 *
 * Dedupe tanggal: job terjadwal paling banyak SATU baris job_runs per (job, tanggal bisnis) lewat indeks
 * unik parsial, jadi worker yang restart / worker kedua tidak pernah menjalankannya dua kali. Run yang
 * gagal atau tertinggal "berjalan" > 30 menit boleh diambil alih. Jalankan manual selalu menambah baris
 * sendiri; semua langkah idempoten (status dicek ulang, pesan berkunci idempoten).
 */
import {
  BILLING_JOB_NAMES,
  DEFAULT_REMINDER_OFFSETS,
  formatDateId,
  formatRupiah,
  isDismantleCandidate,
  isolationCandidate,
  isolationNoticeDedupeKey,
  isOverdueDeferred,
  reminderDedupeKey,
  reminderOffsetForToday,
  reminderTemplateKey,
  shouldAutoIsolate,
  summarizeIsolationAging,
  todayLocal,
  addDays,
  type BillingJobData,
  type BillingJobName,
  type BillingJobTrigger,
  type LocalDate,
} from "@omvi/core";
import { and, eq, inArray, isNotNull, lte, not, exists, sql, type Db } from "@omvi/db";
import { auditLogs, isolationEvents, jobRuns, packages, subscriptions } from "@omvi/db/schema";
import { z } from "zod";
import { readBillingSettings, type BillingRuntimeSettings } from "./billing-settings";
import { enqueueCustomerMessage, type MessageContext } from "./messages";
import type { NetworkEnqueue } from "./network-enqueue";

/** Run "berjalan" yang lebih lama dari ini dianggap ditinggal worker yang mati dan boleh diambil alih. */
export const STALE_RUNNING_MS = 30 * 60_000;

export const BillingJobDataSchema = z.object({
  job: z.enum([...BILLING_JOB_NAMES, "all"]),
  trigger: z.enum(["schedule", "manual"]),
  requestedBy: z.string().min(1).max(100).nullish(),
  requestedAt: z.string().optional(),
});

/** Penjelasan tindakan job di audit log. */
const SYSTEM_LABEL = "Sistem (job harian)";

/** Sama dengan CLEAR_DEFERRAL di apps/api/src/routes/customers.ts. */
const CLEAR_DEFERRAL = {
  isolationDeferredUntil: null,
  isolationDeferReason: null,
  isolationDeferredBy: null,
  isolationDeferredAt: null,
} as const;

export type JobCounts = Record<string, number>;

export interface JobRunReport {
  job: BillingJobName;
  /** skipped = tidak dijalankan (sudah ada run terjadwal hari itu, atau penjadwal dimatikan). */
  outcome: "success" | "failed" | "skipped";
  runId: string | null;
  counts: JobCounts;
  error?: string;
  skipReason?: "already_ran" | "disabled";
}

export interface BillingJobsProcessorOptions {
  db: Db;
  enqueueNetwork: NetworkEnqueue;
  /** WAHA dikonfigurasi di environment worker? Menentukan status awal pesan. */
  waha: { configured: boolean; reason?: string };
  now?: () => Date;
  staleRunningMs?: number;
  log?: (line: string) => void;
}

export interface BillingJobsProcessor {
  run(data: BillingJobData): Promise<JobRunReport[]>;
}

interface JobContext {
  db: Db;
  today: LocalDate;
  now: Date;
  settings: BillingRuntimeSettings;
  messages: MessageContext;
  enqueueNetwork: NetworkEnqueue;
  log: (line: string) => void;
}

export function createBillingJobsProcessor(opts: BillingJobsProcessorOptions): BillingJobsProcessor {
  const { db } = opts;
  const clock = opts.now ?? (() => new Date());
  const staleMs = opts.staleRunningMs ?? STALE_RUNNING_MS;
  const log = opts.log ?? (() => {});

  /** Ambil hak menjalankan job. null = jangan jalankan (alasan di skipReason). */
  async function claim(
    name: BillingJobName,
    businessDate: LocalDate,
    trigger: BillingJobTrigger,
    requestedBy: string | null,
    now: Date,
  ): Promise<{ id: string } | { skip: "already_ran" }> {
    const [inserted] = await db
      .insert(jobRuns)
      .values({ name, businessDate, trigger, status: "running", startedAt: now, requestedBy })
      .onConflictDoNothing()
      .returning({ id: jobRuns.id });
    if (inserted) return { id: inserted.id };
    if (trigger === "manual") return { skip: "already_ran" }; // tidak terjadi: jalankan manual tidak punya batas unik

    // Sudah ada run terjadwal untuk tanggal ini: ambil alih HANYA bila gagal atau tertinggal berjalan.
    const staleBefore = new Date(now.getTime() - staleMs);
    const [taken] = await db
      .update(jobRuns)
      .set({ status: "running", startedAt: now, finishedAt: null, error: null, counts: {} })
      .where(
        and(
          eq(jobRuns.name, name),
          eq(jobRuns.businessDate, businessDate),
          eq(jobRuns.trigger, "schedule"),
          sql`(${jobRuns.status} = 'failed' or (${jobRuns.status} = 'running' and ${jobRuns.startedAt} < ${staleBefore.toISOString()}::timestamptz))`,
        ),
      )
      .returning({ id: jobRuns.id });
    return taken ? { id: taken.id } : { skip: "already_ran" };
  }

  async function runOne(name: BillingJobName, data: z.infer<typeof BillingJobDataSchema>): Promise<JobRunReport> {
    const now = clock();
    const today = todayLocal(now);
    const settings = await readBillingSettings(db);
    // Penjadwal dimatikan: job terjadwal tidak dijalankan (jalankan manual tetap boleh).
    if (data.trigger === "schedule" && !settings.billingJobs.enabled) {
      return { job: name, outcome: "skipped", runId: null, counts: {}, skipReason: "disabled" };
    }
    const claimed = await claim(name, today, data.trigger, data.requestedBy ?? null, now);
    if ("skip" in claimed) return { job: name, outcome: "skipped", runId: null, counts: {}, skipReason: claimed.skip };

    const ctx: JobContext = {
      db,
      today,
      now,
      settings,
      messages: { settings, waha: opts.waha },
      enqueueNetwork: opts.enqueueNetwork,
      log,
    };
    try {
      const counts = await JOBS[name](ctx);
      // Aksi router yang gagal diantrekan: run ditandai gagal (hitungan tetap tersimpan) supaya run
      // terjadwal boleh diambil alih lagi hari itu; sapuan di awal job mengantrekan ulang yang tertinggal.
      if ((counts.networkFailed ?? 0) > 0) {
        const message = `${counts.networkFailed} aksi router gagal diantrekan (antrean jaringan bermasalah)`;
        await db.update(jobRuns).set({ status: "failed", finishedAt: clock(), counts, error: message }).where(eq(jobRuns.id, claimed.id));
        return { job: name, outcome: "failed", runId: claimed.id, counts, error: message };
      }
      await db.update(jobRuns).set({ status: "success", finishedAt: clock(), counts }).where(eq(jobRuns.id, claimed.id));
      return { job: name, outcome: "success", runId: claimed.id, counts };
    } catch (e) {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
      await db.update(jobRuns).set({ status: "failed", finishedAt: clock(), error: message }).where(eq(jobRuns.id, claimed.id));
      return { job: name, outcome: "failed", runId: claimed.id, counts: {}, error: message };
    }
  }

  return {
    async run(raw) {
      const data = BillingJobDataSchema.parse(raw);
      const names = data.job === "all" ? BILLING_JOB_NAMES : [data.job];
      const reports: JobRunReport[] = [];
      for (const name of names) reports.push(await runOne(name, data));
      return reports;
    },
  };
}

// ---------------------------------------------------------------------------
// Job
// ---------------------------------------------------------------------------

type JobFn = (ctx: JobContext) => Promise<JobCounts>;

const JOBS: Record<BillingJobName, JobFn> = {
  isolation: runIsolation,
  reminders: runReminders,
  deadline: runDeadline,
};

/** Layanan aktif non-fasum yang jatuh temponya sudah tiba (calon kandidat isolir). */
async function overdueActiveRows(ctx: JobContext) {
  return ctx.db
    .select({
      id: subscriptions.id,
      customerId: subscriptions.customerId,
      status: subscriptions.status,
      isFasum: subscriptions.isFasum,
      nextDueDate: subscriptions.nextDueDate,
      isolationDeferredUntil: subscriptions.isolationDeferredUntil,
      packageName: packages.name,
      price: packages.price,
    })
    .from(subscriptions)
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(and(eq(subscriptions.status, "active"), eq(subscriptions.isFasum, false), isNotNull(subscriptions.nextDueDate), lte(subscriptions.nextDueDate, ctx.today)));
}

async function runIsolation(ctx: JobContext): Promise<JobCounts> {
  const { mode, graceDays } = ctx.settings.isolation;
  const rows = await overdueActiveRows(ctx);
  const candidates = rows.filter((r) => isolationCandidate(r, ctx.today, graceDays).candidate);
  const counts: JobCounts = {
    candidates: candidates.length,
    deferred: rows.filter((r) => isOverdueDeferred(r, ctx.today)).length,
    isolated: 0,
    skipped: 0,
    failed: 0,
    networkFailed: 0,
    notified: 0,
    notifySkipped: 0,
  };
  // Mode manual (bawaan): tidak ada yang diisolir; admin memutuskan dari daftar kandidat.
  if (mode !== "auto") return counts;

  // Sapuan: layanan yang diisolir hari ini (run sebelumnya gagal mengantrekan aksi router, atau worker
  // mati di antara commit dan enqueue) tetapi belum punya isolation_events isolate. Dijalankan SEBELUM
  // loop utama supaya layanan yang baru diisolir run ini tidak diantrekan dua kali.
  await requeueMissingIsolateActions(ctx, counts);

  for (const row of candidates) {
    try {
      const done = await isolateOne(ctx, row.id);
      if (!done) {
        counts.skipped! += 1;
        continue;
      }
      counts.isolated! += 1;
      // Setelah commit: router (pemroses jaringan mencatat isolation_events) lalu pesan ISOLIR. Antrean
      // jaringan yang gagal tidak membatalkan isolir di ERP (status ERP = sumber kebenaran; Rekonsiliasi
      // MikroTik menyamakan router) dan tidak menghalangi pesan.
      try {
        await ctx.enqueueNetwork({ action: "isolate", subscriptionId: row.id, reason: "overdue", actorUserId: null });
      } catch (e) {
        counts.networkFailed! += 1;
        ctx.log(`[penagihan] Aksi isolir ${row.id} gagal diantrekan: ${e instanceof Error ? e.message : String(e)}`);
      }
      const notice = await enqueueCustomerMessage(
        ctx.db,
        {
          templateKey: "ISOLIR",
          customerId: row.customerId,
          variables: {
            jatuh_tempo: formatDateId(row.nextDueDate!),
            nominal: formatRupiah(row.price),
            paket: row.packageName,
          },
          ref: { type: "subscription", id: row.id },
          dedupeKey: isolationNoticeDedupeKey(row.id, ctx.today),
        },
        ctx.messages,
      );
      if (notice.status === "created") counts.notified! += 1;
      else if (notice.status === "skipped") counts.notifySkipped! += 1;
    } catch (e) {
      counts.failed! += 1;
      ctx.log(`[penagihan] Isolir otomatis ${row.id} gagal: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return counts;
}

/** Awal tanggal bisnis (Asia/Jakarta tanpa DST, UTC+7). */
function startOfBusinessDay(date: LocalDate): Date {
  return new Date(`${date}T00:00:00+07:00`);
}

/** Antrekan ulang aksi "isolate" (reason overdue) untuk layanan isolir hari ini yang belum punya event isolate. */
async function requeueMissingIsolateActions(ctx: JobContext, counts: JobCounts): Promise<void> {
  const dayStart = startOfBusinessDay(ctx.today);
  const missing = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.status, "isolated"),
        eq(subscriptions.isolatedSince, ctx.today),
        not(
          exists(
            ctx.db
              .select({ one: sql`1` })
              .from(isolationEvents)
              .where(and(eq(isolationEvents.subscriptionId, subscriptions.id), eq(isolationEvents.action, "isolate"), sql`${isolationEvents.executedAt} >= ${dayStart.toISOString()}::timestamptz`)),
          ),
        ),
      ),
    );
  counts.requeued = 0;
  for (const row of missing) {
    try {
      await ctx.enqueueNetwork({ action: "isolate", subscriptionId: row.id, reason: "overdue", actorUserId: null });
      counts.requeued! += 1;
    } catch (e) {
      counts.networkFailed! += 1;
      ctx.log(`[penagihan] Aksi isolir ${row.id} gagal diantrekan ulang: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/**
 * Isolir satu layanan dalam satu transaksi. Baris dikunci lalu aturannya diperiksa ulang dengan data
 * terbaru (pembayaran / tunda isolir yang masuk setelah daftar dibuat membatalkan isolir). false = dilewati.
 */
async function isolateOne(ctx: JobContext, subscriptionId: string): Promise<boolean> {
  return ctx.db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId)).for("update");
    if (!fresh) return false;
    const decision = shouldAutoIsolate(fresh, ctx.today, { mode: ctx.settings.isolation.mode, graceDays: ctx.settings.isolation.graceDays });
    if (!decision.isolate) return false;
    const [after] = await tx
      .update(subscriptions)
      .set({ status: "isolated", isolatedSince: ctx.today, ...CLEAR_DEFERRAL })
      .where(eq(subscriptions.id, subscriptionId))
      .returning();
    await tx.insert(auditLogs).values({
      actorUserId: null,
      actorLabel: SYSTEM_LABEL,
      action: "subscription.status",
      entityType: "subscription",
      entityId: subscriptionId,
      before: { status: fresh.status, nextDueDate: fresh.nextDueDate, isolatedSince: fresh.isolatedSince },
      after: { status: after!.status, isolatedSince: after!.isolatedSince, reason: "Jatuh tempo terlewati (isolir otomatis)" },
    });
    return true;
  });
}

async function runReminders(ctx: JobContext): Promise<JobCounts> {
  const offsets = ctx.settings.reminders.offsetsDays.length ? ctx.settings.reminders.offsetsDays : [...DEFAULT_REMINDER_OFFSETS];
  const dueDates = [...new Set(offsets.map((n) => addDays(ctx.today, n)))];
  const counts: JobCounts = { due: 0, created: 0, exists: 0, noPhone: 0, skipped: 0, failed: 0 };
  const rows = await ctx.db
    .select({
      id: subscriptions.id,
      customerId: subscriptions.customerId,
      nextDueDate: subscriptions.nextDueDate,
      packageName: packages.name,
      price: packages.price,
    })
    .from(subscriptions)
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(and(eq(subscriptions.status, "active"), eq(subscriptions.isFasum, false), inArray(subscriptions.nextDueDate, dueDates)));

  for (const row of rows) {
    const offset = reminderOffsetForToday(row.nextDueDate!, ctx.today, offsets);
    if (offset === null) continue;
    counts.due! += 1;
    try {
      const res = await enqueueCustomerMessage(
        ctx.db,
        {
          templateKey: reminderTemplateKey(offset),
          customerId: row.customerId,
          variables: {
            sisa_hari: offset,
            jatuh_tempo: formatDateId(row.nextDueDate!),
            nominal: formatRupiah(row.price),
            paket: row.packageName,
          },
          ref: { type: "subscription", id: row.id },
          dedupeKey: reminderDedupeKey(row.id, row.nextDueDate!, offset),
        },
        ctx.messages,
      );
      if (res.status === "created") counts.created! += 1;
      else if (res.status === "exists") counts.exists! += 1;
      else if (res.reason === "no_phone") counts.noPhone! += 1;
      else counts.skipped! += 1;
    } catch (e) {
      counts.failed! += 1;
      ctx.log(`[penagihan] Reminder ${row.id} gagal: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return counts;
}

async function runDeadline(ctx: JobContext): Promise<JobCounts> {
  const months = ctx.settings.billingJobs.dismantleCandidateMonths;
  const rows = await ctx.db
    .select({ isolatedSince: subscriptions.isolatedSince, price: packages.price })
    .from(subscriptions)
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(eq(subscriptions.status, "isolated"));
  const aging = summarizeIsolationAging(rows.map((r) => ({ isolatedSince: r.isolatedSince, amount: r.price })), ctx.today);
  return {
    isolated: rows.length,
    dismantleCandidates: rows.filter((r) => isDismantleCandidate(r.isolatedSince, ctx.today, months)).length,
    agingUnder6Months: aging.groups[0]!.count,
    agingOver6Months: aging.groups[1]!.count,
    outstanding: aging.total.outstanding,
  };
}

/** Ringkasan satu baris untuk log worker. */
export function describeBillingReports(reports: readonly JobRunReport[]): string {
  return reports
    .map((r) => {
      if (r.outcome === "skipped") return `${r.job}: dilewati (${r.skipReason === "disabled" ? "penjadwal mati" : "sudah berjalan hari ini"})`;
      if (r.outcome === "failed") return `${r.job}: GAGAL (${r.error})`;
      return `${r.job}: ${Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join(" ")}`;
    })
    .join(" | ");
}
