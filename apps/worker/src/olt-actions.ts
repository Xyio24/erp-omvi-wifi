/**
 * Pemroses antrean aksi OLT ZTE ("olt-actions", diisi apps/api lewat services/olt-actions.ts). Satu job =
 * satu baris olt_action_runs ({runId}); semua data ada di baris itu.
 *
 *   test_connection  login ke OLT (baca saja)
 *   scan_uncfg       ONU baru di satu port PON + nomor ONU terpakai/berikutnya (baca saja)
 *   onu_detail       detail + redaman satu ONU (baca saja)
 *   provision        daftarkan ONU: template dirender API, dijalankan di sini, diverifikasi, lalu disimpan ke ERP
 *   onu_reboot       reboot satu ONU
 *   onu_wifi         ganti SSID/password WiFi satu ONU
 *   onu_remove       hapus satu ONU dari OLT (hanya dari WO dismantle; dicek di API)
 *   rotate_pppoe     langkah ONU pada rotasi password PPPoE; setelah terverifikasi router menyusul (antrean jaringan)
 *
 * Aturan:
 * - Mode live HANYA bila pengaturan global zte.dryRun (dan provisioning.dryRun) dimatikan DAN OLT itu diaktifkan
 *   live (olts.live_mode). Selain itu dry-run: perintah hanya dicatat, tidak ada koneksi ke OLT. Dry-run menang.
 * - Aksi baca (tes koneksi, scan, detail) boleh ke OLT yang kredensialnya terisi walau dry-run; hanya aksi baca
 *   yang dicoba ulang otomatis (error koneksi). Aksi tulis TIDAK pernah diulang otomatis.
 * - Setiap skrip tulis lolos penjaga daftar putih berstatus (checkOltScript) SEBELUM terhubung, juga di dry-run:
 *   tidak ada write erase / reload / reboot OLT / hapus ONU lain.
 * - Satu sesi CLI per OLT pada satu waktu, JUGA lintas proses worker: kunci per OLT di Valkey (olt-lock.ts: TTL +
 *   perpanjangan + token fencing). Proses kedua menunggu lalu gagal dengan pesan jelas; tidak pernah ada sesi paralel.
 * - Perintah dan output yang disimpan DISAMARKAN (password ditutup) dan dipotong; payload rahasia dikosongkan.
 * - Rotasi PPPoE: ONU dulu, router kemudian. Rantai nyata hanya bila OLT DAN router live; selain itu seluruh
 *   rantai disimulasikan (mengubah salah satunya saja akan memutus pelanggan).
 */
import {
  DEFAULT_MIKROTIK_SETTINGS,
  OLT_ACTION_LABELS,
  OLT_ACTIONS,
  isOltReadAction,
  oltCliProblem,
  pickPppoeRouter,
  resolveNetworkMode,
  resolveOltMode,
  resolveRotationMode,
  sameOnuSn,
  WO_DBM_MAX,
  WO_DBM_MIN,
  type NetworkJobData,
  type OltAction,
  type OltMode,
  type OltRunStatus,
} from "@omvi/core";
import { and, asc, createSecretBox, eq, inArray, sql, type Db } from "@omvi/db";
import {
  auditLogs,
  networkDevices,
  oltActionRuns,
  olts,
  powerReadings,
  pppoeRotations,
  settings as settingsTable,
  subscriptions,
  workOrders,
} from "@omvi/db/schema";
import {
  ZteCliError,
  buildOnuRemovalCommands,
  checkOltScript,
  nextFreeOnuIndex,
  parseOnuRunningConfig,
  redactCliText,
  showOnuRunningConfigCommand,
  type OltScriptPolicy,
  type OltScriptTarget,
} from "@omvi/zte";
import {
  ZteOlt,
  executeCommands,
  openOltSession,
  type OltConnectionOptions,
  type SessionHooks,
  type ZteCliSession,
} from "@omvi/zte/client";
import { z } from "zod";
import { OltBusyError, createMemoryOltLock, type OltLockHandle, type OltSessionLock } from "./olt-lock";

const JobSchema = z.object({ runId: z.uuid() });

const ZteSettingSchema = z.object({ dryRun: z.boolean() });
const ProvisioningDryRunSchema = z.object({ dryRun: z.boolean() });
const MikrotikSettingSchema = z.object({ dryRun: z.boolean(), defaultRouterId: z.uuid().nullable().default(null) });

/** Batas penyimpanan supaya riwayat tidak membengkak. */
const MAX_OUTPUT = 8_000;
const MAX_COMMANDS = 200;
const MAX_ERROR = 1_500;

const PonParams = z.object({
  pon: z.string().regex(/^\d{1,2}\/\d{1,2}\/\d{1,2}$/),
});
/**
 * expectedSn = SN ONU yang tercatat di ERP untuk layanan ini (diisi API). Worker membandingkannya dengan SN yang
 * benar-benar ada di nomor ONU itu sebelum menulis, supaya nomor ONU yang basi/dipakai ulang tidak mengenai ONU
 * pelanggan lain.
 */
const OnuParams = PonParams.extend({ onuIndex: z.number().int().min(1).max(128), expectedSn: z.string().nullish() });

const ProvisionParams = OnuParams.extend({
  ponPortId: z.uuid(),
  ponCode: z.string().min(1),
  sn: z.string().regex(/^[A-Z]{4}[0-9A-F]{8}$/),
  onuName: z.string().min(1),
  pppoeUsername: z.string().min(1),
});
const WifiParams = OnuParams.extend({ ssid: z.string().nullish(), passwordChanged: z.boolean().optional() });
const RotateParams = OnuParams.extend({ pppoeUsername: z.string().min(1) });

const PayloadSchema = z.object({
  commands: z.array(z.string()),
  secrets: z.array(z.string()).default([]),
  pppoePassword: z.string().optional(),
});
type Payload = z.infer<typeof PayloadSchema>;

