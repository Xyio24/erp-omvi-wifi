/**
 * Penagihan: daftar kerja admin untuk isolir, reminder, dan kandidat cabut, serta riwayat job
 * harian (apps/worker, lihat apps/worker/src/billing-jobs.ts).
 *
 * Hak akses: admin & kasir melihat (owner & super admin selalu boleh); "Jalankan sekarang" hanya
 * owner, super admin, dan admin. Isolir terpilih memakai alur manual yang sudah ada
 * (PATCH /api/subscriptions/:id dengan status "isolated", hanya admin) dan tunda isolir memakai
 * PUT /api/subscriptions/:id/isolation-deferral (admin & kasir); route ini TIDAK mengubah layanan.
 */
import {
  BILLING_JOB_NAMES,
  DEFAULT_BILLING_JOBS_SETTINGS,
  DEFAULT_ISOLATION_MODE,
  DEFAULT_REMINDER_OFFSETS,
  addDays,
  diffDays,
  fullMonthsBetween,
  isDismantleCandidate,
  isOverdueDeferred,
  isolationCandidate,
  isolationDeadline,
  normalizeMsisdn,
  reminderDedupeKey,
  reminderOffsetForToday,
  reminderTemplateKey,
  summarizeIsolationAging,
  todayLocal,
  type LocalDate,
} from "@omvi/core";
import { and, desc, eq, inArray, isNotNull, lte, notInArray } from "@omvi/db";
import { customers, jobRuns, messageOutbox, packages, subscriptions, user as userTable, workOrders } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import { enqueueBillingJob } from "../services/billing-jobs";
import { toPublicMessage } from "../services/messages";
import type { AuthedEnv } from "../types";
import { getSettingOrDefault } from "./settings";

const canView = requireRole("admin", "kasir");
const canRun = requireRole("admin");

const RunInput = z.object({ job: z.enum([...BILLING_JOB_NAMES, "all"]).default("all") });
const RunsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(60) });

/** WO dismantle yang masih berjalan tidak menghalangi daftar, tetapi ditandai supaya admin tidak membuat dobel. */
const CLOSED_WO_STATUSES = ["validated", "closed", "cancelled"] as const;

async function loadSettings() {
  const [isolation, jobs, reminders, whatsapp] = await Promise.all([
    getSettingOrDefault("isolation", { mode: DEFAULT_ISOLATION_MODE, isolateProfile: "ISOLIR", graceDays: 0, graceMonths: 3, runAt: "00:05" }),
    getSettingOrDefault("billing_jobs", DEFAULT_BILLING_JOBS_SETTINGS),
    getSettingOrDefault("reminders", { offsetsDays: [...DEFAULT_REMINDER_OFFSETS], sendAt: "09:00" }),
    getSettingOrDefault("whatsapp", { autoEnabled: false, minDelaySec: 8, maxDelaySec: 25, dailyLimit: 150 }),
  ]);
  return { isolation, jobs, reminders, whatsapp };
}

const customerCols = {
  customerId: customers.id,
  customerCode: customers.code,
  customerName: customers.name,
  phone: customers.phone,
};

/** Layanan aktif yang jatuh temponya sudah tiba, dibagi: kandidat isolir dan yang sedang ditunda. */
async function loadIsolationLists(today: LocalDate, graceDays: number) {
  const rows = await db
    .select({
      subscriptionId: subscriptions.id,
      status: subscriptions.status,
      isFasum: subscriptions.isFasum,
      nextDueDate: subscriptions.nextDueDate,
      isolationDeferredUntil: subscriptions.isolationDeferredUntil,
      isolationDeferReason: subscriptions.isolationDeferReason,
      packageName: packages.name,
      price: packages.price,
      ...customerCols,
    })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(and(eq(subscriptions.status, "active"), eq(subscriptions.isFasum, false), isNotNull(subscriptions.nextDueDate), lte(subscriptions.nextDueDate, today)))
    .orderBy(subscriptions.nextDueDate, customers.code);
  const shape = (r: (typeof rows)[number]) => ({
    subscriptionId: r.subscriptionId,
    customerId: r.customerId,
    customerCode: r.customerCode,
    customerName: r.customerName,
    hasPhone: normalizeMsisdn(r.phone) !== null,
    packageName: r.packageName,
    price: r.price,
    nextDueDate: r.nextDueDate!,
    daysOverdue: Math.max(0, diffDays(r.nextDueDate!, today)),
  });
  return {
    candidates: rows.filter((r) => isolationCandidate(r, today, graceDays).candidate).map(shape),
    deferred: rows
      .filter((r) => isOverdueDeferred(r, today))
      .map((r) => ({ ...shape(r), deferredUntil: r.isolationDeferredUntil!, deferReason: r.isolationDeferReason })),
  };
}

