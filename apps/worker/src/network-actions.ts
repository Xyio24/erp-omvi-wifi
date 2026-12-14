/**
 * Pemroses antrean aksi jaringan MikroTik ("network-actions", diisi apps/api lewat
 * enqueueNetworkAction). Satu job = satu aksi untuk satu layanan:
 *
 *   isolate        profil secret -> profil isolir (pengaturan isolation.isolateProfile) + putus sesi
 *   restore        profil secret -> profil paket (packages.mikrotik_profile) + putus sesi
 *   sync_secret    buat/perbarui secret: nama = username PPPoE, password (didekripsi), profil sesuai
 *                  status, service pppoe, comment = ID pelanggan; ditangguhkan = secret nonaktif
 *   disable_secret nonaktifkan secret + putus sesi
 *   kick_session   putus sesi aktif saja (aksi "Putus sesi" di profil pelanggan)
 *
 * Aturan:
 * - Status layanan di database = sumber kebenaran. Job yang sudah tidak sesuai (mis. isolir yang
 *   keduluan pembayaran) dilewati dan dicatat "skipped", jadi urutan job & percobaan ulang aman.
 * - Pengaturan "mikrotik".dryRun (bawaan true; tidak terbaca = dianggap true): perintah tulis hanya
 *   dicatat. Bila router terdaftar & terjangkau, keadaan router DIBACA supaya pratinjau akurat;
 *   bila tidak, pratinjau memakai data sintetis. Dry-run tidak pernah dicoba ulang.
 * - Live: error koneksi (router mati, timeout, koneksi putus) dicoba ulang oleh BullMQ dengan
 *   backoff; hasil baru dicatat setelah berhasil atau percobaan terakhir. Error lain (login
 *   ditolak, sertifikat tidak cocok, perintah ditolak) langsung dicatat gagal.
 * - Hasil isolate/restore dicatat di isolation_events; aksi lain di audit_logs (network.<aksi>).
 * - Semua aksi idempoten: menjalankan ulang job yang sama aman.
 */
import {
  DEFAULT_ISOLATE_PROFILE,
  DEFAULT_MIKROTIK_SETTINGS,
  NETWORK_ACTION_LABELS,
  NETWORK_ACTION_REASONS,
  NETWORK_JOB_ACTIONS,
  networkActionApplicability,
  pickPppoeRouter,
  targetProfileFor,
  type MikrotikSettings,
  type NetworkActionResult,
  type NetworkJobData,
  type SubscriptionStatus,
} from "@omvi/core";
import { asc, createSecretBox, eq, inArray, type Db } from "@omvi/db";
import {
  auditLogs,
  customers,
  isolationEvents,
  networkDevices,
  packages,
  settings as settingsTable,
  subscriptions,
  user as userTable,
} from "@omvi/db/schema";
import {
  describeError,
  DryRunExecutor,
  isTransientRouterError,
  MikrotikApi,
  RouterOsError,
  runMikrotik,
  runPppAction,
  type PppActionInput,
  type PppActionResult,
  type RouterOsConnectOptions,
} from "@omvi/mikrotik";
import { z } from "zod";

const JobSchema = z.object({
  action: z.enum(NETWORK_JOB_ACTIONS),
  subscriptionId: z.uuid(),
  reason: z.enum(NETWORK_ACTION_REASONS),
  actorUserId: z.string().min(1).max(100).nullish(),
  requestedAt: z.string().optional(),
});

/** Sama dengan skema "mikrotik" di apps/api/src/routes/settings.ts. */
const MikrotikSettingSchema = z.object({
  dryRun: z.boolean(),
  defaultRouterId: z.uuid().nullable().default(null),
});
const IsolationSettingSchema = z.object({ isolateProfile: z.string().trim().min(1) });

/** Placeholder password PPPoE di dry-run: perintah selalu disamarkan, password asli tidak perlu dibuka. */
const DRY_RUN_PASSWORD = "********";
const MAX_DETAIL = 4_000;

export interface NetworkAttempt {
  /** Percobaan ke-n (mulai 1). */
  attempt: number;
  maxAttempts: number;
}