export interface OltAttempt {
  attempt: number;
  maxAttempts: number;
}

export interface OltActionOutcome {
  runId: string | null;
  status: OltRunStatus;
  detail: string;
  /** true = belum dicatat; job dilempar ulang supaya BullMQ mencoba lagi (hanya aksi baca). */
  retry: boolean;
}

export interface OltActionProcessorOptions {
  db: Db;
  /** OMVI_ENCRYPTION_KEY (base64 32 byte). Kosong = aksi yang butuh kredensial/rahasia gagal dengan pesan jelas. */
  encryptionKey?: string | null;
  /** Memasukkan job ke antrean jaringan (langkah router rotasi PPPoE). */
  enqueueNetworkJob?: (data: NetworkJobData) => Promise<void>;
  /**
   * Kunci sesi per OLT. Produksi: kunci Valkey (lintas proses). Kosong = kunci dalam satu proses saja (hanya aman bila
   * satu worker; dipakai tes yang tidak butuh Valkey).
   */
  lock?: OltSessionLock;
  /** Pembuat transport (tes memakai simulator di 127.0.0.1; default telnet/SSH sesuai OLT). */
  transportFactory?: SessionHooks["transportFactory"];
  connectTimeoutMs?: number;
  loginTimeoutMs?: number;
  commandTimeoutMs?: number;
}

type OltRow = typeof olts.$inferSelect;
type RunRow = typeof oltActionRuns.$inferSelect;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

class ActionFailure extends Error {
  constructor(
    message: string,
    readonly extra: { commands?: string[]; output?: string; result?: Record<string, unknown> } = {},
  ) {
    super(message);
  }
}

/**
 * Kegagalan SESUDAH perintah tulis ke ONU mulai dikirim: hasilnya tidak pasti (ONU mungkin sudah berubah).
 * Berbeda dengan ActionFailure biasa yang pasti terjadi sebelum ada yang diubah.
 */
class UncertainFailure extends ActionFailure {}

const TRANSIENT_CODES = new Set(["CONNECT_FAILED", "TIMEOUT", "CONNECTION_CLOSED"]);

