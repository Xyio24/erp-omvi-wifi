/**
 * Aksi PPPoE tingkat tinggi untuk antrean jaringan ERP: sinkron secret, nonaktifkan secret, putus
 * sesi, plus satu pintu `runPppAction` yang juga mencakup isolir / buka isolir.
 *
 * Sama seperti isolate/restore: hasil SELALU terstruktur (ok | not_found | failed + detail
 * berbahasa Indonesia) dan tidak pernah melempar error, sehingga worker bisa mencatat hasil per
 * pelanggan dan memutuskan percobaan ulang dari `errorCode` (mis. koneksi putus).
 *
 * Dry-run tanpa data router (DryRunExecutor tanpa `reads`): lookup sintetis selalu "menemukan"
 * item, jadi sinkron secret dianggap membuat secret baru (pratinjau `/ppp/secret/add`).
 */
import { isSyntheticDryRunId } from "./dry-run";
import { describeError, RouterOsError, type RouterOsErrorCode } from "./errors";
import { changePppProfile } from "./isolation";
import type { PppActiveApi, PppSecret, PppSecretApi, PppService } from "./ppp";

/** Bagian MikrotikApi yang dibutuhkan aksi PPPoE. */
export interface PppActionTarget {
  readonly pppSecret: PppSecretApi;
  readonly pppActive: PppActiveApi;
  readonly dryRun: boolean;
}

/** Kode error tambahan di luar error driver: password PPPoE belum ada di ERP. */
export type PppActionErrorCode = RouterOsErrorCode | "missing_password";

// ---------------------------------------------------------------------------
// Sinkron secret (buat atau perbarui)
// ---------------------------------------------------------------------------

export interface SecretSyncInput {
  username: string;
  /** null = password tidak diketahui ERP: secret lama tetap memakai password di router, secret baru tidak bisa dibuat. */
  password: string | null;
  profile: string;
  /** Komentar secret, mis. ID pelanggan. undefined = tidak diubah. */
  comment?: string;
  /** Default false (secret aktif). */
  disabled?: boolean;
  /** Default "pppoe". */
  service?: PppService;
}

export type SecretSyncStatus = "created" | "updated" | "failed";
export type SecretSyncStep = "lookup" | "create" | "update" | "remove_session";

export interface SecretSyncResult {
  status: SecretSyncStatus;
  username: string;
  profile: string;
  /** Profil secret di router sebelum diubah; null bila secret baru / tidak diketahui. */
  previousProfile: string | null;
  /** Profil atau status nonaktif berubah: sesi aktif diputus agar langsung berlaku. */
  sessionReset: boolean;
  sessionsRemoved: number;
  dryRun: boolean;
  failedStep?: SecretSyncStep;
  errorCode?: PppActionErrorCode;
  detail: string;
}

function prefixOf(api: PppActionTarget): string {
  return api.dryRun ? "Simulasi (dry-run): " : "";
}

function blank(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === "";
}

function errorCodeOf(error: unknown): RouterOsErrorCode | undefined {
  return error instanceof RouterOsError ? error.code : undefined;
}

/** Secret yang benar-benar ada di router (bukan item sintetis dry-run). */
async function findRealSecret(api: PppActionTarget, username: string): Promise<PppSecret | null> {
  const found = await api.pppSecret.get(username);
  if (!found) return null;
  return api.dryRun && isSyntheticDryRunId(found.id) ? null : found;
}

/**
 * Buat secret bila belum ada, atau perbarui password/profil/komentar/status nonaktifnya.
 * Sesi aktif hanya diputus bila profil atau status nonaktif berubah (ganti paket, isolir lewat
 * sinkron): ganti password saja TIDAK memutus sesi, supaya pelanggan yang modemnya belum diubah
 * tidak langsung offline.
 */
