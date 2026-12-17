/**
 * Pemroses antrean aksi voucher hotspot ("hotspot-actions", diisi apps/api lewat services/hotspot-queue.ts).
 * Satu job = satu baris hotspot_action_runs ({runId}); job berkala "usage-tick" membuat run baca-pemakaian per router.
 *
 *   sync    kirim voucher batch (yang belum ada di router) sebagai user hotspot bertanda "omvi-v:<kode batch>"
 *           secara bertahap, lalu baca ulang router dan cocokkan; hasil dicatat per voucher
 *   retire  tarik voucher: hapus bila belum terjual/dipakai, selain itu nonaktifkan; user non-ERP tidak disentuh
 *   usage   baca uptime/byte semua voucher ERP di router -> status active/used/expired; voucher kedaluwarsa
 *           dinonaktifkan di router
 *
 * Aturan keselamatan (sama dengan antrean jaringan):
 * - Mode live HANYA bila pengaturan mikrotik.dryRun dimatikan DAN router itu diaktifkan live (network_devices.live_mode);
 *   selain itu dry-run: perintah tulis hanya dicatat. Router yang terdaftar & terjangkau tetap DIBACA supaya
 *   pratinjau akurat.
 * - Penulisan lewat lapisan pengaman @omvi/mikrotik (daftar putih; add wajib berkomentar omvi-v:), hasil dibaca ulang,
 *   nama user dibatasi pada user bertanda ERP, tulis dibatasi laju per router.
 * - Dry-run tidak mengubah status voucher di database (voucher tetap "dibuat"); hanya voucher yang belum pernah ke router
 *   boleh langsung ditandai nonaktif saat ditarik.
 * - Nama user (= kode voucher) pada perintah yang dicatat disamarkan.
 * - Error koneksi dicoba ulang oleh BullMQ; aksi idempoten (kirim: "exists"; tarik: "not_found").
 */
import {
  DEFAULT_MIKROTIK_SETTINGS,
  DEFAULT_HOTSPOT_SETTINGS,
  evaluateVoucherUsage,
  HOTSPOT_ACTION_LABELS,
  HOTSPOT_SYNC_CHUNK,
  hotspotSettingsSchema,
  maskVoucherCode,
  maskVoucherCommand,
  resolveNetworkMode,
  routerDurationSeconds,
  voucherComment,
  type HotspotAction,
  type HotspotRunStatus,
  type HotspotSettings,
  type MikrotikSettings,
  type NetworkMode,
  type VoucherStatus,
} from "@omvi/core";
import { and, asc, createSecretBox, desc, eq, inArray, isNull, sql, type Db } from "@omvi/db";
import { auditLogs, hotspotActionRuns, hotspotProfiles, networkDevices, settings as settingsTable, voucherBatches, vouchers } from "@omvi/db/schema";
import {
  addVouchers,
  describeError,
  isTransientVoucherError,
  listVoucherUsers,
  MikrotikApi,
  DryRunExecutor,
  readVoucherUsage,
  retireVoucher,
  runMikrotik,
  verifyVouchers,
  WriteRateLimiter,
  type RouterOsConnectOptions,
  type VoucherSpec,
  type VoucherSyncItem,
} from "@omvi/mikrotik";
import { z } from "zod";

const JobSchema = z.object({ runId: z.uuid() });
const MikrotikSettingSchema = z.object({
  dryRun: z.boolean(),
  defaultRouterId: z.uuid().nullable().default(null),
  // Hanya agar tipenya sama dengan MikrotikSettings; voucher hotspot punya batas tulis sendiri (maxWrites 600)
  writeRateLimitPerMinute: z.number().int().catch(DEFAULT_MIKROTIK_SETTINGS.writeRateLimitPerMinute),
});

const MAX_COMMANDS = 200;
const MAX_ERROR = 1_500;
const MAX_FAILURES = 50;

export interface HotspotAttempt {
  attempt: number;
  maxAttempts: number;
}