export function createOltActionProcessor(opts: OltActionProcessorOptions) {
  const { db } = opts;
  const box = opts.encryptionKey ? createSecretBox(opts.encryptionKey) : null;
  /** Satu sesi CLI per OLT: aksi untuk OLT yang sama berjalan berurutan, juga antar proses bila kunci Valkey dipasang. */
  const oltLock = opts.lock ?? createMemoryOltLock();
  const withOltLock = <T>(oltId: string, task: (lock: OltLockHandle) => Promise<T>): Promise<T> => oltLock.withLock(oltId, task);

  async function loadSettings() {
    const rows = await db
      .select({ key: settingsTable.key, value: settingsTable.value })
      .from(settingsTable)
      .where(inArray(settingsTable.key, ["zte", "provisioning", "mikrotik"]));
    const value = (key: string) => rows.find((r) => r.key === key)?.value;
    // Tidak ada / rusak = dry-run (aman)
    return {
      zteDryRun: ZteSettingSchema.safeParse(value("zte")).data?.dryRun ?? true,
      provisioningDryRun: ProvisioningDryRunSchema.safeParse(value("provisioning")).data?.dryRun ?? true,
      mikrotik: MikrotikSettingSchema.safeParse(value("mikrotik")).data ?? { ...DEFAULT_MIKROTIK_SETTINGS },
    };
  }

  function connectionFor(olt: OltRow): OltConnectionOptions {
    const problem = oltCliProblem({ mgmtHost: olt.mgmtHost, cliUsername: olt.cliUsername, hasCliPassword: Boolean(olt.cliPasswordEnc) });
    if (problem) throw new ActionFailure(`OLT '${olt.name}': ${problem}`);
    if (!box) throw new ActionFailure("OMVI_ENCRYPTION_KEY belum diisi di worker; password OLT tidak bisa dibuka");
    let password: string;
    try {
      password = box.decrypt(olt.cliPasswordEnc!);
    } catch {
      throw new ActionFailure(`Password CLI OLT '${olt.name}' tidak bisa dibuka (kunci enkripsi berbeda?)`);
    }
    return {
      host: olt.mgmtHost!,
      protocol: olt.cliProtocol ?? "telnet",
      ...(olt.cliPort ? { port: olt.cliPort } : {}),
      username: olt.cliUsername!,
      password,
      ...(opts.connectTimeoutMs !== undefined ? { connectTimeoutMs: opts.connectTimeoutMs } : {}),
      ...(opts.loginTimeoutMs !== undefined ? { loginTimeoutMs: opts.loginTimeoutMs } : {}),
      ...(opts.commandTimeoutMs !== undefined ? { commandTimeoutMs: opts.commandTimeoutMs } : {}),
    };
  }

  function readPayload(run: RunRow): Payload {
    if (!run.secretPayloadEnc) throw new ActionFailure("Data perintah job sudah tidak ada (job sudah pernah diproses)");
    if (!box) throw new ActionFailure("OMVI_ENCRYPTION_KEY belum diisi di worker; perintah tidak bisa dibuka");
    try {
      return PayloadSchema.parse(JSON.parse(box.decrypt(run.secretPayloadEnc)));
    } catch {
      throw new ActionFailure("Data perintah job tidak bisa dibuka (kunci enkripsi berbeda atau data rusak)");
    }
  }

  /** Catat hasil akhir: baris run + audit. Rahasia tidak pernah ikut tersimpan. */
  async function finalize(
    run: RunRow,
    patch: {
      status: OltRunStatus;
      mode: OltMode | null;
      commands?: string[];
      output?: string;
      result?: Record<string, unknown> | null;
      error?: string | null;
      secrets?: string[];
    },
  ): Promise<void> {
    const secrets = patch.secrets ?? [];
    const commands = (patch.commands ?? run.commands).slice(0, MAX_COMMANDS).map((c) => redactCliText(c, secrets));
    const output = patch.output === undefined ? run.output : clip(redactCliText(patch.output, secrets), MAX_OUTPUT);
    const error = patch.error ? clip(redactCliText(patch.error, secrets), MAX_ERROR) : null;
    await db.transaction(async (tx) => {
      await tx
        .update(oltActionRuns)
        .set({
          status: patch.status,
          mode: patch.mode,
          commands,
          output,
          result: patch.result ?? null,
          error,
          secretPayloadEnc: null,
          finishedAt: new Date(),
        })
        .where(eq(oltActionRuns.id, run.id));
      await tx.insert(auditLogs).values({
        actorUserId: run.actorUserId,
        actorLabel: run.actorLabel,
        action: `olt.${run.action}`,
        entityType: run.subscriptionId ? "subscription" : "olt",
        entityId: run.subscriptionId ?? run.oltId,
        after: { runId: run.id, status: patch.status, mode: patch.mode, error, commands: commands.slice(0, 50) },
      });
    });
  }

  async function openSession(olt: OltRow, secrets: string[], lock: OltLockHandle): Promise<ZteCliSession> {
    // Kunci harus masih milik kita tepat sebelum membuka sesi (fencing)
    await lock.assertHeld();
    const conn = connectionFor(olt);
    return openOltSession(conn, { secrets: [conn.password, ...secrets], transportFactory: opts.transportFactory });
  }

  /** Jalankan skrip tulis di sesi terbuka; kegagalan perintah dilempar sebagai ActionFailure. */
  async function runScript(session: ZteCliSession, commands: string[], secrets: string[], label: string, lock: OltLockHandle) {
    // Fencing: pemegang kunci yang sudah kedaluwarsa tidak boleh menulis
    await lock.assertHeld();
    const result = await session.runScript(commands, { stopOnError: true });
    const transcript = result.steps.map((s) => `$ ${s.command}\n${s.output}`.trimEnd()).join("\n");
    if (!result.ok) {
      const f = result.failed!;
      throw new ActionFailure(`${label} gagal di perintah ke-${f.lineNo} ("${redactCliText(f.command, secrets)}"): ${f.cliLine ?? f.message}`, {
        output: transcript,
        result: { failedLine: f.lineNo, executed: result.executed },
      });
    }
    return { transcript, result };
  }

  // -------------------------------------------------------------------------------------------
  // Aksi baca
  // -------------------------------------------------------------------------------------------

  async function doTestConnection(run: RunRow, olt: OltRow, lock: OltLockHandle) {
    const session = await openSession(olt, [], lock);
    try {
      return { result: { connected: true, hostname: session.hostname, protocol: olt.cliProtocol ?? "telnet" }, output: `Login berhasil (${session.hostname ?? "OLT"})` };
    } finally {
      await session.close();
    }
  }

  async function doScan(run: RunRow, olt: OltRow, lock: OltLockHandle) {
    const params = PonParams.parse(run.params);
    const session = await openSession(olt, [], lock);
    try {
      const zte = ZteOlt.fromSession(session);
      const uncfg = (await zte.unconfiguredOnus(params.pon)).filter((u) => u.pon === params.pon);
      const states = await zte.onuStates(params.pon);
      const used = [...new Set(states.map((s) => s.onuIndex).filter((n): n is number => Number.isInteger(n)))].sort((a, b) => a - b);
      const next = nextFreeOnuIndex(used);
      return {
        result: {
          pon: params.pon,
          uncfg: uncfg.map((u) => ({ sn: u.sn, model: u.model, state: u.state, tempIndex: u.tempIndex })),
          usedIndexes: used,
          nextFreeOnuIndex: next,
        } as Record<string, unknown>,
        output: `${uncfg.length} ONU baru, ${used.length} ONU terdaftar di ${params.pon}; nomor kosong berikutnya: ${next ?? "penuh"}`,
      };
    } finally {
      await session.close();
    }
  }

  async function doDetail(run: RunRow, olt: OltRow, lock: OltLockHandle) {
    const params = OnuParams.parse(run.params);
    const session = await openSession(olt, [], lock);
    try {
      const zte = ZteOlt.fromSession(session);
      const detail = await zte.onuDetail(params.pon, params.onuIndex);
      if (detail.sn === null) throw new ActionFailure(`ONU ${params.pon}:${params.onuIndex} tidak ditemukan di OLT`);
      const optical = await zte.onuAttenuation(params.pon, params.onuIndex);
      return {
        result: {
          pon: params.pon,
          onuIndex: params.onuIndex,
          detail: {
            sn: detail.sn,
            name: detail.name,
            type: detail.type,
            phase: detail.phase,
            phaseRaw: detail.phaseRaw,
            adminState: detail.adminState,
            distanceM: detail.distanceM,
            onlineDurationSec: detail.onlineDurationSec,
            history: detail.history.slice(0, 5),
          },
          optical,
        } as Record<string, unknown>,
        output: `ONU ${detail.sn} fase ${detail.phaseRaw ?? "?"}`,
      };
    } finally {
      await session.close();
    }
  }

  // -------------------------------------------------------------------------------------------
  // Aksi tulis
  // -------------------------------------------------------------------------------------------

  /** Jalankan dry-run: penjaga skrip + pratinjau yang disamarkan, tanpa koneksi ke OLT. */
  async function dryRunScript(payload: Payload, target: OltScriptTarget, policy: OltScriptPolicy) {
    const problems = checkOltScript(payload.commands, target, policy);
    if (problems.length > 0) throw new ActionFailure(`Skrip ditolak penjaga keamanan OLT: ${problems.join("; ")}`);
    const preview = await executeCommands(null, payload.commands, { dryRun: true, secrets: payload.secrets });
    return preview.commands;
  }

  function guard(payload: Payload, target: OltScriptTarget, policy: OltScriptPolicy) {
    const problems = checkOltScript(payload.commands, target, policy);
    if (problems.length > 0) throw new ActionFailure(`Skrip ditolak penjaga keamanan OLT: ${problems.join("; ")}`);
  }

  /**
   * Pastikan ONU di nomor itu adalah ONU milik layanan ini. required = aksi yang tidak boleh jalan tanpa SN
   * tercatat (hapus ONU, rotasi password); aksi lain hanya dicek bila SN tercatat diketahui.
   */
  function assertExpectedSn(params: z.infer<typeof OnuParams>, actualSn: string, required: boolean, what: string) {
    if (!params.expectedSn) {
      if (required) {
        throw new ActionFailure(
          `${what} dibatalkan: SN ONU layanan ini belum tercatat di ERP (inventaris ONT / WO PSB), jadi ONU di ${params.pon}:${params.onuIndex} tidak bisa dipastikan milik pelanggan ini. Catat SN ONU-nya dulu`,
        );
      }
      return;
    }
    if (!sameOnuSn(actualSn, params.expectedSn)) {
      throw new ActionFailure(`SN ONU di OLT (${actualSn}) tidak sama dengan SN yang tercatat untuk layanan ini (${params.expectedSn}); ${what.toLowerCase()} dibatalkan`);
    }
  }

  async function doProvision(run: RunRow, olt: OltRow, mode: OltMode, payload: Payload, lock: OltLockHandle) {
    const params = ProvisionParams.parse(run.params);
    const target: OltScriptTarget = { pon: params.pon, onuIndex: params.onuIndex, sn: params.sn };
    if (mode === "dry_run") {
      const commands = await dryRunScript(payload, target, {});
      return { status: "dry_run" as const, commands, output: "Dry-run: perintah hanya dicatat, OLT tidak diubah.", result: { dryRun: true } };
    }
    guard(payload, target, {});
    const session = await openSession(olt, payload.secrets, lock);
    try {
      const zte = ZteOlt.fromSession(session);
      // Nomor ONU harus masih kosong tepat sebelum menulis (bisa terpakai sejak pratinjau dibuat)
      const states = await zte.onuStates(params.pon);
      // Nomor itu sudah ditempati ONU dengan SN yang sama = percobaan sebelumnya sudah menulis ke OLT tetapi gagal
      // menyimpan ke ERP: lanjutkan dengan verifikasi + simpan saja, TANPA menulis ke OLT lagi.
      const occupied = states.some((s) => s.onuIndex === params.onuIndex);
      let resumed = false;
      if (occupied) {
        const existing = await zte.onuDetail(params.pon, params.onuIndex);
        if (!sameOnuSn(existing.sn, params.sn)) {
          throw new ActionFailure(`Nomor ONU ${params.onuIndex} di ${params.pon} sudah terpakai di OLT; ulangi scan untuk nomor berikutnya`);
        }
        resumed = true;
      }
      let transcript = resumed ? "ONU sudah terdaftar di OLT dengan SN yang sama (percobaan sebelumnya); hanya diverifikasi dan disimpan ke ERP, tidak ada perintah tulis ke OLT." : "";
      try {
        if (!resumed) {
          const done = await runScript(session, payload.commands, payload.secrets, "Provisioning", lock);
          transcript = done.transcript;
        }
      } catch (e) {
        // Rollback hanya bila pendaftaran ONU (onu N type ... sn ...) sudah berhasil dan langkah sesudahnya gagal:
        // ONU setengah jadi akan menghalangi percobaan ulang. Hanya menghapus ONU target ini.
        if (e instanceof ActionFailure && e.extra.result?.failedLine !== undefined) {
          const registerIdx = payload.commands.findIndex((c) => c.startsWith("onu "));
          const failedIdx = Number(e.extra.result.failedLine) - 1;
          if (registerIdx >= 0 && failedIdx > registerIdx) {
            const rollback = buildOnuRemovalCommands(params.pon, params.onuIndex);
            const rb = await session.runScript(rollback, { stopOnError: false });
            e.extra.result = { ...e.extra.result, rolledBack: rb.ok };
          }
        }
        throw e;
      }

      // Verifikasi: detail ONU + konfigurasi berjalan (username & password PPPoE harus sama)
      const detail = await zte.onuDetail(params.pon, params.onuIndex);
      const problems: string[] = [];
      if (detail.sn !== params.sn) problems.push("SN ONU di OLT tidak sama dengan yang didaftarkan");
      const cfg = parseOnuRunningConfig(await session.exec(showOnuRunningConfigCommand(params.pon, params.onuIndex)));
      const wan = cfg.wanIps.find((w) => w.index === 1);
      if (!wan || wan.username !== params.pppoeUsername) problems.push("username PPPoE di ONU belum sesuai");
      if (payload.pppoePassword !== undefined && wan?.password !== payload.pppoePassword) problems.push("password PPPoE di ONU belum sesuai");
      if (problems.length > 0) {
        throw new ActionFailure(`Provisioning dikirim tetapi verifikasi gagal: ${problems.join("; ")}`, { output: transcript, result: { verified: false } });
      }
      const optical = await zte.onuAttenuation(params.pon, params.onuIndex).catch(() => null);
      const saved = await saveProvisionedWithRetry(run, params, optical);
      if (!saved.ok) {
        // ONU sudah terdaftar & terverifikasi di OLT; jangan dilaporkan gagal total (percobaan ulang akan dikenali sebagai lanjutan)
        const warning = `PERINGATAN: ONU sudah terdaftar di OLT dan terverifikasi, tetapi gagal disimpan ke ERP (${saved.error}). Ulangi provisioning: ONU yang sama akan dikenali dan hanya disimpan ke ERP, tanpa menulis ke OLT.`;
        return {
          status: "ok" as const,
          commands: resumed ? [] : payload.commands,
          output: `${transcript}\n${warning}`.trim(),
          result: { verified: true, optical, saved: { subscription: false, failed: true, error: saved.error }, saveFailed: true, resumed, phase: detail.phaseRaw } as Record<string, unknown>,
        };
      }
      return {
        status: "ok" as const,
        commands: resumed ? [] : payload.commands,
        output: transcript,
        result: { verified: true, optical, saved: saved.value, resumed, phase: detail.phaseRaw } as Record<string, unknown>,
      };
    } finally {
      await session.close();
    }
  }

  /** Percobaan singkat berulang: kegagalan DB sesaat (deadlock, koneksi putus) tidak boleh membuat ONU "tidak dikenal ERP". */
  async function saveProvisionedWithRetry(
    run: RunRow,
    params: z.infer<typeof ProvisionParams>,
    optical: Awaited<ReturnType<ZteOlt["onuAttenuation"]>>,
  ): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string }> {
    const attempts = 3;
    let last: unknown = null;
    for (let i = 1; i <= attempts; i++) {
      try {
        return { ok: true, value: await saveProvisioned(run, params, optical) };
      } catch (e) {
        last = e;
        if (i < attempts) await new Promise((r) => setTimeout(r, 150 * i));
      }
    }
    const cause = (last as { cause?: { message?: string } } | null)?.cause?.message ?? "kesalahan database";
    return { ok: false, error: clip(cause.split("\n")[0] ?? "kesalahan database", 200) };
  }

  /** Simpan hasil provisioning ke ERP: layanan, WO PSB (tahap 1 & 2), dan pembacaan redaman. */
  async function saveProvisioned(
    run: RunRow,
    params: z.infer<typeof ProvisionParams>,
    optical: Awaited<ReturnType<ZteOlt["onuAttenuation"]>>,
  ): Promise<Record<string, unknown>> {
    if (!run.subscriptionId) return { subscription: false };
    const subscriptionId = run.subscriptionId;
    const onuRx = optical?.down.onuRxDbm ?? null;
    const onuTx = optical?.up.onuTxDbm ?? null;
    const oltRx = optical?.up.oltRxDbm ?? null;
    await db.transaction(async (tx) => {
      await tx.update(subscriptions).set({ ponPortId: params.ponPortId, onuIndex: params.onuIndex }).where(eq(subscriptions.id, subscriptionId));
      if (run.workOrderId) {
        const [wo] = await tx.select({ submission: workOrders.submission }).from(workOrders).where(eq(workOrders.id, run.workOrderId)).for("update");
        if (wo) {
          const submission = (wo.submission ?? {}) as Record<string, unknown>;
          const stage1 = (submission.stage1 ?? {}) as Record<string, unknown>;
          const stage2 = (submission.stage2 ?? {}) as Record<string, unknown>;
          // Hanya nilai yang lolos skema isian WO (rentang dBm wajar) supaya checklist validasi tetap sah
          const woDbm = (v: number | null) => (v !== null && v >= WO_DBM_MIN && v <= WO_DBM_MAX ? v : null);
          const next = {
            ...submission,
            // oltProvisioned mengunci isian ini dari simpanan teknisi (mergeWoSubmission di @omvi/core)
            stage1: { ...stage1, oltPonCode: params.ponCode, ontSn: params.sn, onuIndex: params.onuIndex, oltProvisioned: true },
            // Redaman dari OLT mengisi tahap 2 hanya bila teknisi belum mengisinya
            stage2: {
              ...stage2,
              ...(stage2.onuRxDbm == null && woDbm(onuRx) !== null ? { onuRxDbm: woDbm(onuRx) } : {}),
              ...(stage2.onuTxDbm == null && woDbm(onuTx) !== null ? { onuTxDbm: woDbm(onuTx) } : {}),
            },
          };
          await tx.update(workOrders).set({ submission: next }).where(eq(workOrders.id, run.workOrderId));
        }
      }
      const readings = [
        { kind: "onu_rx" as const, valueDbm: onuRx },
        { kind: "onu_tx" as const, valueDbm: onuTx },
        { kind: "olt_rx" as const, valueDbm: oltRx },
      ].filter((r): r is { kind: "onu_rx" | "onu_tx" | "olt_rx"; valueDbm: number } => r.valueDbm !== null);
      if (readings.length > 0) {
        await tx.insert(powerReadings).values(
          readings.map((r) => ({
            nodeType: "subscription" as const,
            nodeId: subscriptionId,
            kind: r.kind,
            valueDbm: r.valueDbm,
            source: "install" as const,
            workOrderId: run.workOrderId,
          })),
        );
      }
    });
    return { subscription: true, workOrder: Boolean(run.workOrderId), readings: [onuRx, onuTx, oltRx].filter((n) => n !== null).length };
  }

  async function doReboot(run: RunRow, olt: OltRow, mode: OltMode, payload: Payload, lock: OltLockHandle) {
    const params = OnuParams.parse(run.params);
    const target: OltScriptTarget = { pon: params.pon, onuIndex: params.onuIndex };
    const policy: OltScriptPolicy = { allowReboot: true };
    if (mode === "dry_run") {
      return { status: "dry_run" as const, commands: await dryRunScript(payload, target, policy), output: "Dry-run: ONU tidak di-reboot.", result: { dryRun: true } };
    }
    guard(payload, target, policy);
    const session = await openSession(olt, payload.secrets, lock);
    try {
      const zte = ZteOlt.fromSession(session);
      const detail = await zte.onuDetail(params.pon, params.onuIndex);
      if (detail.sn === null) throw new ActionFailure(`ONU ${params.pon}:${params.onuIndex} tidak ditemukan di OLT`);
      assertExpectedSn(params, detail.sn, false, "Reboot ONU");
      const { transcript } = await runScript(session, payload.commands, payload.secrets, "Reboot ONU", lock);
      return { status: "ok" as const, commands: payload.commands, output: transcript, result: { sn: detail.sn, rebooted: true } as Record<string, unknown> };
    } finally {
      await session.close();
    }
  }

  async function doWifi(run: RunRow, olt: OltRow, mode: OltMode, payload: Payload, lock: OltLockHandle) {
    const params = WifiParams.parse(run.params);
    const target: OltScriptTarget = { pon: params.pon, onuIndex: params.onuIndex };
    if (mode === "dry_run") {
      return { status: "dry_run" as const, commands: await dryRunScript(payload, target, {}), output: "Dry-run: WiFi ONU tidak diubah.", result: { dryRun: true } };
    }
    guard(payload, target, {});
    const session = await openSession(olt, payload.secrets, lock);
    try {
      const zte = ZteOlt.fromSession(session);
      const detail = await zte.onuDetail(params.pon, params.onuIndex);
      if (detail.sn === null) throw new ActionFailure(`ONU ${params.pon}:${params.onuIndex} tidak ditemukan di OLT`);
      assertExpectedSn(params, detail.sn, false, "Ganti WiFi");
      const { transcript } = await runScript(session, payload.commands, payload.secrets, "Ganti WiFi", lock);
      let verified: boolean | null = null;
      if (params.ssid) {
        const cfg = parseOnuRunningConfig(await session.exec(showOnuRunningConfigCommand(params.pon, params.onuIndex)));
        verified = Object.values(cfg.ssids).includes(params.ssid);
        if (!verified) throw new ActionFailure("Perintah WiFi dikirim tetapi SSID baru belum terbaca di konfigurasi ONU", { output: transcript });
      }
      return { status: "ok" as const, commands: payload.commands, output: transcript, result: { ssid: params.ssid ?? null, passwordChanged: params.passwordChanged ?? false, verified } as Record<string, unknown> };
    } finally {
      await session.close();
    }
  }

  async function doRemove(run: RunRow, olt: OltRow, mode: OltMode, payload: Payload, lock: OltLockHandle) {
    const params = OnuParams.parse(run.params);
    const target: OltScriptTarget = { pon: params.pon, onuIndex: params.onuIndex };
    const policy: OltScriptPolicy = { allowRemove: true };
    if (mode === "dry_run") {
      return { status: "dry_run" as const, commands: await dryRunScript(payload, target, policy), output: "Dry-run: ONU tidak dihapus dari OLT.", result: { dryRun: true } };
    }
    guard(payload, target, policy);
    const session = await openSession(olt, payload.secrets, lock);
    try {
      const zte = ZteOlt.fromSession(session);
      const detail = await zte.onuDetail(params.pon, params.onuIndex);
      if (detail.sn === null) throw new ActionFailure(`ONU ${params.pon}:${params.onuIndex} tidak ditemukan di OLT (mungkin sudah dihapus)`);
      // Jangan menghapus ONU milik orang lain bila nomor ONU sudah dipakai ulang; SN tercatat wajib ada
      assertExpectedSn(params, detail.sn, true, "Penghapusan ONU");
      const { transcript } = await runScript(session, payload.commands, payload.secrets, "Hapus ONU", lock);
      const after = await zte.onuStates(params.pon);
      if (after.some((s) => s.onuIndex === params.onuIndex)) {
        throw new ActionFailure("Perintah hapus dikirim tetapi ONU masih terdaftar di OLT", { output: transcript });
      }
      if (run.subscriptionId) {
        await db.update(subscriptions).set({ onuIndex: null }).where(eq(subscriptions.id, run.subscriptionId));
      }
      return { status: "ok" as const, commands: payload.commands, output: transcript, result: { removed: true, sn: detail.sn } as Record<string, unknown> };
    } finally {
      await session.close();
    }
  }

  /**
   * Kegagalan langkah ONU pada rotasi sesudah skrip mulai dikirim. Hanya penolakan CLI atas perintah yang memuat
   * password (atau sebelumnya) yang PASTI belum mengubah apa pun; selain itu (verifikasi gagal, koneksi putus,
   * perintah sesudah password ditolak) ONU mungkin sudah memakai password baru.
   */
  function toUncertainRotationFailure(e: unknown, payload: Payload): Error {
    if (e instanceof ActionFailure && e.extra.result?.failedLine !== undefined) {
      const passwordIdx = payload.pppoePassword ? payload.commands.findIndex((c) => c.includes(payload.pppoePassword!)) : -1;
      if (passwordIdx >= 0 && Number(e.extra.result.failedLine) - 1 <= passwordIdx) return e;
    }
    const reason = e instanceof ZteCliError ? e.message : e instanceof Error ? e.message : String(e);
    return new UncertainFailure(
      `Hasil di ONU tidak pasti: ${reason}. ONU mungkin SUDAH memakai password baru (router belum diubah, pelanggan bisa offline). Periksa ONU di OLT, lalu tekan Ulangi (password yang sama); jangan dibatalkan.`,
      e instanceof ActionFailure ? e.extra : {},
    );
  }

  /** Mode router untuk rantai rotasi (sama dengan aturan worker jaringan). */
  async function routerMode(mikrotik: { dryRun: boolean; defaultRouterId: string | null }): Promise<OltMode> {
    const routers = await db.select().from(networkDevices).orderBy(asc(networkDevices.name));
    const pick = pickPppoeRouter(routers, mikrotik.defaultRouterId);
    return resolveNetworkMode(mikrotik, pick.ok ? pick.router : null).mode;
  }

  async function doRotate(run: RunRow, olt: OltRow, oltMode: OltMode, payload: Payload, mikrotik: { dryRun: boolean; defaultRouterId: string | null }, lock: OltLockHandle) {
    const params = RotateParams.parse(run.params);
    const target: OltScriptTarget = { pon: params.pon, onuIndex: params.onuIndex };
    if (!run.rotationId || !run.subscriptionId) throw new ActionFailure("Aksi rotasi tidak punya data rotasi");
    const rotationId = run.rotationId;
    const [rotation] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, rotationId));
    if (!rotation || rotation.subscriptionId !== run.subscriptionId) throw new ActionFailure("Rotasi tidak ditemukan");
    if (rotation.status !== "pending") throw new ActionFailure(`Rotasi sudah berstatus '${rotation.status}'; tidak ada yang dikirim ke ONU`);

    const rotationMode = resolveRotationMode(oltMode, oltMode === "live" ? await routerMode(mikrotik) : "dry_run");
    if (rotationMode.mode === "dry_run") {
      const commands = await dryRunScript(payload, target, {});
      // Rantai disimulasikan: ONU dan router tidak diubah, password baru tidak dijadikan password aktif
      await db
        .update(pppoeRotations)
        .set({ status: "simulated", dryRun: true, newPasswordEnc: null, error: null, completedAt: new Date() })
        .where(and(eq(pppoeRotations.id, rotationId), eq(pppoeRotations.status, "pending")));
      return {
        status: "dry_run" as const,
        commands,
        output: `Simulasi rotasi: ${rotationMode.reason ?? "dry-run"}. Urutan yang akan dijalankan: (1) ubah password PPPoE di ONU dan verifikasi, (2) baru sinkron secret MikroTik.`,
        result: { dryRun: true, simulatedSteps: ["onu", "router"], reason: rotationMode.reason } as Record<string, unknown>,
      };
    }

    guard(payload, target, {});
    const session = await openSession(olt, payload.secrets, lock);
    try {
      const zte = ZteOlt.fromSession(session);
      const detail = await zte.onuDetail(params.pon, params.onuIndex);
      if (detail.sn === null) throw new ActionFailure(`ONU ${params.pon}:${params.onuIndex} tidak ditemukan di OLT`);
      // Rotasi memutus pelanggan bila mengenai ONU yang salah: SN tercatat wajib cocok
      assertExpectedSn(params, detail.sn, true, "Rotasi password");
      // Mulai dari sini perintah tulis ke ONU terkirim: kegagalan apa pun yang BUKAN penolakan CLI atas perintah
      // password itu sendiri berarti hasilnya tidak pasti (ONU mungkin sudah memakai password baru)
      let transcript: string;
      try {
        transcript = (await runScript(session, payload.commands, payload.secrets, "Rotasi password di ONU", lock)).transcript;
        const cfg = parseOnuRunningConfig(await session.exec(showOnuRunningConfigCommand(params.pon, params.onuIndex)));
        const wan = cfg.wanIps.find((w) => w.index === 1);
        if (!wan || wan.username !== params.pppoeUsername || wan.password !== payload.pppoePassword) {
          throw new ActionFailure("Perintah dikirim tetapi password PPPoE baru belum terbaca di konfigurasi ONU", { output: transcript });
        }
      } catch (e) {
        throw toUncertainRotationFailure(e, payload);
      }
      // ONU sudah memakai password baru dan terverifikasi -> BARU sekarang router boleh menyusul
      await db
        .update(pppoeRotations)
        .set({ status: "onu_done", dryRun: false, error: null, onuDoneAt: new Date() })
        .where(and(eq(pppoeRotations.id, rotationId), eq(pppoeRotations.status, "pending")));
      let routerQueued = false;
      let queueError: string | null = null;
      try {
        if (!opts.enqueueNetworkJob) throw new Error("antrean jaringan tidak tersedia");
        await opts.enqueueNetworkJob({
          action: "sync_secret",
          subscriptionId: run.subscriptionId,
          reason: "manual",
          actorUserId: run.actorUserId,
          requestedAt: new Date().toISOString(),
          syncPassword: true,
          rotationId,
        });
        routerQueued = true;
      } catch (e) {
        queueError = e instanceof Error ? e.message : String(e);
        await db
          .update(pppoeRotations)
          .set({ error: clip(`ONU sudah, router belum: gagal memasukkan langkah router ke antrean (${queueError}). Tekan Ulangi.`, MAX_ERROR) })
          .where(eq(pppoeRotations.id, rotationId));
      }
      return {
        status: "ok" as const,
        commands: payload.commands,
        output: transcript,
        result: { verified: true, routerQueued, ...(queueError ? { queueError } : {}) } as Record<string, unknown>,
      };
    } finally {
      await session.close();
    }
  }

  // -------------------------------------------------------------------------------------------

  async function process(raw: unknown, attempt: OltAttempt = { attempt: 1, maxAttempts: 1 }): Promise<OltActionOutcome> {
    const parsed = JobSchema.safeParse(raw);
    if (!parsed.success) return { runId: null, status: "failed", detail: "Data job aksi OLT tidak valid", retry: false };
    const [run] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, parsed.data.runId));
    if (!run) return { runId: parsed.data.runId, status: "failed", detail: "Baris aksi OLT tidak ditemukan", retry: false };
    // Idempoten: job yang sudah selesai tidak dijalankan ulang
    if (run.status !== "queued" && run.status !== "running") {
      return { runId: run.id, status: run.status, detail: "Aksi sudah selesai sebelumnya", retry: false };
    }
    if (!OLT_ACTIONS.includes(run.action)) {
      await finalize(run, { status: "failed", mode: null, error: `Jenis aksi tidak dikenal: ${run.action}` });
      return { runId: run.id, status: "failed", detail: "Jenis aksi tidak dikenal", retry: false };
    }
    const read = isOltReadAction(run.action);

    // Aksi tulis TIDAK pernah dijalankan ulang: run yang sudah "running" berarti proses sebelumnya mulai tetapi tidak
    // sempat mencatat hasil (mati/macet, job stalled dikirim ulang BullMQ). Hasilnya tidak pasti -> gagal, bukan ulang.
    if (!read && run.status === "running") {
      const message = `${OLT_ACTION_LABELS[run.action]}: proses sebelumnya mulai tetapi tidak tercatat selesai (worker berhenti?). Hasilnya tidak pasti, periksa ONU di OLT dulu; aksi tulis tidak dikirim ulang otomatis.`;
      if (run.action === "rotate_pppoe" && run.rotationId) {
        await db
          .update(pppoeRotations)
          .set({ status: "onu_unsure", error: clip(message, MAX_ERROR) })
          .where(and(eq(pppoeRotations.id, run.rotationId), eq(pppoeRotations.status, "pending")));
      }
      await finalize(run, { status: "failed", mode: null, error: message });
      return { runId: run.id, status: "failed", detail: clip(message, 300), retry: false };
    }
    // Klaim atomik: aksi tulis hanya dari 'queued' (dua pemroses tidak bisa memegang run yang sama)
    const claimed = await db
      .update(oltActionRuns)
      .set({ status: "running", startedAt: run.startedAt ?? new Date(), attempts: sql`${oltActionRuns.attempts} + 1` })
      .where(and(eq(oltActionRuns.id, run.id), read ? inArray(oltActionRuns.status, ["queued", "running"]) : eq(oltActionRuns.status, "queued")))
      .returning({ id: oltActionRuns.id });
    if (claimed.length === 0) return { runId: run.id, status: "running", detail: "Aksi sedang diproses oleh proses lain", retry: false };

    const [olt] = await db.select().from(olts).where(eq(olts.id, run.oltId));
    const label = OLT_ACTION_LABELS[run.action];
    if (!olt) {
      await finalize(run, { status: "failed", mode: null, error: `${label} gagal: OLT tidak ditemukan` });
      return { runId: run.id, status: "failed", detail: "OLT tidak ditemukan", retry: false };
    }

    const settings = await loadSettings();
    const resolved = resolveOltMode({ zteDryRun: settings.zteDryRun, provisioningDryRun: settings.provisioningDryRun, oltLive: olt.liveMode }, `OLT '${olt.name}'`);
    let secrets: string[] = [];

    try {
      const outcome = await withOltLock(olt.id, async (lock) => {
        if (read) {
          const done =
            run.action === "test_connection" ? await doTestConnection(run, olt, lock) : run.action === "scan_uncfg" ? await doScan(run, olt, lock) : await doDetail(run, olt, lock);
          return { status: "ok" as OltRunStatus, commands: [] as string[], output: done.output, result: done.result as Record<string, unknown> | null };
        }
        const payload = readPayload(run);
        secrets = [...payload.secrets, ...(payload.pppoePassword ? [payload.pppoePassword] : [])];
        switch (run.action) {
          case "provision":
            return doProvision(run, olt, resolved.mode, payload, lock);
          case "onu_reboot":
            return doReboot(run, olt, resolved.mode, payload, lock);
          case "onu_wifi":
            return doWifi(run, olt, resolved.mode, payload, lock);
          case "onu_remove":
            return doRemove(run, olt, resolved.mode, payload, lock);
          default:
            return doRotate(run, olt, resolved.mode, payload, settings.mikrotik, lock);
        }
      });
      await finalize(run, {
        status: outcome.status,
        mode: read ? resolved.mode : outcome.status === "dry_run" ? "dry_run" : "live",
        commands: outcome.commands,
        output: outcome.output,
        result: outcome.result,
        secrets,
      });
      return { runId: run.id, status: outcome.status, detail: clip(outcome.output, 300), retry: false };
    } catch (e) {
      // OLT sedang dipakai proses lain = belum ada yang dikirim; aksi baca dicoba ulang seperti error koneksi
      const transient = e instanceof OltBusyError || (e instanceof ZteCliError && TRANSIENT_CODES.has(e.code));
      if (read && transient && attempt.attempt < attempt.maxAttempts) {
        await db.update(oltActionRuns).set({ error: clip(`Percobaan ${attempt.attempt}/${attempt.maxAttempts}: ${(e as Error).message}`, MAX_ERROR) }).where(eq(oltActionRuns.id, run.id));
        return { runId: run.id, status: "running", detail: (e as Error).message, retry: true };
      }
      const message = e instanceof ActionFailure ? e.message : e instanceof ZteCliError ? `${label} gagal: ${e.message}` : `${label} gagal: ${e instanceof Error ? e.message : String(e)}`;
      const extra = e instanceof ActionFailure ? e.extra : {};
      // Rotasi gagal di langkah ONU: "failed" = pasti belum ada yang berubah (boleh dibatalkan/diulang);
      // "onu_unsure" = perintah sudah terkirim, hasil tidak pasti (hanya boleh diulang dengan password yang sama)
      if (run.action === "rotate_pppoe" && run.rotationId) {
        await db
          .update(pppoeRotations)
          .set({ status: e instanceof UncertainFailure ? "onu_unsure" : "failed", error: clip(redactCliText(message, secrets), MAX_ERROR) })
          .where(and(eq(pppoeRotations.id, run.rotationId), eq(pppoeRotations.status, "pending")));
      }
      await finalize(run, {
        status: "failed",
        mode: resolved.mode,
        commands: extra.commands,
        output: extra.output,
        result: extra.result ?? null,
        error: message,
        secrets,
      });
      return { runId: run.id, status: "failed", detail: clip(redactCliText(message, secrets), 300), retry: false };
    }
  }

  return { process };
}

export type OltActionProcessor = ReturnType<typeof createOltActionProcessor>;

/** Satu baris log untuk konsol worker. */
export function describeOltOutcome(data: unknown, outcome: OltActionOutcome): string {
  const id = (data as { runId?: string } | null)?.runId ?? "?";
  const state = outcome.retry ? "akan dicoba ulang" : outcome.status;
  return `[olt] ${id}: ${state}`;
}