export interface NetworkActionOutcome {
  result: NetworkActionResult;
  detail: string;
  /** Perintah tulis yang dikirim (live) atau yang akan dikirim (dry-run); password disamarkan. */
  commands: string[];
  routerName: string | null;
  /** true = belum dicatat; job harus dilempar ulang supaya BullMQ mencoba lagi (error koneksi). */
  retry: boolean;
}

export interface NetworkActionProcessorOptions {
  db: Db;
  /** OMVI_ENCRYPTION_KEY (base64 32 byte). Kosong = aksi live gagal dengan pesan jelas. */
  encryptionKey?: string | null;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}

type RouterRow = typeof networkDevices.$inferSelect;

interface SubscriptionInfo {
  id: string;
  status: SubscriptionStatus;
  pppoeUsername: string;
  pppoePasswordEnc: string | null;
  customerCode: string;
  packageProfile: string | null;
}

type ConnectionResult = { ok: true; options: RouterOsConnectOptions } | { ok: false; message: string };

function clip(text: string): string {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text;
}

export function createNetworkActionProcessor(opts: NetworkActionProcessorOptions) {
  const { db } = opts;
  const box = opts.encryptionKey ? createSecretBox(opts.encryptionKey) : null;

  async function loadSettings(): Promise<{ mikrotik: MikrotikSettings; isolateProfile: string }> {
    const rows = await db
      .select({ key: settingsTable.key, value: settingsTable.value })
      .from(settingsTable)
      .where(inArray(settingsTable.key, ["mikrotik", "isolation"]));
    const value = (key: string) => rows.find((r) => r.key === key)?.value;
    // Pengaturan tidak ada / rusak = dry-run (aman)
    const mikrotik = MikrotikSettingSchema.safeParse(value("mikrotik")).data ?? { ...DEFAULT_MIKROTIK_SETTINGS };
    const isolateProfile = IsolationSettingSchema.safeParse(value("isolation")).data?.isolateProfile ?? DEFAULT_ISOLATE_PROFILE;
    return { mikrotik, isolateProfile };
  }

  async function loadSubscription(id: string): Promise<SubscriptionInfo | null> {
    const [row] = await db
      .select({
        id: subscriptions.id,
        status: subscriptions.status,
        pppoeUsername: subscriptions.pppoeUsername,
        pppoePasswordEnc: subscriptions.pppoePasswordEnc,
        customerCode: customers.code,
        packageProfile: packages.mikrotikProfile,
      })
      .from(subscriptions)
      .innerJoin(customers, eq(customers.id, subscriptions.customerId))
      .leftJoin(packages, eq(packages.id, subscriptions.packageId))
      .where(eq(subscriptions.id, id));
    return row ?? null;
  }

  function connection(router: RouterRow): ConnectionResult {
    if (!router.username || !router.passwordEnc) return { ok: false, message: `Username/password API router '${router.name}' belum diisi` };
    if (!box) return { ok: false, message: "OMVI_ENCRYPTION_KEY belum diisi di worker; password router tidak bisa dibuka" };
    let password: string;
    try {
      password = box.decrypt(router.passwordEnc);
    } catch {
      return { ok: false, message: `Password router '${router.name}' tidak bisa dibuka (kunci enkripsi berbeda?)` };
    }
    return {
      ok: true,
      options: {
        host: router.host,
        port: router.apiPort,
        tls: router.apiTls ? (router.tlsFingerprint ? { fingerprint256: router.tlsFingerprint } : true) : false,
        username: router.username,
        password,
        ...(opts.connectTimeoutMs !== undefined ? { connectTimeoutMs: opts.connectTimeoutMs } : {}),
        ...(opts.commandTimeoutMs !== undefined ? { commandTimeoutMs: opts.commandTimeoutMs } : {}),
      },
    };
  }

  async function actorOf(userId: string | null | undefined): Promise<{ id: string | null; label: string }> {
    if (!userId) return { id: null, label: "Sistem (antrean jaringan)" };
    const [u] = await db.select({ id: userTable.id, name: userTable.name }).from(userTable).where(eq(userTable.id, userId));
    return u ? { id: u.id, label: u.name } : { id: null, label: "Sistem (antrean jaringan)" };
  }

  /** Catat hasil: isolate/restore -> isolation_events, aksi lain -> audit_logs. */
  async function record(data: NetworkJobData, subscriptionExists: boolean, outcome: NetworkActionOutcome, mode: "dry_run" | "live", attempt: NetworkAttempt) {
    const actor = await actorOf(data.actorUserId);
    if ((data.action === "isolate" || data.action === "restore") && subscriptionExists) {
      await db.insert(isolationEvents).values({
        subscriptionId: data.subscriptionId,
        action: data.action,
        reason: data.reason,
        result: outcome.result,
        detail: outcome.detail,
        actorUserId: actor.id,
      });
      return;
    }
    await db.insert(auditLogs).values({
      actorUserId: actor.id,
      actorLabel: actor.label,
      action: `network.${data.action}`,
      entityType: "subscription",
      entityId: data.subscriptionId,
      after: {
        result: outcome.result,
        mode,
        reason: data.reason,
        router: outcome.routerName,
        detail: outcome.detail,
        commands: outcome.commands,
        attempt: attempt.attempt,
      },
    });
  }

  function describe(result: PppActionResult | null, extra: { note?: string | null; routerName: string | null; commands: string[]; attempt?: NetworkAttempt }): string {
    const parts = [result?.detail ?? ""];
    if (extra.note) parts.push(`(${extra.note})`);
    if (extra.routerName) parts.push(`[router: ${extra.routerName}]`);
    if (extra.attempt && extra.attempt.maxAttempts > 1) parts.push(`[percobaan ${extra.attempt.attempt}/${extra.attempt.maxAttempts}]`);
    if (extra.commands.length) parts.push(`Perintah: ${extra.commands.join(" ; ")}`);
    return clip(parts.filter(Boolean).join(" "));
  }

  /** Jalankan satu job. Tidak melempar error kecuali gagal menulis ke database. */
  async function process(raw: unknown, attempt: NetworkAttempt = { attempt: 1, maxAttempts: 1 }): Promise<NetworkActionOutcome> {
    const parsed = JobSchema.safeParse(raw);
    if (!parsed.success) {
      return { result: "failed", detail: "Data job aksi jaringan tidak valid", commands: [], routerName: null, retry: false };
    }
    const data: NetworkJobData = {
      action: parsed.data.action,
      subscriptionId: parsed.data.subscriptionId,
      reason: parsed.data.reason,
      actorUserId: parsed.data.actorUserId ?? null,
      requestedAt: parsed.data.requestedAt ?? new Date().toISOString(),
    };
    const label = NETWORK_ACTION_LABELS[data.action];

    const sub = await loadSubscription(data.subscriptionId);
    const { mikrotik, isolateProfile } = await loadSettings();
    const mode = mikrotik.dryRun ? "dry_run" : "live";

    const finish = async (outcome: NetworkActionOutcome): Promise<NetworkActionOutcome> => {
      if (!outcome.retry) await record(data, sub !== null, outcome, mode, attempt);
      return outcome;
    };
    const stop = (result: NetworkActionResult, detail: string, routerName: string | null = null) =>
      finish({ result, detail: clip(detail), commands: [], routerName, retry: false });

    if (!sub) return stop("skipped", `${label} dilewati: layanan tidak ditemukan (sudah dihapus)`);
    const applicable = networkActionApplicability(data.action, sub.status);
    if (!applicable.ok) return stop("skipped", `${applicable.reason}. Router tidak diubah.`);

    const packageProfile = sub.packageProfile?.trim() || "";
    const profile = targetProfileFor(data.action, sub.status, packageProfile, isolateProfile);
    if ((data.action === "restore" || data.action === "sync_secret") && !profile) {
      return stop("failed", `${label} gagal: paket layanan belum punya nama profil MikroTik`);
    }

    // Password PPPoE hanya dibuka untuk sinkron secret live; dry-run memakai placeholder (disamarkan).
    let password: string | null = null;
    if (data.action === "sync_secret" && sub.pppoePasswordEnc) {
      if (mode === "dry_run") password = DRY_RUN_PASSWORD;
      else if (!box) return stop("failed", `${label} gagal: OMVI_ENCRYPTION_KEY belum diisi di worker; password PPPoE tidak bisa dibuka`);
      else {
        try {
          password = box.decrypt(sub.pppoePasswordEnc);
        } catch {
          return stop("failed", `${label} gagal: password PPPoE tidak bisa dibuka (kunci enkripsi berbeda?)`);
        }
      }
    }
    const input: PppActionInput = {
      username: sub.pppoeUsername,
      ...(profile ? { profile } : {}),
      password,
      comment: sub.customerCode,
      disabled: data.action === "sync_secret" && sub.status === "suspended",
    };

    const routers = await db.select().from(networkDevices).orderBy(asc(networkDevices.name));
    const pick = pickPppoeRouter(routers, mikrotik.defaultRouterId);

    // ---------------------------------------------------------------- dry-run
    if (mode === "dry_run") {
      let note: string | null = null;
      let run: { result: PppActionResult; writes: string[] } | null = null;
      const routerName = pick.ok ? pick.router.name : null;
      if (!pick.ok) note = `${pick.message}; pratinjau tanpa data router`;
      else {
        const conn = connection(pick.router);
        if (!conn.ok) note = `${conn.message}; pratinjau tanpa data router`;
        else {
          try {
            // Hanya perintah BACA yang diteruskan ke router; perintah tulis dicatat saja
            run = await runMikrotik(conn.options, { mode: "dry_run", readFromRouter: true }, (api) => runPppAction(api, data.action, input));
          } catch (e) {
            note = `router '${pick.router.name}' tidak bisa dibaca: ${describeError(e)}; pratinjau tanpa data router`;
          }
        }
      }
      if (!run) {
        const dry = new DryRunExecutor();
        run = { result: await runPppAction(new MikrotikApi(dry), data.action, input), writes: dry.preview() };
      }
      return finish({
        result: "dry_run",
        detail: describe(run.result, { note, routerName, commands: run.writes }),
        commands: run.writes,
        routerName,
        retry: false,
      });
    }

    // ---------------------------------------------------------------- live
    if (!pick.ok) return stop("failed", `${label} gagal: ${pick.message}. Router tidak diubah.`);
    const router = pick.router;
    const conn = connection(router);
    if (!conn.ok) return stop("failed", `${label} gagal: ${conn.message}. Router tidak diubah.`, router.name);
    const canRetry = attempt.attempt < attempt.maxAttempts;

    try {
      const { result, writes } = await runMikrotik(conn.options, { mode: "live" }, (api) => runPppAction(api, data.action, input));
      const detail = describe(result, { routerName: router.name, commands: writes, attempt });
      if (result.status === "failed" && isTransientRouterError(result.errorCode) && canRetry) {
        return { result: "failed", detail, commands: writes, routerName: router.name, retry: true };
      }
      let status: NetworkActionResult = result.status === "ok" ? "ok" : "failed";
      // Secret tidak ada = pelanggan memang tidak bisa tersambung: tujuan nonaktifkan sudah tercapai
      if (result.status === "not_found" && data.action === "disable_secret") status = "skipped";
      return finish({ result: status, detail, commands: writes, routerName: router.name, retry: false });
    } catch (e) {
      // Gagal membuka koneksi / login (perintah belum ada yang terkirim)
      const code = e instanceof RouterOsError ? e.code : undefined;
      const detail = clip(
        `${label} gagal: router '${router.name}' tidak bisa dihubungi: ${describeError(e)}` +
          (attempt.maxAttempts > 1 ? ` [percobaan ${attempt.attempt}/${attempt.maxAttempts}]` : ""),
      );
      if (isTransientRouterError(code) && canRetry) return { result: "failed", detail, commands: [], routerName: router.name, retry: true };
      return finish({ result: "failed", detail, commands: [], routerName: router.name, retry: false });
    }
  }

  return { process };
}

export type NetworkActionProcessor = ReturnType<typeof createNetworkActionProcessor>;

/** Satu baris log untuk konsol worker. */
export function describeNetworkOutcome(data: unknown, outcome: NetworkActionOutcome): string {
  const action = (data as { action?: string } | null)?.action ?? "?";
  const id = (data as { subscriptionId?: string } | null)?.subscriptionId ?? "?";
  const state = outcome.retry ? "akan dicoba ulang" : outcome.result;
  return `[jaringan] ${action} ${id}: ${state}${outcome.routerName ? ` (${outcome.routerName})` : ""}`;
}
