/**
 * Aksi jaringan per layanan (profil pelanggan) & rekonsiliasi MikroTik.
 *
 *   GET  /api/network/status                          mode (dry-run/live) & router PPPoE yang dipakai
 *   GET  /api/network/subscriptions/:id/preview       pratinjau perintah (data sintetis; ?fromRouter=true
 *                                                     membaca router terdaftar agar selisih akurat)
 *   POST /api/network/subscriptions/:id/actions       isolir sekarang / buka isolir / putus sesi /
 *                                                     sinkron secret / nonaktifkan secret / adopsi -> antrean
 *   GET  /api/network/reconciliation?routerId=        bandingkan /ppp/secret & /ppp/active dengan ERP
 *
 * Hak akses: admin & NOC (owner & super_admin selalu boleh); adopsi secret hanya NOC/owner/super
 * admin. Perintah tulis hanya lewat antrean jaringan (worker); API hanya membaca router (pratinjau,
 * rekonsiliasi) memakai executor dry-run yang meneruskan perintah baca saja, sehingga tidak ada
 * perintah tulis yang bisa terkirim dari sini.
 */
import {
  BILLED_STATUSES,
  NETWORK_JOB_ACTIONS,
  planManualNetworkAction,
  planStatusChange,
  reconcilePppoe,
  resolveNetworkMode,
  targetProfileFor,
  todayLocal,
  type NetworkJobAction,
  type SubscriptionStatus,
} from "@omvi/core";
import { eq, sql } from "@omvi/db";
import { customers, networkDevices, packages, subscriptions } from "@omvi/db/schema";
import {
  describeError,
  DryRunExecutor,
  MikrotikApi,
  RouterOsError,
  runMikrotik,
  parseManagedComment,
  runPppAction,
  type PppActiveSession,
  type PppSecret,
} from "@omvi/mikrotik";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { isolateProfileSetting, mikrotikSettings, resolvePppoeRouter, routerConnection, routerPublic, type RouterRow } from "../lib/mikrotik";
import { isSet } from "../lib/secrets";
import { uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import { enqueueNetworkJob } from "../services/network-actions";
import type { AuthedEnv, CurrentUser } from "../types";
import { CLEAR_DEFERRAL } from "./customers";
import { getSetting } from "./settings";

export const canNetwork = requireRole("admin", "noc");

const ActionQuery = z.object({
  action: z.enum(NETWORK_JOB_ACTIONS),
  /** true = pratinjau membaca router terdaftar (hanya perintah baca) supaya selisih sesuai keadaan sebenarnya. */
  fromRouter: z
    .enum(["true", "false"])
    .optional()
    .transform((x) => x === "true"),
});
const ActionBody = z.object({
  action: z.enum(NETWORK_JOB_ACTIONS),
  /** Hanya sinkron secret: tulis juga password PPPoE ERP ke secret yang sudah ada. */
  syncPassword: z.boolean().optional(),
});

/** Aksi yang hanya boleh NOC/owner/super admin: adopsi mengubah komentar secret di router. */
const NOC_ONLY_ACTIONS: readonly NetworkJobAction[] = ["adopt_secret"];
function assertActionAllowed(action: NetworkJobAction, user: CurrentUser) {
  if (NOC_ONLY_ACTIONS.includes(action) && !hasRole(user, ["noc"])) {
    throw new HTTPException(403, { message: "Adopsi secret hanya untuk NOC, owner, atau super admin" });
  }
}

interface SubscriptionNetworkRow {
  id: string;
  status: SubscriptionStatus;
  isFasum: boolean;
  nextDueDate: string | null;
  pppoeUsername: string;
  hasPassword: boolean;
  customerCode: string;
  packageProfile: string | null;
}

async function loadSubscription(id: string): Promise<SubscriptionNetworkRow> {
  const [row] = await db
    .select({
      id: subscriptions.id,
      status: subscriptions.status,
      isFasum: subscriptions.isFasum,
      nextDueDate: subscriptions.nextDueDate,
      pppoeUsername: subscriptions.pppoeUsername,
      passwordEnc: subscriptions.pppoePasswordEnc,
      customerCode: customers.code,
      packageProfile: packages.mikrotikProfile,
    })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .leftJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(eq(subscriptions.id, id));
  if (!row) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  const { passwordEnc, ...rest } = row;
  return { ...rest, hasPassword: isSet(passwordEnc) };
}

/** Status layanan setelah aksi manual (isolir sekarang / buka isolir bisa mengubah status ERP). */
function manualPlan(action: NetworkJobAction, status: SubscriptionStatus) {
  try {
    return { ok: true as const, plan: planManualNetworkAction(action, status) };
  } catch (e) {
    return { ok: false as const, reason: (e as Error).message };
  }
}

export const networkRoutes = new Hono<AuthedEnv>()
  /** Mode dry-run & router PPPoE yang akan dipakai worker. */
  .get("/status", canNetwork, async (c) => {
    const settings = await mikrotikSettings();
    const pick = await resolvePppoeRouter(settings);
    const resolved = resolveNetworkMode(settings, pick.ok ? pick.router : null);
    return c.json({
      dryRun: settings.dryRun,
      /** Mode efektif: live hanya bila dry-run global mati DAN router diizinkan live. */
      mode: resolved.mode,
      modeReason: resolved.reason,
      defaultRouterId: settings.defaultRouterId,
      isolateProfile: await isolateProfileSetting(),
      router: pick.ok ? { id: pick.router.id, name: pick.router.name, host: pick.router.host, liveMode: pick.router.liveMode } : null,
      routerProblem: pick.ok ? null : pick.message,
    });
  })

  /**
   * Pratinjau perintah yang akan dijalankan worker untuk aksi ini. Memakai data sintetis (tanpa
   * koneksi ke router), jadi .id yang tampil (*DRY1, ...) hanya contoh.
   */
  .get("/subscriptions/:id/preview", canNetwork, v("param", uuidParam), v("query", ActionQuery), async (c) => {
    const { id } = c.req.valid("param");
    const { action, fromRouter } = c.req.valid("query");
    const sub = await loadSubscription(id);
    const settings = await mikrotikSettings();
    const pick = await resolvePppoeRouter(settings);
    const resolved = resolveNetworkMode(settings, pick.ok ? pick.router : null);
    const isolateProfile = await isolateProfileSetting();

    const manual = manualPlan(action, sub.status);
    const statusAfter: SubscriptionStatus = manual.ok && manual.plan.statusChangeTo ? manual.plan.statusChangeTo : sub.status;
    const packageProfile = sub.packageProfile ?? "";
    const profile = targetProfileFor(action, statusAfter, packageProfile, isolateProfile);
    const input = {
      username: sub.pppoeUsername,
      customerCode: sub.customerCode,
      ...(profile ? { profile } : {}),
      // Pratinjau tidak butuh password asli: perintah selalu disamarkan "***"
      password: sub.hasPassword ? "********" : null,
      disabled: action === "sync_secret" && statusAfter === "suspended",
    };

    let run: { result: Awaited<ReturnType<typeof runPppAction>>; writes: string[] } | null = null;
    let readError: string | null = null;
    if (fromRouter) {
      if (!pick.ok) readError = pick.message;
      else {
        try {
          // Executor dry-run + readFromRouter: hanya perintah baca yang diteruskan ke router
          const conn = routerConnection(pick.router, { connectTimeoutMs: 8_000, commandTimeoutMs: 15_000 });
          run = await runMikrotik(conn, { mode: "dry_run", readFromRouter: true }, (api) => runPppAction(api, action, input));
        } catch (e) {
          readError = e instanceof HTTPException ? e.message : `Router '${pick.router.name}' tidak bisa dibaca: ${describeError(e)}`;
        }
      }
    }
    if (!run) {
      const dry = new DryRunExecutor();
      run = { result: await runPppAction(new MikrotikApi(dry), action, input), writes: dry.preview() };
    }

    return c.json({
      action,
      dryRun: settings.dryRun,
      mode: resolved.mode,
      modeReason: resolved.reason,
      router: pick.ok ? { id: pick.router.id, name: pick.router.name, host: pick.router.host, liveMode: pick.router.liveMode } : null,
      routerProblem: pick.ok ? null : pick.message,
      /** true = selisih dibaca dari router sungguhan (hanya baca); false = data sintetis. */
      fromRouter: fromRouter && readError === null,
      readError,
      allowed: manual.ok,
      blockedReason: manual.ok ? null : manual.reason,
      status: sub.status,
      statusChangeTo: manual.ok ? manual.plan.statusChangeTo : null,
      pppoeUsername: sub.pppoeUsername,
      profile,
      hasPassword: sub.hasPassword,
      commands: run.writes,
      changes: run.result.changes,
      /** Hasil simulasi aksi: ok / not_found / failed (mis. secret belum dikelola ERP). */
      outcome: { status: run.result.status, errorCode: run.result.errorCode ?? null },
      detail: run.result.detail,
    });
  })

  /** Minta aksi jaringan untuk satu layanan. Isolir sekarang / buka isolir ikut mengubah status ERP. */
  .post("/subscriptions/:id/actions", canNetwork, v("param", uuidParam), v("json", ActionBody), async (c) => {
    const { id } = c.req.valid("param");
    const { action, syncPassword } = c.req.valid("json");
    const user = c.get("user");
    assertActionAllowed(action, user);
    const today = todayLocal();
    const now = new Date();

    const outcome = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(subscriptions).where(eq(subscriptions.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
      const manual = manualPlan(action, before.status);
      if (!manual.ok) throw new HTTPException(409, { message: manual.reason });
      const to = manual.plan.statusChangeTo;
      if (!to) return { status: before.status, statusChanged: false };

      let cycleDays = 30;
      if (to === "active" && !before.isFasum && !before.nextDueDate) cycleDays = (await getSetting("billing")).cycleDays;
      const plan = planStatusChange({
        from: before.status,
        to,
        today,
        now,
        isFasum: before.isFasum,
        nextDueDate: before.nextDueDate,
        reason: action === "isolate" ? "Isolir manual (aksi jaringan)" : "Buka isolir manual (aksi jaringan)",
        activation: { cycleDays },
      });
      // Tunda isolir hanya berlaku untuk layanan aktif: hilang begitu layanan diisolir.
      const clearDeferral = plan.status !== "active" && before.isolationDeferredUntil ? CLEAR_DEFERRAL : {};
      const [updated] = await tx
        .update(subscriptions)
        .set({ status: plan.status, ...plan.changes, ...clearDeferral })
        .where(eq(subscriptions.id, id))
        .returning();
      await audit(c, tx, {
        action: "subscription.status",
        entityType: "subscription",
        entityId: id,
        before,
        after: { ...updated, reason: action === "isolate" ? "Isolir sekarang (aksi jaringan)" : "Buka isolir (aksi jaringan)" },
      });
      return { status: updated!.status, statusChanged: true };
    });

    // Setelah commit: worker membaca status terbaru saat menjalankan job
    const queued = await enqueueNetworkJob({
      action,
      subscriptionId: id,
      reason: "manual",
      actorUserId: user.id,
      ...(action === "sync_secret" && syncPassword ? { syncPassword: true } : {}),
    });
    const settings = await mikrotikSettings();
    return c.json({ queued, dryRun: settings.dryRun, action, ...outcome }, queued ? 202 : 200);
  })

  /**
   * Rekonsiliasi: baca /ppp/secret & /ppp/active dari router terdaftar (hanya perintah baca, boleh
   * walau dry-run aktif) lalu bandingkan dengan semua layanan ERP.
   */
  .get("/reconciliation", canNetwork, v("query", z.object({ routerId: z.uuid().optional() })), async (c) => {
    const { routerId } = c.req.valid("query");
    const settings = await mikrotikSettings();
    let router: RouterRow;
    if (routerId) {
      const [found] = await db.select().from(networkDevices).where(eq(networkDevices.id, routerId));
      if (!found) throw new HTTPException(404, { message: "Router tidak ditemukan" });
      router = found;
    } else {
      const pick = await resolvePppoeRouter(settings);
      if (!pick.ok) throw new HTTPException(409, { message: pick.message });
      router = pick.router;
    }
    const conn = routerConnection(router, { connectTimeoutMs: 8_000, commandTimeoutMs: 30_000 });

    let secrets: PppSecret[];
    let sessions: PppActiveSession[];
    try {
      // Executor dry-run + readFromRouter: perintah baca diteruskan ke router, perintah tulis mustahil terkirim
      const { result } = await runMikrotik(conn, { mode: "dry_run", readFromRouter: true }, async (api) => {
        const [s, a] = await Promise.all([api.pppSecret.list(), api.pppActive.list()]);
        return { s, a };
      });
      secrets = result.s;
      sessions = result.a;
    } catch (e) {
      const code = e instanceof RouterOsError ? e.code : "unknown";
      return c.json({ error: `Router '${router.name}' tidak bisa dibaca: ${describeError(e)}`, code }, 502);
    }

    const { rows } = await db.execute<{
      id: string;
      customerId: string;
      customerCode: string;
      customerName: string;
      status: SubscriptionStatus;
      pppoeUsername: string;
      packageProfile: string | null;
    }>(sql`
      select s.id, s.customer_id as "customerId", cu.code as "customerCode", cu.name as "customerName",
             s.status, s.pppoe_username as "pppoeUsername", p.mikrotik_profile as "packageProfile"
      from subscriptions s
      join customers cu on cu.id = s.customer_id
      left join packages p on p.id = s.package_id
      order by s.created_at desc`);

    const isolateProfile = await isolateProfileSetting();
    const result = reconcilePppoe({
      secrets: secrets.map((s) => ({
        name: s.name,
        profile: s.profile,
        disabled: s.disabled,
        service: s.service,
        comment: s.comment,
        managedCode: parseManagedComment(s.comment)?.code ?? null,
      })),
      sessions: sessions.map((s) => ({ name: s.name, address: s.address, uptime: s.uptime })),
      subscriptions: rows,
      isolateProfile,
    });
    const pppoeRouters = (await db.select({ id: networkDevices.id, role: networkDevices.role, active: networkDevices.active }).from(networkDevices)).filter(
      (r) => r.active && r.role === "pppoe_server",
    ).length;

    return c.json({
      router: routerPublic(router),
      mode: resolveNetworkMode(settings, router).mode,
      fetchedAt: new Date().toISOString(),
      dryRun: settings.dryRun,
      isolateProfile,
      billedStatuses: BILLED_STATUSES,
      /** Lebih dari satu router PPPoE: pelanggan router lain ikut terlihat "tanpa secret". */
      multipleRouters: pppoeRouters > 1,
      ...result,
    });
  });