export interface HotspotActionOutcome {
  runId: string | null;
  status: HotspotRunStatus;
  detail: string;
  /** true = belum dicatat; job dilempar ulang supaya BullMQ mencoba lagi (error koneksi). */
  retry: boolean;
}

export interface HotspotActionProcessorOptions {
  db: Db;
  /** OMVI_ENCRYPTION_KEY (base64 32 byte). Kosong = aksi yang butuh kredensial/kode voucher gagal dengan pesan jelas. */
  encryptionKey?: string | null;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  /** Batas perintah tulis per router per jendela (default 600 per menit; voucher dikirim banyak sekaligus). */
  rateLimit?: { maxWrites?: number; windowMs?: number; maxWaitMs?: number };
  now?: () => Date;
}

type RouterRow = typeof networkDevices.$inferSelect;
type RunRow = typeof hotspotActionRuns.$inferSelect;
type VoucherJoined = {
  id: string;
  batchId: string;
  batchCode: string;
  batchStatus: string;
  codeEnc: string;
  status: VoucherStatus;
  syncedAt: Date | null;
  retireRequestedAt: Date | null;
  firstUsedAt: Date | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  usedUptimeSec: number;
  usedBytes: number;
  mikrotikProfile: string;
  serverName: string | null;
  uptimeLimit: string | null;
  quotaBytes: number | null;
  validityDays: number | null;
};

interface Execution<T> {
  mode: NetworkMode;
  result: T;
  writes: string[];
  /** Catatan kenapa dry-run / router tidak dibaca. */
  note: string | null;
}

