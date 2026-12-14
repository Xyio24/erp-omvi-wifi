/**
 * Isolir & buka isolir pelanggan PPPoE.
 *
 * - isolir      = ganti profil secret ke profil isolir, lalu putus sesi aktifnya.
 * - buka isolir = ganti profil secret ke profil paket, lalu putus sesi aktifnya.
 * Sesi harus diputus karena profil baru baru berlaku saat pelanggan dial ulang (modem otomatis
 * tersambung lagi dalam hitungan detik).
 *
 * Hasilnya selalu terstruktur (ok | not_found | failed + detail), tidak pernah melempar error,
 * sehingga job harian bisa mencatat hasil per pelanggan ke riwayat isolir.
 */
import { describeError, RouterOsError, type RouterOsErrorCode } from "./errors";
import type { PppActiveApi, PppSecretApi } from "./ppp";

export type ProfileChangeAction = "isolate" | "restore";
export type ProfileChangeStatus = "ok" | "not_found" | "failed";
export type ProfileChangeStep = "lookup" | "set_profile" | "remove_session";

export interface ProfileChangeResult {
  action: ProfileChangeAction;
  status: ProfileChangeStatus;
  username: string;
  /** Profil tujuan (profil isolir atau profil paket). */
  profile: string;
  /** Profil sebelum diubah; null bila tidak diketahui (mis. dry-run tanpa data router). */
  previousProfile: string | null;
  /** Secret sudah memakai profil tujuan sebelumnya; hanya sesi aktif yang diputus. */
  alreadyApplied: boolean;
  /** Jumlah sesi aktif yang diputus. */
  sessionsRemoved: number;
  /** Dijalankan lewat DryRunExecutor: tidak ada perubahan di router. */
  dryRun: boolean;
  /** Langkah yang gagal (hanya untuk status "failed"). */
  failedStep?: ProfileChangeStep;
  /** Kode error driver (hanya untuk status "failed"). */
  errorCode?: RouterOsErrorCode;
  /** Ringkasan berbahasa Indonesia untuk riwayat isolir & UI. */
  detail: string;
}

/** Bagian MikrotikApi yang dibutuhkan isolir. */
export interface PppProfileTarget {
  readonly pppSecret: PppSecretApi;
  readonly pppActive: PppActiveApi;
  readonly dryRun: boolean;
}

/** Isolir: set profil isolir lalu putus sesi aktif. */
export function isolatePppUser(api: PppProfileTarget, username: string, isolateProfile: string): Promise<ProfileChangeResult> {
  return changePppProfile(api, "isolate", username, isolateProfile);
}

/** Buka isolir: kembalikan profil paket lalu putus sesi aktif agar tersambung ulang. */
export function restorePppUser(api: PppProfileTarget, username: string, profile: string): Promise<ProfileChangeResult> {
  return changePppProfile(api, "restore", username, profile);
}

function sessionsText(count: number): string {
  return count === 0 ? "tidak ada sesi aktif" : `${count} sesi aktif diputus agar tersambung ulang dengan profil baru`;
}

function successText(action: ProfileChangeAction, username: string, profile: string, previous: string | null, already: boolean, sessions: number): string {
  const target = action === "isolate" ? `profil isolir '${profile}'` : `profil '${profile}'`;
  if (already) return `Secret '${username}' sudah memakai ${target}; ${sessionsText(sessions)}.`;
  const verb = action === "isolate" ? "dipindah ke" : "dikembalikan ke";
  const before = previous ? ` (sebelumnya '${previous}')` : "";
  return `Secret '${username}' ${verb} ${target}${before}; ${sessionsText(sessions)}.`;
}

function failureText(step: ProfileChangeStep, username: string, profile: string, error: unknown): string {
  const reason = describeError(error);
  switch (step) {
    case "lookup":
      return `Gagal membaca secret '${username}' dari router: ${reason}`;
    case "set_profile":
      return `Gagal mengganti profil secret '${username}' ke '${profile}': ${reason}`;
    case "remove_session":
      return (
        `Profil secret '${username}' sudah '${profile}', tetapi sesi aktif gagal diputus ` +
        `(profil baru berlaku saat pelanggan tersambung ulang): ${reason}`
      );
  }
}

export async function changePppProfile(
  api: PppProfileTarget,
  action: ProfileChangeAction,
  username: string,
  profile: string,
): Promise<ProfileChangeResult> {
  const prefix = api.dryRun ? "Simulasi (dry-run): " : "";
  const base = { action, username, profile, previousProfile: null, alreadyApplied: false, sessionsRemoved: 0, dryRun: api.dryRun };

  if (typeof username !== "string" || username.trim() === "" || typeof profile !== "string" || profile.trim() === "") {
    return {
      ...base,
      status: "failed",
      failedStep: "lookup",
      errorCode: "invalid_argument",
      detail: `${prefix}Username PPPoE dan nama profil wajib diisi`,
    };
  }

  let step: ProfileChangeStep = "lookup";
  let previousProfile: string | null = null;
  let alreadyApplied = false;
  try {
    const secret = await api.pppSecret.get(username);
    if (!secret) {
      return { ...base, status: "not_found", detail: `${prefix}Secret PPPoE '${username}' tidak ditemukan di router` };
    }
    previousProfile = secret.profile || null;
    alreadyApplied = secret.profile === profile;

    step = "set_profile";
    if (!alreadyApplied) await api.pppSecret.setById(secret.id, { profile });

    // Tetap diputus walau profil sudah sama: bisa jadi percobaan sebelumnya gagal di langkah ini,
    // dan dari /ppp/active tidak terlihat profil apa yang sedang dipakai sesi itu.
    step = "remove_session";
    const sessionsRemoved = await api.pppActive.removeByName(username);
    return {
      ...base,
      status: "ok",
      previousProfile,
      alreadyApplied,
      sessionsRemoved,
      detail: prefix + successText(action, username, profile, previousProfile, alreadyApplied, sessionsRemoved),
    };
  } catch (error) {
    return {
      ...base,
      status: "failed",
      previousProfile,
      alreadyApplied,
      failedStep: step,
      ...(error instanceof RouterOsError ? { errorCode: error.code } : {}),
      detail: prefix + failureText(step, username, profile, error),
    };
  }
}
