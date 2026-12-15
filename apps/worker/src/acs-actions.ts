/**
 * Pemroses antrean aksi GenieACS (TR-069) ("acs-actions", diisi apps/api lewat services/acs.ts) dan sinkron
 * berkala perangkat dari NBI ke tabel acs_devices. Satu job = satu baris acs_action_runs ({runId}) atau satu
 * denyut penjadwal ({tick}).
 *
 *   test_connection  baca daftar perangkat (1 baris) untuk memastikan NBI & kredensial benar
 *   sync             salin SEMUA perangkat dari NBI ke acs_devices dan tautkan ke layanan (SN ONT / username PPPoE)
 *   refresh          minta ONT melaporkan ulang WiFi/klien/WAN, lalu salin satu perangkat
 *   reboot           reboot ONT lewat tugas ACS
 *   wifi             ganti SSID/password WiFi lewat tugas setParameterValues (hanya parameter di daftar putih)
 *
 * Aturan:
 * - Integrasi mati = job gagal dengan pesan jelas. Aksi baca (tes, sinkron, segarkan) tidak mengubah apa pun di ONT.
 * - Aksi tulis (reboot, wifi) hanya dikirim bila liveWrites menyala. Selain itu DRY-RUN: tidak ada permintaan tulis
 *   ke NBI (klien dibuat hanya-baca sehingga tugas tulis ditolak SEBELUM jaringan); ganti WiFi tetap membaca
 *   perangkat untuk memastikan perubahan layak dan mencatat nama parameter (tanpa nilai) yang akan ditulis.
 * - Aksi tulis TIDAK diulang otomatis; run yang ditinggal "running" dianggap hasilnya tidak pasti.
 * - factoryReset/download tidak pernah dipakai. Password WiFi tidak pernah masuk hasil, error, atau audit.
 * - Alamat NBI divalidasi ulang (jaringan lokal) sebelum dipanggil; kredensial dari baris pengaturan terenkripsi.
 */
import {
  ACS_ACTION_LABELS,
  ACS_ACTIONS,
  ACS_CREDENTIALS_KEY,
  ACS_MANUAL_UNLINK_NOTE,
  ACS_SYNC_STATE_KEY,
  ACS_WRITE_STALE_MS,
  acsNbiUrlIssue,
  isAcsWriteAction,
  matchAcsDevice,
  parseGenieacsSettings,
  resolveAcsMode,
  type AcsAction,
  type AcsLinkCandidate,
  type AcsLinkSource,
  type AcsMode,
  type AcsRunStatus,
  type GenieacsSettings,
} from "@omvi/core";
import { and, createSecretBox, eq, inArray, sql, type Db } from "@omvi/db";
import { acsActionRuns, acsDevices, auditLogs, onuDevices, settings as settingsTable, subscriptions } from "@omvi/db/schema";
import { GenieAcsError, createGenieAcsClient, planWifiChange, pppoeUsernamesOf, refreshParameterNames, summarizeDevice, textAt, type GenieAcsClient, type RawDevice } from "@omvi/genieacs";
import { z } from "zod";

const JobSchema = z.union([z.object({ runId: z.uuid() }), z.object({ tick: z.literal(true) })]);

const CredentialsSchema = z.object({ usernameEnc: z.string().nullish(), passwordEnc: z.string().nullish() });
const WifiParams = z.object({
  acsId: z.string().min(1),
  band: z.enum(["all", "2.4", "5"]),
  ssid: z.string().nullish(),
  passwordChanged: z.boolean().optional(),
});
const RebootParams = z.object({ acsId: z.string().min(1) });
const WifiSecret = z.object({ password: z.string().min(1).optional() });

const PAGE_SIZE = 200;
/** Batas pengaman jumlah perangkat yang disalin dalam satu sinkron. */
const MAX_DEVICES = 20_000;
const MAX_ERROR = 1_500;
const MAX_NOTE = 300;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

type RunRow = typeof acsActionRuns.$inferSelect;
type DeviceRow = typeof acsDevices.$inferSelect;

export interface AcsActionOutcome {
  runId: string | null;
  status: AcsRunStatus;
  detail: string;
  /** Selalu false: aksi ACS tidak dicoba ulang otomatis (pembacaan diulang jadwal berikutnya). */
  retry: false;
}