/** Reminder yang jatuh tempo hari ini (menurut reminders.offsetsDays) beserta pesannya bila sudah dibuat. */
async function loadReminderItems(today: LocalDate, offsets: readonly number[]) {
  const dueDates = [...new Set(offsets.map((n) => addDays(today, n)))];
  if (!dueDates.length) return [];
  const rows = await db
    .select({
      subscriptionId: subscriptions.id,
      nextDueDate: subscriptions.nextDueDate,
      packageName: packages.name,
      ...customerCols,
    })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(and(eq(subscriptions.status, "active"), eq(subscriptions.isFasum, false), inArray(subscriptions.nextDueDate, dueDates)))
    .orderBy(subscriptions.nextDueDate, customers.code);

  const due = rows.flatMap((r) => {
    const offset = reminderOffsetForToday(r.nextDueDate!, today, offsets);
    return offset === null ? [] : [{ row: r, offset, key: reminderDedupeKey(r.subscriptionId, r.nextDueDate!, offset) }];
  });
  const messages = due.length ? await db.select().from(messageOutbox).where(inArray(messageOutbox.dedupeKey, due.map((d) => d.key))) : [];
  const byKey = new Map(messages.map((m) => [m.dedupeKey, m]));
  return due.map(({ row, offset, key }) => {
    const message = byKey.get(key);
    return {
      subscriptionId: row.subscriptionId,
      customerId: row.customerId,
      customerCode: row.customerCode,
      customerName: row.customerName,
      hasPhone: normalizeMsisdn(row.phone) !== null,
      packageName: row.packageName,
      nextDueDate: row.nextDueDate!,
      offsetDays: offset,
      templateKey: reminderTemplateKey(offset),
      message: message ? toPublicMessage(message) : null,
    };
  });
}

/** Layanan isolir (semua) untuk laporan umur, dan yang melewati batas bulan sebagai kandidat cabut. */
async function loadDismantleLists(today: LocalDate, months: number) {
  const rows = await db
    .select({
      subscriptionId: subscriptions.id,
      isolatedSince: subscriptions.isolatedSince,
      nextDueDate: subscriptions.nextDueDate,
      packageName: packages.name,
      price: packages.price,
      ...customerCols,
    })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(eq(subscriptions.status, "isolated"))
    .orderBy(subscriptions.isolatedSince, customers.code);

  const candidates = rows.filter((r) => isDismantleCandidate(r.isolatedSince, today, months));
  const openWos = candidates.length
    ? await db
        .select({ id: workOrders.id, code: workOrders.code, subscriptionId: workOrders.subscriptionId })
        .from(workOrders)
        .where(and(eq(workOrders.type, "dismantle"), notInArray(workOrders.status, [...CLOSED_WO_STATUSES]), inArray(workOrders.subscriptionId, candidates.map((c) => c.subscriptionId))))
    : [];
  const woBySub = new Map(openWos.map((w) => [w.subscriptionId, w]));
  return {
    isolatedTotal: rows.length,
    aging: summarizeIsolationAging(rows.map((r) => ({ isolatedSince: r.isolatedSince, amount: r.price })), today),
    candidates: candidates.map((r) => ({
      subscriptionId: r.subscriptionId,
      customerId: r.customerId,
      customerCode: r.customerCode,
      customerName: r.customerName,
      packageName: r.packageName,
      price: r.price,
      isolatedSince: r.isolatedSince!,
      deadline: isolationDeadline(r.isolatedSince!, months),
      monthsIsolated: fullMonthsBetween(r.isolatedSince!, today),
      dismantleWo: woBySub.get(r.subscriptionId) ? { id: woBySub.get(r.subscriptionId)!.id, code: woBySub.get(r.subscriptionId)!.code } : null,
    })),
  };
}