export async function syncPppSecret(api: PppActionTarget, input: SecretSyncInput): Promise<SecretSyncResult> {
  const prefix = prefixOf(api);
  const disabled = input.disabled ?? false;
  const base = {
    username: input.username,
    profile: input.profile,
    previousProfile: null,
    sessionReset: false,
    sessionsRemoved: 0,
    dryRun: api.dryRun,
  };
  if (blank(input.username) || blank(input.profile)) {
    return { ...base, status: "failed", failedStep: "lookup", errorCode: "invalid_argument", detail: `${prefix}Username PPPoE dan nama profil wajib diisi` };
  }

  let step: SecretSyncStep = "lookup";
  let previousProfile: string | null = null;
  let sessionReset = false;
  try {
    const existing = await findRealSecret(api, input.username);
    if (!existing) {
      if (input.password === null || input.password === "") {
        return {
          ...base,
          status: "failed",
          failedStep: "create",
          errorCode: "missing_password",
          detail: `${prefix}Secret '${input.username}' belum ada di router dan password PPPoE belum diisi di ERP; secret tidak bisa dibuat`,
        };
      }
      step = "create";
      await api.pppSecret.add({
        name: input.username,
        password: input.password,
        profile: input.profile,
        service: input.service ?? "pppoe",
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
        ...(disabled ? { disabled: true } : {}),
      });
      return {
        ...base,
        status: "created",
        detail: `${prefix}Secret '${input.username}' dibuat dengan profil '${input.profile}'${disabled ? " (nonaktif)" : ""}.`,
      };
    }

    previousProfile = existing.profile || null;
    const profileChanged = existing.profile !== input.profile;
    const disabledChanged = existing.disabled !== disabled;
    step = "update";
    await api.pppSecret.setById(existing.id, {
      ...(input.password !== null && input.password !== "" ? { password: input.password } : {}),
      profile: input.profile,
      service: input.service ?? "pppoe",
      ...(input.comment !== undefined ? { comment: input.comment } : {}),
      disabled,
    });

    let sessionsRemoved = 0;
    sessionReset = profileChanged || (disabled && disabledChanged);
    if (sessionReset) {
      step = "remove_session";
      sessionsRemoved = await api.pppActive.removeByName(input.username);
    }
    const changes = [
      profileChanged ? `profil '${previousProfile ?? "-"}' -> '${input.profile}'` : `profil tetap '${input.profile}'`,
      disabledChanged ? (disabled ? "dinonaktifkan" : "diaktifkan kembali") : null,
      input.password !== null && input.password !== "" ? "password disamakan dengan ERP" : "password tidak diubah",
    ].filter(Boolean);
    const sessions = sessionReset
      ? sessionsRemoved > 0
        ? `; ${sessionsRemoved} sesi aktif diputus agar perubahan langsung berlaku`
        : "; tidak ada sesi aktif"
      : "";
    return {
      ...base,
      status: "updated",
      previousProfile,
      sessionReset,
      sessionsRemoved,
      detail: `${prefix}Secret '${input.username}' diperbarui: ${changes.join(", ")}${sessions}.`,
    };
  } catch (error) {
    const what: Record<SecretSyncStep, string> = {
      lookup: "membaca secret",
      create: "membuat secret",
      update: "memperbarui secret",
      remove_session: "memutus sesi aktif",
    };
    return {
      ...base,
      status: "failed",
      previousProfile,
      sessionReset,
      failedStep: step,
      ...(errorCodeOf(error) ? { errorCode: errorCodeOf(error) } : {}),
      detail: `${prefix}Gagal ${what[step]} '${input.username}': ${describeError(error)}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Nonaktifkan secret (berhenti / ditangguhkan)
// ---------------------------------------------------------------------------

export type SecretDisableStep = "lookup" | "disable" | "remove_session";

export interface SecretDisableResult {
  status: "ok" | "not_found" | "failed";
  username: string;
  alreadyDisabled: boolean;
  sessionsRemoved: number;
  dryRun: boolean;
  failedStep?: SecretDisableStep;
  errorCode?: RouterOsErrorCode;
  detail: string;
}

/** Nonaktifkan secret lalu putus sesi aktifnya (sesi lama tidak berhenti sendiri saat secret dinonaktifkan). */
export async function disablePppSecret(api: PppActionTarget, username: string): Promise<SecretDisableResult> {
  const prefix = prefixOf(api);
  const base = { username, alreadyDisabled: false, sessionsRemoved: 0, dryRun: api.dryRun };
  if (blank(username)) {
    return { ...base, status: "failed", failedStep: "lookup", errorCode: "invalid_argument", detail: `${prefix}Username PPPoE wajib diisi` };
  }
  let step: SecretDisableStep = "lookup";
  let alreadyDisabled = false;
  try {
    const secret = await api.pppSecret.get(username);
    if (!secret) return { ...base, status: "not_found", detail: `${prefix}Secret PPPoE '${username}' tidak ditemukan di router` };
    alreadyDisabled = secret.disabled;
    if (!alreadyDisabled) {
      step = "disable";
      await api.pppSecret.setById(secret.id, { disabled: true });
    }
    step = "remove_session";
    const sessionsRemoved = await api.pppActive.removeByName(username);
    const what = alreadyDisabled ? `Secret '${username}' sudah nonaktif` : `Secret '${username}' dinonaktifkan`;
    const sessions = sessionsRemoved > 0 ? `${sessionsRemoved} sesi aktif diputus` : "tidak ada sesi aktif";
    return { ...base, status: "ok", alreadyDisabled, sessionsRemoved, detail: `${prefix}${what}; ${sessions}.` };
  } catch (error) {
    const what: Record<SecretDisableStep, string> = { lookup: "membaca secret", disable: "menonaktifkan secret", remove_session: "memutus sesi aktif" };
    return {
      ...base,
      status: "failed",
      alreadyDisabled,
      failedStep: step,
      ...(errorCodeOf(error) ? { errorCode: errorCodeOf(error) } : {}),
      detail: `${prefix}Gagal ${what[step]} '${username}': ${describeError(error)}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Putus sesi
// ---------------------------------------------------------------------------

export interface SessionKickResult {
  status: "ok" | "failed";
  username: string;
  sessionsRemoved: number;
  dryRun: boolean;
  errorCode?: RouterOsErrorCode;
  detail: string;
}

/** Putus semua sesi aktif username (modem pelanggan akan dial ulang dalam hitungan detik). */
export async function kickPppSessions(api: PppActionTarget, username: string): Promise<SessionKickResult> {
  const prefix = prefixOf(api);
  const base = { username, sessionsRemoved: 0, dryRun: api.dryRun };
  if (blank(username)) return { ...base, status: "failed", errorCode: "invalid_argument", detail: `${prefix}Username PPPoE wajib diisi` };
  try {
    const sessionsRemoved = await api.pppActive.removeByName(username);
    return {
      ...base,
      status: "ok",
      sessionsRemoved,
      detail:
        sessionsRemoved > 0
          ? `${prefix}${sessionsRemoved} sesi aktif '${username}' diputus.`
          : `${prefix}Tidak ada sesi aktif '${username}' di router.`,
    };
  } catch (error) {
    return {
      ...base,
      status: "failed",
      ...(errorCodeOf(error) ? { errorCode: errorCodeOf(error) } : {}),
      detail: `${prefix}Gagal memutus sesi '${username}': ${describeError(error)}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Satu pintu untuk antrean jaringan
// ---------------------------------------------------------------------------

export type PppActionKind = "isolate" | "restore" | "sync_secret" | "disable_secret" | "kick_session";

export interface PppActionInput {
  username: string;
  /**
   * Profil tujuan: profil isolir (isolate), profil paket (restore), atau profil yang diinginkan
   * untuk secret (sync_secret). Tidak dipakai disable_secret / kick_session.
   */
  profile?: string;
  /** Hanya sync_secret. */
  password?: string | null;
  /** Hanya sync_secret. */
  comment?: string;
  /** Hanya sync_secret: secret dinonaktifkan (layanan ditangguhkan). */
  disabled?: boolean;
}

export interface PppActionResult {
  kind: PppActionKind;
  /** ok = berhasil (atau sudah sesuai); not_found = secret tidak ada; failed = gagal (lihat errorCode). */
  status: "ok" | "not_found" | "failed";
  dryRun: boolean;
  sessionsRemoved: number;
  errorCode?: PppActionErrorCode;
  detail: string;
}

/** Jalankan satu aksi PPPoE. Tidak pernah melempar error. */
export async function runPppAction(api: PppActionTarget, kind: PppActionKind, input: PppActionInput): Promise<PppActionResult> {
  const common = { kind, dryRun: api.dryRun };
  switch (kind) {
    case "isolate":
    case "restore": {
      const r = await changePppProfile(api, kind, input.username, input.profile ?? "");
      return { ...common, status: r.status, sessionsRemoved: r.sessionsRemoved, ...(r.errorCode ? { errorCode: r.errorCode } : {}), detail: r.detail };
    }
    case "sync_secret": {
      const r = await syncPppSecret(api, {
        username: input.username,
        password: input.password ?? null,
        profile: input.profile ?? "",
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
        disabled: input.disabled ?? false,
      });
      return {
        ...common,
        status: r.status === "failed" ? "failed" : "ok",
        sessionsRemoved: r.sessionsRemoved,
        ...(r.errorCode ? { errorCode: r.errorCode } : {}),
        detail: r.detail,
      };
    }
    case "disable_secret": {
      const r = await disablePppSecret(api, input.username);
      return { ...common, status: r.status, sessionsRemoved: r.sessionsRemoved, ...(r.errorCode ? { errorCode: r.errorCode } : {}), detail: r.detail };
    }
    case "kick_session": {
      const r = await kickPppSessions(api, input.username);
      return { ...common, status: r.status, sessionsRemoved: r.sessionsRemoved, ...(r.errorCode ? { errorCode: r.errorCode } : {}), detail: r.detail };
    }
    default: {
      const unknown: never = kind;
      return { ...common, status: "failed", sessionsRemoved: 0, errorCode: "invalid_argument", detail: `Aksi PPPoE tidak dikenal: ${String(unknown)}` };
    }
  }
}

/**
 * Error koneksi yang layak dicoba ulang (router reboot, jaringan putus, timeout). Error lain
 * (login ditolak, sertifikat tidak cocok, perintah ditolak router) tidak akan sembuh sendiri.
 */
export function isTransientRouterError(code: PppActionErrorCode | undefined): boolean {
  return code === "connection_failed" || code === "timeout" || code === "disconnected" || code === "fatal";
}