function clip(text: string, max = MAX_ERROR): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function createHotspotActionProcessor(opts: HotspotActionProcessorOptions) {
  const { db } = opts;
  const now = opts.now ?? (() => new Date());
  const box = opts.encryptionKey ? createSecretBox(opts.encryptionKey) : null;
  const limiters = new Map<string, WriteRateLimiter>();

  function limiterFor(routerId: string): WriteRateLimiter {
    let limiter = limiters.get(routerId);
    if (!limiter) {
      limiter = new WriteRateLimiter({ maxWrites: 600, maxWaitMs: 60_000, ...(opts.rateLimit ?? {}) });
      limiters.set(routerId, limiter);
    }
    return limiter;
  }

  async function loadSettings(): Promise<{ mikrotik: MikrotikSettings; hotspot: HotspotSettings }> {
    const rows = await db
      .select({ key: settingsTable.key, value: settingsTable.value })
      .from(settingsTable)
      .where(inArray(settingsTable.key, ["mikrotik", "hotspot"]));
    const value = (key: string) => rows.find((r) => r.key === key)?.value;
    // Pengaturan tidak ada / rusak = dry-run (aman)
    const mikrotik = MikrotikSettingSchema.safeParse(value("mikrotik")).data ?? { ...DEFAULT_MIKROTIK_SETTINGS };
    const hotspot = hotspotSettingsSchema.safeParse(value("hotspot")).data ?? { ...DEFAULT_HOTSPOT_SETTINGS };
    return { mikrotik, hotspot };
  }

  function connection(router: RouterRow): { ok: true; options: RouterOsConnectOptions } | { ok: false; message: string } {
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

  /**
   * Jalankan `fn` terhadap router: live bila mode live; dry-run membaca router asli bila terdaftar & terjangkau,
   * selain itu memakai data sintetis. Error koneksi di live dilempar ke pemanggil (diputuskan retry/gagal).
   */
  async function execute<T>(router: RouterRow, mode: NetworkMode, modeNote: string | null, fn: (api: MikrotikApi) => Promise<T>, readOnly = false): Promise<Execution<T>> {
    const conn = connection(router);
    if (mode === "live") {
      if (!conn.ok) throw new HotspotRefusal(conn.message);
      const r = await runMikrotik(conn.options, { mode: "live", rateLimiter: limiterFor(router.id) }, fn);
      return { mode, result: r.result, writes: r.writes, note: null };
    }
    let note = modeNote ? `dry-run: ${modeNote}` : null;
    if (conn.ok) {
      try {
        const r = await runMikrotik(conn.options, { mode: "dry_run", readFromRouter: true }, fn);
        return { mode, result: r.result, writes: r.writes, note };
      } catch (e) {
        if (readOnly) throw e;
        note = [note, `router '${router.name}' tidak bisa dibaca: ${describeError(e)}; pratinjau tanpa data router`].filter(Boolean).join("; ");
      }
    } else {
      note = [note, `${conn.message}; pratinjau tanpa data router`].filter(Boolean).join("; ");
    }
    if (readOnly) throw new HotspotRefusal(`Router tidak bisa dibaca: ${note ?? "kredensial belum lengkap"}`);
    const dry = new DryRunExecutor();
    return { mode, result: await fn(new MikrotikApi(dry)), writes: dry.preview(), note };
  }

  /** Hasil execute() tanpa melempar: pemanggil memutuskan retry/gagal lewat failExecution. */
  async function attemptExec<T>(...args: Parameters<typeof execute<T>>): Promise<{ ok: true; value: Execution<T> } | { ok: false; error: unknown }> {
    try {
      return { ok: true, value: await execute<T>(...args) };
    } catch (error) {
      return { ok: false, error };
    }
  }

  function decryptCode(codeEnc: string): string {
    if (!box) throw new HotspotRefusal("OMVI_ENCRYPTION_KEY belum diisi di worker; kode voucher tidak bisa dibuka");
    return box.decrypt(codeEnc);
  }

  async function loadVouchers(where: ReturnType<typeof and>): Promise<VoucherJoined[]> {
    return db
      .select({
        id: vouchers.id,
        batchId: vouchers.batchId,
        batchCode: voucherBatches.code,
        batchStatus: voucherBatches.status,
        codeEnc: vouchers.codeEnc,
        status: vouchers.status,
        syncedAt: vouchers.syncedAt,
        retireRequestedAt: vouchers.retireRequestedAt,
        firstUsedAt: vouchers.firstUsedAt,
        expiresAt: vouchers.expiresAt,
        lastUsedAt: vouchers.lastUsedAt,
        usedUptimeSec: vouchers.usedUptimeSec,
        usedBytes: vouchers.usedBytes,
        mikrotikProfile: hotspotProfiles.mikrotikProfile,
        serverName: hotspotProfiles.serverName,
        uptimeLimit: hotspotProfiles.uptimeLimit,
        quotaBytes: hotspotProfiles.quotaBytes,
        validityDays: hotspotProfiles.validityDays,
      })
      .from(vouchers)
      .innerJoin(voucherBatches, eq(voucherBatches.id, vouchers.batchId))
      .innerJoin(hotspotProfiles, eq(hotspotProfiles.id, vouchers.profileId))
      .where(where)
      .orderBy(asc(voucherBatches.code), asc(vouchers.seq)) as Promise<VoucherJoined[]>;
  }

  const idsOf = (run: RunRow): string[] | null => {
    const raw = (run.params as { voucherIds?: unknown }).voucherIds;
    return Array.isArray(raw) && raw.every((x) => typeof x === "string") ? (raw as string[]) : null;
  };

  async function finish(run: RunRow, mode: NetworkMode | null, status: HotspotRunStatus, detail: string, extra: { commands?: string[]; result?: Record<string, unknown> | null; error?: string | null } = {}): Promise<HotspotActionOutcome> {
    const commands = (extra.commands ?? []).map((c) => maskVoucherCommand(c));
    await db
      .update(hotspotActionRuns)
      .set({
        status,
        mode,
        commands: commands.slice(0, MAX_COMMANDS),
        result: { ...(extra.result ?? {}), detail: clip(detail), ...(commands.length > MAX_COMMANDS ? { commandsOmitted: commands.length - MAX_COMMANDS } : {}) },
        error: extra.error ? clip(extra.error) : status === "failed" ? clip(detail) : null,
        finishedAt: now(),
      })
      .where(eq(hotspotActionRuns.id, run.id));
    await db.insert(auditLogs).values({
      actorUserId: run.actorUserId,
      actorLabel: run.actorLabel,
      action: `hotspot.${run.action}`,
      entityType: "hotspot_action_run",
      entityId: run.id,
      after: { status, mode, detail: clip(detail, 500), batchId: run.batchId },
    });
    return { runId: run.id, status, detail: clip(detail), retry: false };
  }

  // ---------------------------------------------------------------------------------------------
  // sync
  // ---------------------------------------------------------------------------------------------

  async function runSync(run: RunRow, router: RouterRow, mode: NetworkMode, modeNote: string | null, hotspot: HotspotSettings, attempt: HotspotAttempt): Promise<HotspotActionOutcome> {
    const ids = idsOf(run);
    const candidates = await loadVouchers(
      and(
        ids ? inArray(vouchers.id, ids) : eq(vouchers.batchId, run.batchId!),
        eq(vouchers.routerId, router.id),
        inArray(vouchers.status, ["generated", "sold"]),
        isNull(vouchers.syncedAt),
        isNull(vouchers.retireRequestedAt),
        eq(voucherBatches.status, "active"),
      ),
    );
    if (!candidates.length) return finish(run, mode, "skipped", "Tidak ada voucher yang perlu dikirim ke router (semua sudah terkirim, ditarik, atau batch dibatalkan).");

    const specs: (VoucherSpec & { voucherId: string })[] = candidates.map((v) => {
      const code = decryptCode(v.codeEnc);
      return {
        voucherId: v.id,
        name: code,
        password: code,
        profile: v.mikrotikProfile,
        server: v.serverName ?? (hotspot.server || null),
        limitUptime: v.uptimeLimit,
        limitBytesTotal: v.quotaBytes,
        comment: voucherComment(v.batchCode),
      };
    });

    const attemptSync = await attemptExec(router, mode, modeNote, async (api) => {
      // Semua user hotspot (bukan hanya yang bertanda ERP) supaya nama yang dipakai user lain terdeteksi sebelum menulis
      const existing = await api.hotspotUser.list();
      const items: VoucherSyncItem[] = [];
      for (let i = 0; i < specs.length; i += HOTSPOT_SYNC_CHUNK) {
        items.push(...(await addVouchers(api, specs.slice(i, i + HOTSPOT_SYNC_CHUNK), existing)));
      }
      // Baca ulang router (hanya bermakna live) dan cocokkan semua yang ditulis
      const verified = api.dryRun ? new Set<string>() : await verifyVouchers(api, specs.filter((_, idx) => items[idx]!.status === "added" || items[idx]!.status === "exists"));
      return items.map((it) => ({ ...it, verified: api.dryRun ? false : verified.has(it.name) }));
    });

    if (!attemptSync.ok) return failExecution(run, mode, attemptSync.error, attempt, router);
    const exec = attemptSync.value;
    const items = exec.result;
    const counts = { added: 0, exists: 0, conflict: 0, failed: 0 };
    for (const it of items) counts[it.status]++;

    if (exec.mode === "dry_run") {
      const detail = `Simulasi (dry-run): ${counts.added} voucher akan ditambahkan, ${counts.exists} sudah ada, ${counts.conflict} bentrok, ${counts.failed} ditolak. Router tidak diubah.${exec.note ? ` (${exec.note})` : ""}`;
      return finish(run, "dry_run", "dry_run", detail, { commands: exec.writes, result: { counts, total: items.length, router: router.name, failures: failuresOf(items) } });
    }

    const okIds: string[] = [];
    const bad: { id: string; message: string }[] = [];
    items.forEach((it, idx) => {
      const spec = specs[idx]!;
      if ((it.status === "added" && it.verified) || it.status === "exists") okIds.push(spec.voucherId);
      else bad.push({ id: spec.voucherId, message: it.status === "added" ? "ditulis tetapi tidak cocok saat dibaca ulang" : it.detail });
    });
    if (okIds.length) {
      await db
        .update(vouchers)
        .set({ syncedAt: now(), syncError: null, status: sql`case when ${vouchers.status} = 'generated' then 'synced' else ${vouchers.status} end` })
        .where(inArray(vouchers.id, okIds));
    }
    for (const b of bad) await db.update(vouchers).set({ syncError: clip(b.message, 300) }).where(eq(vouchers.id, b.id));

    const status: HotspotRunStatus = bad.length === 0 ? "ok" : okIds.length > 0 ? "partial" : "failed";
    const detail = `${okIds.length} dari ${items.length} voucher terkirim dan terverifikasi di router '${router.name}'${bad.length ? `; ${bad.length} gagal/bentrok` : ""}.`;
    return finish(run, "live", status, detail, { commands: exec.writes, result: { counts, total: items.length, verified: okIds.length, router: router.name, failures: failuresOf(items) } });
  }

  function failuresOf(items: readonly VoucherSyncItem[]) {
    return items
      .filter((i) => i.status === "conflict" || i.status === "failed")
      .slice(0, MAX_FAILURES)
      .map((i) => ({ name: maskVoucherCode(i.name), status: i.status, detail: i.detail }));
  }

  // ---------------------------------------------------------------------------------------------
  // retire
  // ---------------------------------------------------------------------------------------------

  async function runRetire(run: RunRow, router: RouterRow, mode: NetworkMode, modeNote: string | null, hotspot: HotspotSettings, attempt: HotspotAttempt): Promise<HotspotActionOutcome> {
    const ids = idsOf(run);
    const rows = await loadVouchers(
      and(
        ids ? inArray(vouchers.id, ids) : and(eq(vouchers.batchId, run.batchId!), sql`${vouchers.retireRequestedAt} is not null`),
        eq(vouchers.routerId, router.id),
        sql`${vouchers.status} <> 'disabled'`,
      ),
    );
    if (!rows.length) return finish(run, mode, "skipped", "Tidak ada voucher yang perlu ditarik (semua sudah nonaktif).");

    // Voucher yang belum pernah dikirim ke router tidak ada di router: cukup ditandai nonaktif
    const neverSynced = rows.filter((r) => !r.syncedAt);
    const onRouter = mode === "live" ? rows : rows.filter((r) => r.syncedAt);
    const neverIds = mode === "live" ? [] : neverSynced.map((r) => r.id);

    const results: { id: string; name: string; status: string; detail: string; ok: boolean }[] = [];
    let writes: string[] = [];
    let note: string | null = null;
    let effectiveMode: NetworkMode = mode;
    if (onRouter.length) {
      const attemptRetire = await attemptExec(router, mode, modeNote, async (api) => {
        const out: typeof results = [];
        for (const v of onRouter) {
          const name = decryptCode(v.codeEnc);
          const r = await retireVoucher(api, { name, server: v.serverName ?? (hotspot.server || null), unsold: v.status === "generated" || v.status === "synced" });
          out.push({ id: v.id, name, status: r.status, detail: r.detail, ok: r.status === "removed" || r.status === "disabled" || r.status === "unchanged" || r.status === "not_found" });
        }
        // "Tidak ada" pada server yang dituju belum berarti tidak ada di router (server bisa berubah setelah
        // voucher dikirim): periksa menurut nama di semua server; bila ada, jangan anggap selesai.
        if (!api.dryRun && out.some((o) => o.status === "not_found")) {
          const present = new Set((await listVoucherUsers(api)).map((u) => u.name));
          for (const o of out) {
            if (o.status === "not_found" && present.has(o.name)) {
              o.ok = false;
              o.detail = "tidak ada di server hotspot yang dituju, tetapi user bertanda voucher ERP dengan nama itu masih ada di server lain; tidak disentuh";
            }
          }
        }
        return out;
      });
      if (!attemptRetire.ok) return failExecution(run, mode, attemptRetire.error, attempt, router);
      const exec = attemptRetire.value;
      results.push(...exec.result);
      writes = exec.writes;
      note = exec.note;
      effectiveMode = exec.mode;
    }

    const doneIds = effectiveMode === "live" ? results.filter((r) => r.ok).map((r) => r.id) : neverIds;
    if (doneIds.length) {
      await db
        .update(vouchers)
        .set({ status: "disabled", disabledAt: now(), retireRequestedAt: null, syncError: null })
        .where(inArray(vouchers.id, doneIds));
    }
    for (const r of results.filter((x) => !x.ok && effectiveMode === "live")) {
      await db.update(vouchers).set({ syncError: clip(r.detail, 300) }).where(eq(vouchers.id, r.id));
    }

    const counts: Record<string, number> = {};
    for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const failures = results.filter((r) => !r.ok).slice(0, MAX_FAILURES).map((r) => ({ name: maskVoucherCode(r.name), status: r.status, detail: r.detail }));

    if (effectiveMode === "dry_run") {
      const detail = `Simulasi (dry-run): ${onRouter.length} voucher di router akan ditarik, ${neverIds.length} yang belum pernah dikirim langsung ditandai nonaktif. Router tidak diubah.${note ? ` (${note})` : ""}`;
      return finish(run, "dry_run", "dry_run", detail, { commands: writes, result: { counts, markedDisabled: neverIds.length, router: router.name, failures } });
    }
    const bad = results.length - results.filter((r) => r.ok).length;
    const status: HotspotRunStatus = bad === 0 ? "ok" : doneIds.length > 0 ? "partial" : "failed";
    return finish(run, "live", status, `${doneIds.length} dari ${rows.length} voucher ditarik dari router '${router.name}'${bad ? `; ${bad} gagal` : ""}.`, {
      commands: writes,
      result: { counts, markedDisabled: doneIds.length, router: router.name, failures },
    });
  }

  // ---------------------------------------------------------------------------------------------
  // usage
  // ---------------------------------------------------------------------------------------------

  async function runUsage(run: RunRow, router: RouterRow, mode: NetworkMode, modeNote: string | null, hotspot: HotspotSettings, attempt: HotspotAttempt): Promise<HotspotActionOutcome> {
    const rows = await loadVouchers(and(eq(vouchers.routerId, router.id), inArray(vouchers.status, ["synced", "sold", "active"]), sql`${vouchers.syncedAt} is not null`));
    if (!rows.length) return finish(run, mode, "skipped", "Tidak ada voucher di router ini yang perlu dipantau.");

    const byCode = new Map<string, VoucherJoined>();
    for (const r of rows) byCode.set(decryptCode(r.codeEnc), r);

    const at = now();
    type Change = { id: string; set: Partial<typeof vouchers.$inferInsert>; status: VoucherStatus; disable: { name: string; server: string | null } | null };
    const attemptUsage = await attemptExec(
      router,
      mode,
      modeNote,
      async (api) => {
        const usage = await readVoucherUsage(api);
        const changes: Change[] = [];
        const seen = new Set<string>();
        for (const u of usage) {
          const v = byCode.get(u.name);
          if (!v) continue;
          seen.add(u.name);
          const r = evaluateVoucherUsage(
            { status: v.status, usedUptimeSec: v.usedUptimeSec, usedBytes: v.usedBytes, firstUsedAt: v.firstUsedAt, expiresAt: v.expiresAt, lastUsedAt: v.lastUsedAt },
            { limitUptimeSec: routerDurationSeconds(v.uptimeLimit), limitBytes: v.quotaBytes, validityDays: v.validityDays },
            { uptimeSec: u.uptimeSec, bytes: u.bytes, disabled: u.disabled },
            at,
          );
          if (r.changed) {
            changes.push({
              id: v.id,
              status: r.status,
              set: { status: r.status, usedUptimeSec: r.usedUptimeSec, usedBytes: r.usedBytes, firstUsedAt: r.firstUsedAt, expiresAt: r.expiresAt, lastUsedAt: r.lastUsedAt },
              disable: r.disableOnRouter ? { name: u.name, server: v.serverName ?? (hotspot.server || null) } : null,
            });
          }
        }
        // Voucher kedaluwarsa masih aktif di router: nonaktifkan (hanya user bertanda ERP; dry-run hanya dicatat)
        const disabled: string[] = [];
        for (const ch of changes) {
          if (!ch.disable) continue;
          const r = await retireVoucher(api, { name: ch.disable.name, server: ch.disable.server, unsold: false });
          if (r.status === "disabled" || r.status === "unchanged") disabled.push(ch.id);
        }
        return { changes, missing: rows.length - seen.size, disabled };
      },
      true,
    );
    if (!attemptUsage.ok) return failExecution(run, mode, attemptUsage.error, attempt, router);
    const exec = attemptUsage.value;

    // Pemakaian hanyalah hasil BACA; aman disimpan juga pada dry-run. Pengecualian: voucher kedaluwarsa yang
    // user-nya belum terbukti nonaktif di router tetap "active" supaya dievaluasi lagi pada pemantauan berikutnya
    // (dry-run atau penonaktifan gagal); status "expired" tidak pernah dipantau lagi.
    const disabledIds = new Set(exec.mode === "live" ? exec.result.disabled : []);
    const byStatus: Record<string, number> = {};
    for (const ch of exec.result.changes) {
      const pendingDisable = ch.disable !== null && !disabledIds.has(ch.id);
      const status = pendingDisable ? "active" : ch.status;
      await db.update(vouchers).set({ ...ch.set, status }).where(eq(vouchers.id, ch.id));
      byStatus[status] = (byStatus[status] ?? 0) + 1;
    }
    const pendingCount = exec.result.changes.filter((c) => c.disable !== null && !disabledIds.has(c.id)).length;
    const detail = `${rows.length} voucher dipantau di '${router.name}': ${exec.result.changes.length} berubah${exec.result.missing ? `, ${exec.result.missing} tidak ditemukan di router` : ""}${disabledIds.size ? `, ${disabledIds.size} kedaluwarsa dinonaktifkan` : ""}${pendingCount ? `, ${pendingCount} kedaluwarsa belum dinonaktifkan di router (${exec.mode === "live" ? "gagal, dicoba lagi pada pemantauan berikutnya" : "dry-run"})` : ""}.`;
    return finish(run, exec.mode, exec.mode === "dry_run" && exec.writes.length ? "dry_run" : "ok", detail, {
      commands: exec.writes,
      result: { monitored: rows.length, changed: exec.result.changes.length, byStatus, missing: exec.result.missing, router: router.name },
    });
  }

  // ---------------------------------------------------------------------------------------------

  async function failExecution(run: RunRow, mode: NetworkMode, error: unknown, attempt: HotspotAttempt, router: RouterRow): Promise<HotspotActionOutcome> {
    const label = HOTSPOT_ACTION_LABELS[run.action];
    // Pemantauan terjadwal pada router yang belum bisa dibaca (dry-run, kredensial belum diisi): lewati, bukan gagal
    if (error instanceof HotspotRefusal && run.action === "usage" && mode === "dry_run") return finish(run, mode, "skipped", `${label} dilewati: ${error.message}`);
    if (error instanceof HotspotRefusal) return finish(run, mode, "failed", `${label} gagal: ${error.message}. Router tidak diubah.`);
    const detail = clip(`${label} gagal: router '${router.name}' tidak bisa dihubungi atau menolak: ${describeError(error)}${attempt.maxAttempts > 1 ? ` [percobaan ${attempt.attempt}/${attempt.maxAttempts}]` : ""}`);
    if (isTransientVoucherError(error) && attempt.attempt < attempt.maxAttempts) {
      await db.update(hotspotActionRuns).set({ attempts: attempt.attempt, error: detail }).where(eq(hotspotActionRuns.id, run.id));
      return { runId: run.id, status: "running", detail, retry: true };
    }
    return finish(run, mode, "failed", detail);
  }

  /** Jalankan satu job. Tidak melempar error kecuali gagal menulis ke database. */
  async function process(raw: unknown, attempt: HotspotAttempt = { attempt: 1, maxAttempts: 1 }): Promise<HotspotActionOutcome> {
    const parsed = JobSchema.safeParse(raw);
    if (!parsed.success) return { runId: null, status: "failed", detail: "Data job hotspot tidak valid", retry: false };

    // Klaim atomik: hanya satu pekerja yang memproses baris yang masih "queued" (atau "running" saat percobaan ulang)
    const [run] = await db
      .update(hotspotActionRuns)
      .set({ status: "running", startedAt: now(), attempts: attempt.attempt })
      .where(and(eq(hotspotActionRuns.id, parsed.data.runId), inArray(hotspotActionRuns.status, ["queued", "running"])))
      .returning();
    if (!run) return { runId: parsed.data.runId, status: "skipped", detail: "Aksi hotspot tidak ditemukan atau sudah diproses", retry: false };

    const [router] = await db.select().from(networkDevices).where(eq(networkDevices.id, run.routerId));
    if (!router) return finish(run, null, "failed", "Router tidak ditemukan");
    const { mikrotik, hotspot } = await loadSettings();
    // Live hanya bila dry-run global mati DAN router diaktifkan live (dry-run menang)
    const resolved = resolveNetworkMode(mikrotik, router);
    try {
      if (run.action === "sync") return await runSync(run, router, resolved.mode, resolved.reason, hotspot, attempt);
      if (run.action === "retire") return await runRetire(run, router, resolved.mode, resolved.reason, hotspot, attempt);
      return await runUsage(run, router, resolved.mode, resolved.reason, hotspot, attempt);
    } catch (e) {
      return failExecution(run, resolved.mode, e, attempt, router);
    }
  }

  /**
   * Pemicu berkala: untuk setiap router yang punya voucher di router, buat run "usage" bila jarak sejak run
   * terakhir sudah lewat pengaturan hotspot.usageIntervalMinutes (0 = mati) lalu proses.
   */
  async function tick(attempt: HotspotAttempt = { attempt: 1, maxAttempts: 1 }): Promise<HotspotActionOutcome[]> {
    const { hotspot } = await loadSettings();
    if (hotspot.usageIntervalMinutes <= 0) return [];
    const routers = await db
      .selectDistinct({ routerId: vouchers.routerId })
      .from(vouchers)
      .where(and(inArray(vouchers.status, ["synced", "sold", "active"]), sql`${vouchers.syncedAt} is not null`));
    const outcomes: HotspotActionOutcome[] = [];
    for (const { routerId } of routers) {
      const [last] = await db
        .select({ createdAt: hotspotActionRuns.createdAt })
        .from(hotspotActionRuns)
        .where(and(eq(hotspotActionRuns.routerId, routerId), eq(hotspotActionRuns.action, "usage")))
        .orderBy(desc(hotspotActionRuns.createdAt))
        .limit(1);
      if (last && now().getTime() - last.createdAt.getTime() < hotspot.usageIntervalMinutes * 60_000) continue;
      const [run] = await db.insert(hotspotActionRuns).values({ action: "usage" satisfies HotspotAction, routerId, actorLabel: "Sistem (pemantauan hotspot)" }).returning({ id: hotspotActionRuns.id });
      outcomes.push(await process({ runId: run!.id }, attempt));
    }
    return outcomes;
  }

  return { process, tick };
}

export type HotspotActionProcessor = ReturnType<typeof createHotspotActionProcessor>;

/** Penolakan yang bukan error router (kredensial belum diisi, kunci enkripsi hilang). */
class HotspotRefusal extends Error {
  override name = "HotspotRefusal";
}

/** Satu baris log untuk konsol worker. */
export function describeHotspotOutcome(data: unknown, outcome: HotspotActionOutcome): string {
  const id = (data as { runId?: string } | null)?.runId ?? "?";
  return `[hotspot] ${id}: ${outcome.retry ? "akan dicoba ulang" : outcome.status} - ${outcome.detail.slice(0, 160)}`;
}