export const billingRoutes = new Hono<AuthedEnv>()
  /** Ringkasan untuk kartu di atas halaman Penagihan: mode isolir, jadwal job, dan jumlah per daftar. */
  .get("/overview", canView, async (c) => {
    const today = todayLocal();
    const s = await loadSettings();
    const [iso, reminders, dismantle, lastRuns] = await Promise.all([
      loadIsolationLists(today, s.isolation.graceDays),
      loadReminderItems(today, s.reminders.offsetsDays),
      loadDismantleLists(today, s.jobs.dismantleCandidateMonths),
      db.select().from(jobRuns).orderBy(desc(jobRuns.startedAt)).limit(1),
    ]);
    return c.json({
      today,
      isolation: { mode: s.isolation.mode, graceDays: s.isolation.graceDays },
      schedule: { enabled: s.jobs.enabled, isolationRunAt: s.jobs.isolationRunAt, remindersAt: s.reminders.sendAt, dismantleCandidateMonths: s.jobs.dismantleCandidateMonths },
      whatsappAutoEnabled: s.whatsapp.autoEnabled,
      counts: {
        isolationCandidates: iso.candidates.length,
        deferred: iso.deferred.length,
        remindersDue: reminders.length,
        remindersPending: reminders.filter((r) => r.message && ["manual_pending", "held", "queued"].includes(r.message.status)).length,
        remindersMissing: reminders.filter((r) => !r.message).length,
        dismantleCandidates: dismantle.candidates.length,
        isolatedTotal: dismantle.isolatedTotal,
      },
      lastRun: lastRuns[0] ?? null,
    });
  })

  /** Kandidat isolir: aktif, bukan fasum, lewat jatuh tempo (+ toleransi), tidak ditunda. */
  .get("/isolation-candidates", canView, async (c) => {
    const today = todayLocal();
    const s = await loadSettings();
    const lists = await loadIsolationLists(today, s.isolation.graceDays);
    return c.json({ today, mode: s.isolation.mode, graceDays: s.isolation.graceDays, ...lists });
  })

  /** Reminder yang jatuh tempo hari ini + status pesannya (kirim / salin manual lewat menu Pesan). */
  .get("/reminders", canView, async (c) => {
    const today = todayLocal();
    const s = await loadSettings();
    const items = await loadReminderItems(today, s.reminders.offsetsDays);
    return c.json({ today, offsetsDays: s.reminders.offsetsDays, sendAt: s.reminders.sendAt, whatsappAutoEnabled: s.whatsapp.autoEnabled, items });
  })

  /** Kandidat cabut + laporan umur isolir (< 6 bulan / >= 6 bulan, total tagihan tertunggak). */
  .get("/dismantle-candidates", canView, async (c) => {
    const today = todayLocal();
    const s = await loadSettings();
    const lists = await loadDismantleLists(today, s.jobs.dismantleCandidateMonths);
    return c.json({ today, months: s.jobs.dismantleCandidateMonths, ...lists });
  })

  /** Riwayat job harian (terbaru dulu). */
  .get("/job-runs", canView, v("query", RunsQuery), async (c) => {
    const { limit } = c.req.valid("query");
    const s = await loadSettings();
    const rows = await db
      .select({
        id: jobRuns.id,
        name: jobRuns.name,
        businessDate: jobRuns.businessDate,
        trigger: jobRuns.trigger,
        status: jobRuns.status,
        startedAt: jobRuns.startedAt,
        finishedAt: jobRuns.finishedAt,
        counts: jobRuns.counts,
        error: jobRuns.error,
        requestedByName: userTable.name,
      })
      .from(jobRuns)
      .leftJoin(userTable, eq(userTable.id, jobRuns.requestedBy))
      .orderBy(desc(jobRuns.startedAt))
      .limit(limit);
    return c.json({
      schedule: { enabled: s.jobs.enabled, isolationRunAt: s.jobs.isolationRunAt, remindersAt: s.reminders.sendAt },
      items: rows,
    });
  })

  /**
   * Jalankan sekarang (admin ke atas): memasukkan job ke antrean worker untuk tanggal hari ini. Job
   * idempoten (isolir hanya untuk yang masih memenuhi aturan, reminder berkunci per jatuh tempo), jadi
   * aman dijalankan ulang. Hasil muncul di Riwayat job.
   */
  .post("/run", canRun, v("json", RunInput), async (c) => {
    const { job } = c.req.valid("json");
    const user = c.get("user");
    try {
      await enqueueBillingJob({ job, trigger: "manual", requestedBy: user.id, requestedAt: new Date().toISOString() });
    } catch (e) {
      console.error("[penagihan] Gagal memasukkan job ke antrean:", e instanceof Error ? e.message : e);
      throw new HTTPException(503, { message: "Antrean job tidak terjangkau (Valkey/worker mati). Coba lagi sebentar lagi." });
    }
    await db.transaction((tx) => audit(c, tx, { action: "billing.run_now", entityType: "billing_job", entityId: job, after: { job, businessDate: todayLocal() } }));
    return c.json({ queued: true, job, businessDate: todayLocal() }, 202);
  });