export interface AcsActionProcessorOptions {
  db: Db;
  /** OMVI_ENCRYPTION_KEY (base64 32 byte). Kosong = kredensial NBI terenkripsi tidak bisa dibuka. */
  encryptionKey?: string | null;
  /** Batas waktu satu permintaan NBI (ms). */
  timeoutMs?: number;
  /** Berapa lama NBI menunggu ONT menjawab tugas (ms). */
  taskWaitMs?: number;
  now?: () => Date;
}

class ActionFailure extends Error {
  constructor(
    message: string,
    readonly extra: { result?: Record<string, unknown> } = {},
  ) {
    super(message);
  }
}

export interface SyncReport {
  total: number;
  created: number;
  updated: number;
  linked: number;
  conflicts: number;
  unlinked: number;
}

export function createAcsActionProcessor(opts: AcsActionProcessorOptions) {
  const { db } = opts;
  const box = opts.encryptionKey ? createSecretBox(opts.encryptionKey) : null;
  const now = opts.now ?? (() => new Date());
  const timeoutMs = opts.timeoutMs ?? 15_000;

  async function loadSettings(): Promise<GenieacsSettings> {
    const [row] = await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, "genieacs"));
    return parseGenieacsSettings(row?.value);
  }

  async function loadCredentials(): Promise<{ username: string; password: string } | null> {
    const [row] = await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, ACS_CREDENTIALS_KEY));
    const parsed = CredentialsSchema.safeParse(row?.value);
    if (!parsed.success || !parsed.data.usernameEnc) return null;
    if (!box) throw new ActionFailure("OMVI_ENCRYPTION_KEY belum diisi di worker; kredensial NBI tidak bisa dibuka");
    try {
      return { username: box.decrypt(parsed.data.usernameEnc), password: parsed.data.passwordEnc ? box.decrypt(parsed.data.passwordEnc) : "" };
    } catch {
      throw new ActionFailure("Kredensial NBI tidak bisa dibuka (kunci enkripsi berbeda?); isi ulang di Pengaturan > GenieACS");
    }
  }

  /** Klien NBI. `readOnly` menolak semua tugas tulis sebelum ada permintaan jaringan (dry-run). */
  async function makeClient(settings: GenieacsSettings, readOnly: boolean): Promise<GenieAcsClient> {
    const issue = acsNbiUrlIssue(settings.nbiUrl);
    if (!settings.nbiUrl || issue) throw new ActionFailure(`Alamat NBI GenieACS tidak sah: ${issue ?? "belum diisi"}`);
    const creds = await loadCredentials();
    return createGenieAcsClient({
      baseUrl: settings.nbiUrl,
      username: creds?.username ?? null,
      password: creds?.password ?? null,
      timeoutMs,
      readOnly,
    });
  }

  // -------------------------------------------------------------------------------------------
  // Sinkron perangkat + penautan
  // -------------------------------------------------------------------------------------------

  async function loadLinkCandidates(): Promise<AcsLinkCandidate[]> {
    const rows = await db
      .select({ subscriptionId: subscriptions.id, pppoeUsername: subscriptions.pppoeUsername, gponSn: onuDevices.gponSn })
      .from(subscriptions)
      .leftJoin(onuDevices, eq(onuDevices.id, subscriptions.onuDeviceId))
      .where(sql`${subscriptions.status} <> 'terminated'`);
    return rows;
  }

  /** Salin perangkat dari NBI ke acs_devices dan tautkan otomatis. */
  async function syncDevices(client: GenieAcsClient): Promise<SyncReport> {
    const docs: RawDevice[] = [];
    for (let skip = 0; skip < MAX_DEVICES; skip += PAGE_SIZE) {
      const page = await client.listDevices({ limit: PAGE_SIZE, skip, sort: { _id: 1 } });
      docs.push(...page);
      if (page.length < PAGE_SIZE) break;
    }
    const candidates = await loadLinkCandidates();
    const existing = new Map<string, DeviceRow>((await db.select().from(acsDevices)).map((d) => [d.acsId, d]));
    // Layanan yang sudah punya perangkat (satu layanan paling banyak satu perangkat)
    const taken = new Set([...existing.values()].flatMap((d) => (d.subscriptionId ? [d.subscriptionId] : [])));
    const report: SyncReport = { total: 0, created: 0, updated: 0, linked: 0, conflicts: 0, unlinked: 0 };
    const at = now();

    for (const doc of docs) {
      const summary = summarizeDevice(doc);
      if (!summary) continue;
      report.total++;
      const snap = summary.snapshot;
      const prev = existing.get(summary.acsId);

      // Penautan: tautan manual tidak disentuh; perangkat yang dilepas manual tidak ditautkan ulang otomatis
      let subscriptionId = prev?.subscriptionId ?? null;
      let linkSource: AcsLinkSource | null = prev?.linkSource ?? null;
      let linkedAt = prev?.linkedAt ?? null;
      let linkConflict = prev?.linkConflict ?? null;
      const autoManaged = !prev || (subscriptionId === null && linkConflict !== ACS_MANUAL_UNLINK_NOTE) || (subscriptionId !== null && linkSource !== "manual");
      if (autoManaged) {
        const match = matchAcsDevice({ serialNumber: snap.serialNumber, pppoeUsernames: pppoeUsernamesOf(snap) }, candidates);
        if (match.kind === "linked") {
          const sameAsNow = match.subscriptionId === subscriptionId;
          if (sameAsNow || !taken.has(match.subscriptionId)) {
            if (!sameAsNow) {
              if (subscriptionId) taken.delete(subscriptionId);
              taken.add(match.subscriptionId);
              subscriptionId = match.subscriptionId;
              linkedAt = at;
              report.linked++;
            }
            linkSource = match.by === "serial" ? "auto_serial" : "auto_pppoe";
            linkConflict = null;
          } else {
            linkConflict = "Layanan yang cocok sudah tertaut ke perangkat ACS lain";
            report.conflicts++;
          }
        } else if (match.kind === "conflict") {
          // Perangkat yang sudah tertaut tidak diganggu; konflik hanya dicatat untuk yang belum tertaut
          if (subscriptionId === null) {
            linkConflict = match.reason;
            report.conflicts++;
          }
        } else if (subscriptionId === null) {
          linkConflict = null;
        }
      } else if (subscriptionId === null) {
        report.unlinked++;
      }

      const fields = {
        acsId: summary.acsId,
        manufacturer: snap.manufacturer,
        productClass: snap.productClass,
        serialNumber: snap.serialNumber,
        softwareVersion: snap.softwareVersion,
        hardwareVersion: snap.hardwareVersion,
        lastInformAt: summary.lastInformAt,
        snapshot: snap,
        refreshedAt: at,
      };
      const link = { subscriptionId, linkSource, linkConflict, linkedAt };
      // Bagian upsert TIDAK memuat kolom tautan: tautan manual/lepas-tautan yang terjadi saat sinkron berjalan tidak tertimpa
      const [saved] = await db
        .insert(acsDevices)
        .values({ ...fields, ...link })
        .onConflictDoUpdate({ target: acsDevices.acsId, set: { ...fields, updatedAt: at } })
        .returning({ id: acsDevices.id });
      let finalLink = link;
      if (saved && prev && linkChanged(prev, link)) {
        // Tulis tautan hanya bila baris belum berubah sejak dibaca (kalau berubah, perubahan manual yang menang)
        const applied = await applyLinkIfUnchanged(saved.id, prev, link);
        if (!applied) {
          finalLink = { subscriptionId: prev.subscriptionId, linkSource: prev.linkSource, linkConflict: prev.linkConflict, linkedAt: prev.linkedAt };
          if (link.subscriptionId && link.subscriptionId !== prev.subscriptionId) taken.delete(link.subscriptionId);
          if (prev.subscriptionId) taken.add(prev.subscriptionId);
        }
      }
      if (saved) existing.set(summary.acsId, { ...(prev ?? ({} as DeviceRow)), ...fields, ...finalLink, id: saved.id } as DeviceRow);
      if (prev) report.updated++;
      else report.created++;
    }
    return report;
  }

  function linkChanged(prev: DeviceRow, next: { subscriptionId: string | null; linkSource: AcsLinkSource | null; linkConflict: string | null }): boolean {
    return prev.subscriptionId !== next.subscriptionId || prev.linkSource !== next.linkSource || prev.linkConflict !== next.linkConflict;
  }

  /** UPDATE bersyarat: hanya bila tautan di database masih sama dengan yang dibaca sinkron. Bentrok unik = dilewati. */
  async function applyLinkIfUnchanged(
    id: string,
    prev: DeviceRow,
    next: { subscriptionId: string | null; linkSource: AcsLinkSource | null; linkConflict: string | null; linkedAt: Date | null },
  ): Promise<boolean> {
    try {
      const rows = await db
        .update(acsDevices)
        .set(next)
        .where(
          and(
            eq(acsDevices.id, id),
            sql`${acsDevices.subscriptionId} is not distinct from ${prev.subscriptionId}`,
            sql`${acsDevices.linkSource} is not distinct from ${prev.linkSource}`,
            sql`${acsDevices.linkConflict} is not distinct from ${prev.linkConflict}`,
          ),
        )
        .returning({ id: acsDevices.id });
      return rows.length > 0;
    } catch (e) {
      // Layanan yang sama baru ditautkan manual ke perangkat lain (unique acs_devices_subscription_unique)
      const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
      if (code === "23505") return false;
      throw e;
    }
  }

  async function writeSyncState(state: { lastStatus: "ok" | "failed"; lastError: string | null; deviceCount: number | null }) {
    const value = { lastSyncAt: now().toISOString(), ...state };
    await db
      .insert(settingsTable)
      .values({ key: ACS_SYNC_STATE_KEY, value })
      .onConflictDoUpdate({ target: settingsTable.key, set: { value, updatedAt: now() } });
  }

  function errorText(e: unknown, secrets: string[] = []): string {
    let text = e instanceof ActionFailure ? e.message : e instanceof GenieAcsError ? e.message : e instanceof Error ? e.message : String(e);
    for (const s of secrets) if (s) text = text.split(s).join("***");
    return clip(text, MAX_ERROR);
  }

  /** Sinkron + catat status; dipakai denyut penjadwal dan aksi "sync". */
  async function runSync(settings: GenieacsSettings): Promise<SyncReport> {
    try {
      const client = await makeClient(settings, true);
      const report = await syncDevices(client);
      await writeSyncState({ lastStatus: "ok", lastError: null, deviceCount: report.total });
      return report;
    } catch (e) {
      await writeSyncState({ lastStatus: "failed", lastError: errorText(e), deviceCount: null });
      throw e;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Hasil
  // -------------------------------------------------------------------------------------------

  async function finalize(
    run: RunRow,
    patch: { status: AcsRunStatus; mode: AcsMode | null; result?: Record<string, unknown> | null; error?: string | null },
  ): Promise<void> {
    const error = patch.error ? clip(patch.error, MAX_ERROR) : null;
    await db.transaction(async (tx) => {
      await tx
        .update(acsActionRuns)
        .set({ status: patch.status, mode: patch.mode, result: patch.result ?? null, error, secretPayloadEnc: null, finishedAt: now() })
        .where(eq(acsActionRuns.id, run.id));
      await tx.insert(auditLogs).values({
        actorUserId: run.actorUserId,
        actorLabel: run.actorLabel,
        action: `acs.${run.action}`,
        entityType: run.subscriptionId ? "subscription" : "acs",
        entityId: run.subscriptionId ?? run.deviceId ?? null,
        after: { runId: run.id, status: patch.status, mode: patch.mode, error },
      });
    });
  }

  function readSecret(run: RunRow): z.infer<typeof WifiSecret> {
    if (!run.secretPayloadEnc) return {};
    if (!box) throw new ActionFailure("OMVI_ENCRYPTION_KEY belum diisi di worker; password WiFi tidak bisa dibuka");
    try {
      return WifiSecret.parse(JSON.parse(box.decrypt(run.secretPayloadEnc)));
    } catch {
      throw new ActionFailure("Data rahasia job tidak bisa dibuka (kunci enkripsi berbeda atau data rusak)");
    }
  }

  async function loadDevice(run: RunRow): Promise<DeviceRow> {
    if (!run.deviceId) throw new ActionFailure("Aksi ini butuh perangkat ACS");
    const [device] = await db.select().from(acsDevices).where(eq(acsDevices.id, run.deviceId));
    if (!device) throw new ActionFailure("Perangkat ACS tidak ditemukan (sudah dihapus?)");
    return device;
  }

  /** Salin satu perangkat dari NBI ke baris acs_devices (tautan tidak diubah). */
  async function storeDevice(device: DeviceRow, doc: RawDevice): Promise<void> {
    const summary = summarizeDevice(doc);
    if (!summary) return;
    const snap = summary.snapshot;
    await db
      .update(acsDevices)
      .set({
        manufacturer: snap.manufacturer,
        productClass: snap.productClass,
        serialNumber: snap.serialNumber,
        softwareVersion: snap.softwareVersion,
        hardwareVersion: snap.hardwareVersion,
        lastInformAt: summary.lastInformAt,
        snapshot: snap,
        refreshedAt: now(),
      })
      .where(eq(acsDevices.id, device.id));
  }

  // -------------------------------------------------------------------------------------------
  // Aksi
  // -------------------------------------------------------------------------------------------

  async function doTest(settings: GenieacsSettings) {
    const client = await makeClient(settings, true);
    const docs = await client.listDevices({ limit: 1, projection: ["_id"] });
    const creds = await loadCredentials();
    return { result: { reachable: true, sampleDevices: docs.length, usesCredentials: Boolean(creds) } as Record<string, unknown>, status: "ok" as AcsRunStatus };
  }

  async function doSync(settings: GenieacsSettings) {
    const report = await runSync(settings);
    return { result: { ...report } as Record<string, unknown>, status: "ok" as AcsRunStatus };
  }

  async function doRefresh(run: RunRow, settings: GenieacsSettings) {
    const device = await loadDevice(run);
    const client = await makeClient(settings, true);
    const model = device.snapshot?.dataModel ?? "tr098";
    // Pembacaan nilai terbaru dari ONT (bukan perubahan): ONT yang offline membuat tugas mengantre di ACS
    const task = await client.getParameterValues(device.acsId, refreshParameterNames(model), { waitMs: opts.taskWaitMs });
    const doc = await client.getDevice(device.acsId);
    if (!doc) throw new ActionFailure("Perangkat tidak ditemukan di GenieACS");
    await storeDevice(device, doc);
    return { result: { taskStatus: task.status, queued: task.status === "queued" } as Record<string, unknown>, status: "ok" as AcsRunStatus };
  }

  async function doReboot(run: RunRow, settings: GenieacsSettings, mode: AcsMode) {
    const params = RebootParams.parse(run.params);
    const device = await loadDevice(run);
    if (device.acsId !== params.acsId) throw new ActionFailure("Perangkat ACS pada permintaan tidak cocok dengan perangkat tertaut");
    if (mode === "dry_run") {
      return { result: { dryRun: true, wouldSend: ["reboot"], acsId: device.acsId } as Record<string, unknown>, status: "dry_run" as AcsRunStatus };
    }
    const client = await makeClient(settings, false);
    const task = await client.reboot(device.acsId, { waitMs: opts.taskWaitMs });
    return {
      result: { taskStatus: task.status, queued: task.status === "queued", acsId: device.acsId } as Record<string, unknown>,
      status: "ok" as AcsRunStatus,
    };
  }

  async function doWifi(run: RunRow, settings: GenieacsSettings, mode: AcsMode, secrets: string[]) {
    const params = WifiParams.parse(run.params);
    const device = await loadDevice(run);
    if (device.acsId !== params.acsId) throw new ActionFailure("Perangkat ACS pada permintaan tidak cocok dengan perangkat tertaut");
    const secret = readSecret(run);
    if (secret.password) secrets.push(secret.password);
    // Dry-run memakai klien hanya-baca: tugas tulis ditolak sebelum jaringan
    const client = await makeClient(settings, mode === "dry_run");
    const doc = await client.getDevice(device.acsId);
    if (!doc) throw new ActionFailure("Perangkat tidak ditemukan di GenieACS");
    let plan;
    try {
      plan = planWifiChange(doc, { ssid: params.ssid, password: secret.password ?? null, band: params.band });
    } catch (e) {
      throw new ActionFailure(errorText(e, secrets));
    }
    const names = plan.values.map(([name]) => name);
    if (mode === "dry_run") {
      return {
        result: { dryRun: true, wouldWrite: names, bands: plan.targets.map((t) => t.band), ssid: params.ssid ?? null, passwordChanged: Boolean(secret.password) } as Record<string, unknown>,
        status: "dry_run" as AcsRunStatus,
      };
    }
    const task = await client.setParameterValues(device.acsId, plan.values, { waitMs: opts.taskWaitMs });
    const result: Record<string, unknown> = {
      taskStatus: task.status,
      queued: task.status === "queued",
      written: names,
      bands: plan.targets.map((t) => t.band),
      ssid: params.ssid ?? null,
      passwordChanged: Boolean(secret.password),
    };
    if (task.status === "done") {
      // Verifikasi: baca ulang SSID dari ONT dan bandingkan
      if (plan.verifyPaths.length > 0) {
        await client.getParameterValues(device.acsId, plan.verifyPaths.map((p) => p.path), { waitMs: opts.taskWaitMs });
      }
      const fresh = await client.getDevice(device.acsId);
      if (fresh) {
        await storeDevice(device, fresh);
        const mismatched = plan.verifyPaths.filter((p) => textAt(fresh, p.path) !== p.expected).map((p) => p.path);
        result.verified = mismatched.length === 0;
        if (mismatched.length > 0) result.mismatched = mismatched;
      }
    }
    return { result, status: "ok" as AcsRunStatus };
  }

  // -------------------------------------------------------------------------------------------

  async function processTick(): Promise<AcsActionOutcome> {
    const settings = await loadSettings();
    if (!settings.enabled || !settings.nbiUrl) return { runId: null, status: "ok", detail: "GenieACS nonaktif; sinkron dilewati", retry: false };
    try {
      const report = await runSync(settings);
      return { runId: null, status: "ok", detail: `Sinkron ACS: ${report.total} perangkat, ${report.linked} tertaut baru, ${report.conflicts} konflik`, retry: false };
    } catch (e) {
      return { runId: null, status: "failed", detail: `Sinkron ACS gagal: ${errorText(e)}`, retry: false };
    }
  }

  async function process(raw: unknown): Promise<AcsActionOutcome> {
    const parsed = JobSchema.safeParse(raw);
    if (!parsed.success) return { runId: null, status: "failed", detail: "Data job aksi ACS tidak valid", retry: false };
    if ("tick" in parsed.data) return processTick();

    const [run] = await db.select().from(acsActionRuns).where(eq(acsActionRuns.id, parsed.data.runId));
    if (!run) return { runId: parsed.data.runId, status: "failed", detail: "Baris aksi ACS tidak ditemukan", retry: false };
    // Idempoten: job yang sudah selesai tidak dijalankan ulang
    if (run.status !== "queued" && run.status !== "running") {
      return { runId: run.id, status: run.status, detail: "Aksi sudah selesai sebelumnya", retry: false };
    }
    if (!ACS_ACTIONS.includes(run.action)) {
      await finalize(run, { status: "failed", mode: null, error: `Jenis aksi tidak dikenal: ${run.action}` });
      return { runId: run.id, status: "failed", detail: "Jenis aksi tidak dikenal", retry: false };
    }
    const label = ACS_ACTION_LABELS[run.action as AcsAction];
    const write = isAcsWriteAction(run.action);

    // Aksi tulis TIDAK dijalankan ulang: run yang sudah "running" berarti proses sebelumnya mulai tetapi tidak sempat
    // mencatat hasil. Hasilnya tidak pasti -> gagal, bukan ulang.
    if (write && run.status === "running") {
      const message = `${label}: proses sebelumnya mulai tetapi tidak tercatat selesai (worker berhenti?). Hasilnya tidak pasti, periksa ONT dulu; aksi tulis tidak dikirim ulang otomatis.`;
      await finalize(run, { status: "failed", mode: null, error: message });
      return { runId: run.id, status: "failed", detail: clip(message, MAX_NOTE), retry: false };
    }
    // Aksi tulis yang menunggu terlalu lama sudah tidak relevan (API mengizinkan aksi baru setelah batas ini, dan
    // pengaturan bisa berubah): batalkan, jangan dikirim ke ONT.
    if (write && run.createdAt.getTime() < now().getTime() - ACS_WRITE_STALE_MS) {
      const message = `${label} kedaluwarsa: menunggu di antrean lebih dari ${Math.round(ACS_WRITE_STALE_MS / 60_000)} menit sehingga tidak dikirim ke ONT. Ulangi bila masih diperlukan.`;
      await finalize(run, { status: "failed", mode: null, error: message });
      return { runId: run.id, status: "failed", detail: clip(message, MAX_NOTE), retry: false };
    }
    // Klaim atomik: dua pemroses tidak bisa memegang run yang sama
    const claimed = await db
      .update(acsActionRuns)
      .set({ status: "running", startedAt: run.startedAt ?? now(), attempts: sql`${acsActionRuns.attempts} + 1` })
      .where(and(eq(acsActionRuns.id, run.id), write ? eq(acsActionRuns.status, "queued") : inArray(acsActionRuns.status, ["queued", "running"])))
      .returning({ id: acsActionRuns.id });
    if (claimed.length === 0) return { runId: run.id, status: "running", detail: "Aksi sedang diproses oleh proses lain", retry: false };

    const settings = await loadSettings();
    const decision = resolveAcsMode(settings, run.action);
    if (!decision.allowed) {
      await finalize(run, { status: "failed", mode: null, error: `${label} tidak dijalankan: ${decision.reason}` });
      return { runId: run.id, status: "failed", detail: decision.reason, retry: false };
    }
    const mode = decision.mode;
    // Run yang diminta saat dry-run tidak boleh berubah menjadi live karena liveWrites baru dinyalakan
    if (write && mode === "live" && (run.params as { requestedMode?: unknown } | null)?.requestedMode === "dry_run") {
      const message = `${label} tidak dijalankan: diminta saat masih dry-run, sedangkan tulis live sudah menyala. Ulangi permintaan bila ingin dikirim ke ONT.`;
      await finalize(run, { status: "failed", mode: null, error: message });
      return { runId: run.id, status: "failed", detail: clip(message, MAX_NOTE), retry: false };
    }
    const secrets: string[] = [];
    try {
      const done =
        run.action === "test_connection"
          ? await doTest(settings)
          : run.action === "sync"
            ? await doSync(settings)
            : run.action === "refresh"
              ? await doRefresh(run, settings)
              : run.action === "reboot"
                ? await doReboot(run, settings, mode)
                : await doWifi(run, settings, mode, secrets);
      await finalize(run, { status: done.status, mode: write ? (done.status === "dry_run" ? "dry_run" : "live") : mode, result: done.result });
      return { runId: run.id, status: done.status, detail: done.status === "dry_run" ? `${label}: dry-run, tidak dikirim` : `${label}: berhasil`, retry: false };
    } catch (e) {
      let message = `${label} gagal: ${errorText(e, secrets)}`;
      // Timeout / koneksi putus SETELAH tugas mungkin terkirim: hasil tidak pasti (jangan diulang buta)
      if (write && e instanceof GenieAcsError && e.uncertain) message += ". Hasil tidak pasti: periksa ONT sebelum mencoba lagi";
      await finalize(run, { status: "failed", mode, result: e instanceof ActionFailure ? (e.extra.result ?? null) : null, error: message });
      return { runId: run.id, status: "failed", detail: clip(message, MAX_NOTE), retry: false };
    }
  }

  return { process, syncDevices, loadSettings };
}

export type AcsActionProcessor = ReturnType<typeof createAcsActionProcessor>;

/** Satu baris log untuk konsol worker. */
export function describeAcsOutcome(data: unknown, outcome: AcsActionOutcome): string {
  const id = (data as { runId?: string } | null)?.runId ?? "tick";
  return `[acs] ${id}: ${outcome.status} (${outcome.detail})`;
}
