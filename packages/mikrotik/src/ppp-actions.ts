/**
 * Aksi PPPoE tingkat tinggi untuk antrean jaringan ERP: isolir, buka isolir, sinkron secret,
 * nonaktifkan secret, putus sesi, dan adopsi secret lama. Semuanya memakai lapisan pengaman
 * (safety.ts) dan aturan keselamatan router (keputusan pemilik #22):
 *
 * - Pencarian persis nama: 0 hasil -> buat (hanya sync_secret), 1 hasil -> ubah, lebih dari 1 ->
 *   BERHENTI dengan error (nama ganda di router), tidak ada yang diubah.
 * - Hanya secret milik ERP (komentar `omvi:<kode pelanggan>`) yang diubah. Secret tanpa penanda
 *   TIDAK disentuh; harus diadopsi dulu (adoptPppSecret) setelah selisihnya ditinjau. Secret
 *   bertanda milik pelanggan lain juga ditolak.
 * - Selisih (sebelum -> sesudah) dihitung dulu, hanya kolom yang berbeda yang ditulis, lalu hasilnya
 *   dibaca ulang dan dicocokkan; ketidakcocokan dilaporkan sebagai gagal (verification_failed).
 * - Secret tidak pernah dihapus (berhenti = nonaktif + putus sesi) dan local/remote-address tidak
 *   pernah ditulis (dipaksa oleh daftar putih).
 *
 * Hasil SELALU terstruktur (ok | not_found | failed + detail berbahasa Indonesia + daftar perubahan)
 * dan tidak pernah melempar error, sehingga worker bisa mencatat hasil per pelanggan dan memutuskan
 * percobaan ulang dari `errorCode` (mis. koneksi putus).
 *
 * Dry-run tanpa data router (DryRunExecutor tanpa `reads`): lookup sintetis dianggap "ada dan milik
 * ERP", kecuali sinkron secret yang dianggap membuat secret baru (pratinjau `/ppp/secret/add`).
 * Dry-run dengan `reads` memakai keadaan router sebenarnya, jadi pratinjau (termasuk penolakan
 * "belum dikelola ERP") sama dengan hasil mode live.
 */
import { isSyntheticDryRunId } from "./dry-run";
import { describeError, RouterOsError, type RouterOsErrorCode } from "./errors";
import type { PppActiveApi, PppSecret, PppSecretApi, PppSecretPatch } from "./ppp";
import { adoptedComment, managedComment, parseManagedComment } from "./safety";

/** Bagian MikrotikApi yang dibutuhkan aksi PPPoE. */
export interface PppActionTarget {
  readonly pppSecret: PppSecretApi;
  readonly pppActive: PppActiveApi;
  readonly dryRun: boolean;
}

/** Kode error: error driver + penolakan aturan keselamatan ERP. */
export type PppActionErrorCode =
  | RouterOsErrorCode
  /** Password PPPoE belum ada di ERP, secret baru tidak bisa dibuat. */
  | "missing_password"
  /** Secret ada di router tetapi tanpa penanda `omvi:` (belum diadopsi ERP). */
  | "not_managed"
  /** Lebih dari satu secret bernama sama di router. */
  | "duplicate_secret"
  /** Penanda secret menunjuk pelanggan lain. */
  | "owned_by_other"
  /** Hasil tulis tidak sama dengan yang diharapkan saat dibaca ulang. */
  | "verification_failed";

export type PppActionKind = "isolate" | "restore" | "sync_secret" | "disable_secret" | "kick_session" | "adopt_secret";

/** Satu perubahan pada secret: nilai sebelum -> sesudah (password selalu "***", tidak dibaca dari router). */
export interface FieldChange {
  field: "profile" | "disabled" | "comment" | "password";
  before: string | null;
  after: string | null;
}

export interface PppActionInput {
  username: string;
  /**
   * ID pelanggan untuk penanda secret (`omvi:<kode>`). WAJIB untuk semua aksi yang mengubah secret;
   * dipakai juga untuk memastikan secret memang milik pelanggan ini.
   */
  customerCode?: string;
  /**
   * Profil tujuan: profil isolir (isolate), profil paket (restore), atau profil yang diinginkan
   * untuk secret (sync_secret). Tidak dipakai aksi lain.
   */
  profile?: string;
  /** Hanya sync_secret. null = password tidak diketahui ERP. */
  password?: string | null;
  /**
   * Hanya sync_secret pada secret yang SUDAH ADA: tulis password ERP ke router. Default false,
   * supaya ganti paket tidak menimpa password lama yang masih dipakai modem pelanggan. Secret baru
   * selalu dibuat dengan password ERP.
   */
  updatePassword?: boolean;
  /** Hanya sync_secret: secret dinonaktifkan (layanan ditangguhkan). */
  disabled?: boolean;
}

export interface PppActionResult {
  kind: PppActionKind;
  /** ok = berhasil (atau sudah sesuai); not_found = secret tidak ada; failed = gagal (lihat errorCode). */
  status: "ok" | "not_found" | "failed";
  dryRun: boolean;
  sessionsRemoved: number;
  /** Perubahan pada secret (sebelum -> sesudah); kosong bila tidak ada yang berubah. */
  changes: FieldChange[];
  /** true bila hasil tulis sudah dibaca ulang dari router dan cocok (hanya mode live). */
  verified: boolean;
  /** Secret baru dibuat. */
  created: boolean;
  errorCode?: PppActionErrorCode;
  detail: string;
}

const KIND_LABEL: Record<PppActionKind, string> = {
  isolate: "isolir",
  restore: "buka isolir",
  sync_secret: "sinkron secret",
  disable_secret: "nonaktifkan secret",
  kick_session: "putus sesi",
  adopt_secret: "adopsi secret",
};

function blank(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === "";
}

/** Ringkas daftar perubahan untuk riwayat/UI, mis. "profil 'PAKET-10M' -> 'ISOLIR'". */
export function describeChanges(changes: readonly FieldChange[]): string {
  const state = (v: string | null) => (v === "true" ? "nonaktif" : "aktif");
  return changes
    .map((c) => {
      if (c.field === "disabled") return c.before === null ? `status ${state(c.after)}` : `status ${state(c.before)} -> ${state(c.after)}`;
      const label = c.field === "profile" ? "profil" : c.field === "comment" ? "komentar" : "password";
      return c.before === null ? `${label} '${c.after ?? ""}'` : `${label} '${c.before}' -> '${c.after ?? ""}'`;
    })
    .join(", ");
}

type Located =
  | { kind: "none" }
  | { kind: "one"; secret: PppSecret; synthetic: boolean }
  | { kind: "duplicate"; count: number };

/** Cari secret persis nama; mendeteksi nama ganda dan item sintetis dry-run. */
async function locate(api: PppActionTarget, username: string): Promise<Located> {
  const found = await api.pppSecret.findAll(username);
  if (found.length > 1) return { kind: "duplicate", count: found.length };
  const secret = found[0];
  if (!secret) return { kind: "none" };
  return { kind: "one", secret, synthetic: api.dryRun && isSyntheticDryRunId(secret.id) };
}

class Builder {
  readonly #api: PppActionTarget;
  readonly #kind: PppActionKind;
  readonly #prefix: string;

  constructor(api: PppActionTarget, kind: PppActionKind) {
    this.#api = api;
    this.#kind = kind;
    this.#prefix = api.dryRun ? "Simulasi (dry-run): " : "";
  }

  result(partial: Partial<PppActionResult> & Pick<PppActionResult, "status" | "detail">): PppActionResult {
    return {
      kind: this.#kind,
      dryRun: this.#api.dryRun,
      sessionsRemoved: 0,
      changes: [],
      verified: false,
      created: false,
      ...partial,
      detail: `${this.#prefix}${partial.detail}`,
    };
  }

  fail(errorCode: PppActionErrorCode, detail: string, extra: Partial<PppActionResult> = {}): PppActionResult {
    return this.result({ ...extra, status: "failed", errorCode, detail });
  }

  /** Hasil untuk lokasi yang tidak boleh dilanjutkan (nama ganda, bukan milik ERP, milik pelanggan lain). */
  refuse(located: Located, username: string, customerCode: string | undefined): PppActionResult | null {
    if (located.kind === "duplicate") {
      return this.fail(
        "duplicate_secret",
        `Ada ${located.count} secret bernama '${username}' di router; tidak ada yang diubah. Hapus/ubah nama duplikatnya secara manual di router lalu coba lagi`,
      );
    }
    if (located.kind !== "one" || located.synthetic) return null;
    const tag = parseManagedComment(located.secret.comment);
    if (!tag) {
      return this.fail(
        "not_managed",
        `Secret '${username}' di router belum dikelola ERP (komentar tanpa penanda 'omvi:'); tidak diubah. Adopsi dulu di halaman Rekonsiliasi MikroTik`,
      );
    }
    if (customerCode !== undefined && tag.code !== customerCode) {
      return this.fail("owned_by_other", `Secret '${username}' di router bertanda milik pelanggan '${tag.code}', bukan '${customerCode}'; tidak diubah`);
    }
    return null;
  }
}

function errorCodeOf(error: unknown): RouterOsErrorCode | undefined {
  return error instanceof RouterOsError ? error.code : undefined;
}

/** Selisih kolom yang diinginkan terhadap secret yang ada. Hanya kolom berbeda yang masuk patch. */
function planPatch(
  existing: PppSecret,
  synthetic: boolean,
  want: { profile?: string; disabled?: boolean; password?: string },
): { patch: PppSecretPatch; changes: FieldChange[] } {
  const patch: PppSecretPatch = {};
  const changes: FieldChange[] = [];
  const known = !synthetic;
  if (want.profile !== undefined && (!known || existing.profile !== want.profile)) {
    patch.profile = want.profile;
    changes.push({ field: "profile", before: known ? existing.profile || null : null, after: want.profile });
  }
  if (want.disabled !== undefined && (!known || existing.disabled !== want.disabled)) {
    patch.disabled = want.disabled;
    changes.push({ field: "disabled", before: known ? String(existing.disabled) : null, after: String(want.disabled) });
  }
  if (want.password !== undefined) {
    patch.password = want.password;
    changes.push({ field: "password", before: null, after: "***" });
  }
  return { patch, changes };
}

/** Baca ulang secret dan cocokkan kolom yang baru ditulis. null = cocok, selain itu alasan. */
async function verifySecret(
  api: PppActionTarget,
  username: string,
  expect: { profile?: string; disabled?: boolean; comment?: string },
): Promise<string | null> {
  const found = await api.pppSecret.findAll(username);
  if (found.length !== 1) return `setelah ditulis ada ${found.length} secret bernama '${username}' di router`;
  const secret = found[0]!;
  const problems: string[] = [];
  if (expect.profile !== undefined && secret.profile !== expect.profile) problems.push(`profil '${secret.profile}' (seharusnya '${expect.profile}')`);
  if (expect.disabled !== undefined && secret.disabled !== expect.disabled) problems.push(`status ${secret.disabled ? "nonaktif" : "aktif"} (seharusnya ${expect.disabled ? "nonaktif" : "aktif"})`);
  if (expect.comment !== undefined && secret.comment !== expect.comment) problems.push("komentar tidak sesuai");
  return problems.length ? problems.join("; ") : null;
}

function sessionsText(count: number): string {
  return count === 0 ? "tidak ada sesi aktif" : `${count} sesi aktif diputus agar tersambung ulang`;
}

// ---------------------------------------------------------------------------
// Isolir / buka isolir / nonaktifkan: ubah secret yang sudah ada
// ---------------------------------------------------------------------------

async function changeExisting(api: PppActionTarget, kind: "isolate" | "restore" | "disable_secret", input: PppActionInput): Promise<PppActionResult> {
  const b = new Builder(api, kind);
  const { username } = input;
  const label = KIND_LABEL[kind];
  if (blank(username) || blank(input.customerCode) || (kind !== "disable_secret" && blank(input.profile))) {
    return b.fail("invalid_argument", `Username PPPoE${kind === "disable_secret" ? "" : ", nama profil"} dan ID pelanggan wajib diisi`);
  }
  let step = "membaca secret";
  let changes: FieldChange[] = [];
  try {
    const located = await locate(api, username);
    if (located.kind === "none") return b.result({ status: "not_found", detail: `Secret PPPoE '${username}' tidak ditemukan di router` });
    const refused = b.refuse(located, username, input.customerCode);
    if (refused) return refused;
    const { secret, synthetic } = located as Extract<Located, { kind: "one" }>;

    const wantProfile = kind === "disable_secret" ? undefined : input.profile;
    const wantDisabled = kind === "disable_secret" ? true : undefined;
    const plan = planPatch(secret, synthetic, { ...(wantProfile !== undefined ? { profile: wantProfile } : {}), ...(wantDisabled !== undefined ? { disabled: wantDisabled } : {}) });
    changes = plan.changes;
    if (changes.length > 0) {
      step = "memperbarui secret";
      await api.pppSecret.setById(secret.id, plan.patch);
    }
    let verified = false;
    if (changes.length > 0 && !api.dryRun) {
      step = "membaca ulang secret";
      const problem = await verifySecret(api, username, {
        ...(wantProfile !== undefined ? { profile: wantProfile } : {}),
        ...(wantDisabled !== undefined ? { disabled: wantDisabled } : {}),
      });
      if (problem) return b.fail("verification_failed", `Verifikasi ${label} '${username}' gagal: ${problem}`, { changes });
      verified = true;
    }
    // Tetap diputus walau secret sudah sesuai: percobaan sebelumnya bisa gagal di langkah ini dan
    // dari /ppp/active tidak terlihat profil apa yang dipakai sesi itu.
    step = "memutus sesi aktif";
    const sessionsRemoved = await api.pppActive.removeByName(username);
    const what = changes.length > 0 ? `Secret '${username}' diubah: ${describeChanges(changes)}` : `Secret '${username}' sudah sesuai`;
    return b.result({
      status: "ok",
      sessionsRemoved,
      changes,
      verified,
      detail: `${what}; ${sessionsText(sessionsRemoved)}.`,
    });
  } catch (error) {
    const code = errorCodeOf(error);
    return b.fail(code ?? "protocol", `Gagal ${step} '${username}' (${label}): ${describeError(error)}`, { changes });
  }
}

// ---------------------------------------------------------------------------
// Sinkron secret: buat atau perbarui
// ---------------------------------------------------------------------------

/**
 * Buat secret bila belum ada (bertanda `omvi:<kode>`), atau perbarui profil/status nonaktif (dan
 * password bila `updatePassword`) secret milik ERP. Sesi aktif diputus hanya bila profil atau status
 * nonaktif berubah (ganti paket, isolir lewat sinkron): ganti password saja TIDAK memutus sesi,
 * supaya pelanggan yang modemnya belum diubah tidak langsung offline.
 */
async function syncSecret(api: PppActionTarget, input: PppActionInput): Promise<PppActionResult> {
  const b = new Builder(api, "sync_secret");
  const { username } = input;
  const disabled = input.disabled ?? false;
  if (blank(username) || blank(input.profile) || blank(input.customerCode)) {
    return b.fail("invalid_argument", "Username PPPoE, nama profil dan ID pelanggan wajib diisi");
  }
  const profile = input.profile!;
  const code = input.customerCode!;
  const password = typeof input.password === "string" && input.password !== "" ? input.password : null;
  let step = "membaca secret";
  let changes: FieldChange[] = [];
  try {
    const located = await locate(api, username);
    const refused = b.refuse(located, username, code);
    if (refused) return refused;
    const existing = located.kind === "one" && !located.synthetic ? located.secret : null;

    if (!existing) {
      if (password === null) {
        return b.fail("missing_password", `Secret '${username}' belum ada di router dan password PPPoE belum diisi di ERP; secret tidak bisa dibuat`);
      }
      const comment = managedComment(code);
      changes = [
        { field: "profile", before: null, after: profile },
        { field: "disabled", before: null, after: String(disabled) },
        { field: "comment", before: null, after: comment },
        { field: "password", before: null, after: "***" },
      ];
      step = "membuat secret";
      await api.pppSecret.add({ name: username, password, profile, service: "pppoe", comment, ...(disabled ? { disabled: true } : {}) });
      let verified = false;
      if (!api.dryRun) {
        step = "membaca ulang secret";
        const problem = await verifySecret(api, username, { profile, disabled, comment });
        if (problem) return b.fail("verification_failed", `Verifikasi secret baru '${username}' gagal: ${problem}`, { changes, created: true });
        verified = true;
      }
      return b.result({
        status: "ok",
        created: true,
        changes,
        verified,
        detail: `Secret '${username}' dibuat dengan profil '${profile}'${disabled ? " (nonaktif)" : ""}, bertanda '${comment}'.`,
      });
    }

    const wantPassword = input.updatePassword && password !== null ? password : undefined;
    const plan = planPatch(existing, false, { profile, disabled, ...(wantPassword !== undefined ? { password: wantPassword } : {}) });
    changes = plan.changes;
    const profileChanged = changes.some((c) => c.field === "profile");
    const nowDisabled = changes.some((c) => c.field === "disabled" && c.after === "true");
    if (changes.length > 0) {
      step = "memperbarui secret";
      await api.pppSecret.setById(existing.id, plan.patch);
    }
    let verified = false;
    if (changes.length > 0 && !api.dryRun) {
      step = "membaca ulang secret";
      const problem = await verifySecret(api, username, { profile, disabled });
      if (problem) return b.fail("verification_failed", `Verifikasi secret '${username}' gagal: ${problem}`, { changes });
      verified = true;
    }
    let sessionsRemoved = 0;
    const reset = profileChanged || nowDisabled;
    if (reset) {
      step = "memutus sesi aktif";
      sessionsRemoved = await api.pppActive.removeByName(username);
    }
    const what = changes.length > 0 ? `Secret '${username}' diperbarui: ${describeChanges(changes)}` : `Secret '${username}' sudah sesuai dengan ERP`;
    const note = !reset ? "" : `; ${sessionsText(sessionsRemoved)}`;
    return b.result({ status: "ok", sessionsRemoved, changes, verified, detail: `${what}${note}.` });
  } catch (error) {
    return b.fail(errorCodeOf(error) ?? "protocol", `Gagal ${step} '${username}' (sinkron secret): ${describeError(error)}`, { changes });
  }
}

// ---------------------------------------------------------------------------
// Adopsi: beri penanda ERP pada secret lama
// ---------------------------------------------------------------------------

/**
 * Adopsi secret yang sudah ada di router (mis. hasil migrasi): HANYA menambahkan penanda
 * `omvi:<kode>` di awal komentar (komentar lama dipertahankan). Profil, password, dan kolom lain
 * tidak disentuh. Selisih ditampilkan dulu lewat dry-run (`changes`).
 */
async function adoptSecret(api: PppActionTarget, input: PppActionInput): Promise<PppActionResult> {
  const b = new Builder(api, "adopt_secret");
  const { username } = input;
  if (blank(username) || blank(input.customerCode)) return b.fail("invalid_argument", "Username PPPoE dan ID pelanggan wajib diisi");
  const code = input.customerCode!;
  let step = "membaca secret";
  let changes: FieldChange[] = [];
  try {
    const located = await locate(api, username);
    if (located.kind === "none") return b.result({ status: "not_found", detail: `Secret PPPoE '${username}' tidak ditemukan di router` });
    if (located.kind === "duplicate") return b.refuse(located, username, code)!;
    const { secret, synthetic } = located;

    if (!synthetic) {
      const tag = parseManagedComment(secret.comment);
      if (tag && tag.code === code) return b.result({ status: "ok", detail: `Secret '${username}' sudah dikelola ERP (bertanda '${managedComment(code)}'); tidak ada perubahan.` });
      if (tag) return b.fail("owned_by_other", `Secret '${username}' sudah bertanda milik pelanggan '${tag.code}', bukan '${code}'; tidak diadopsi`);
    }
    const comment = adoptedComment(code, synthetic ? null : secret.comment);
    changes = [{ field: "comment", before: synthetic ? null : secret.comment, after: comment }];
    step = "menambahkan penanda";
    await api.pppSecret.setById(secret.id, { comment });
    let verified = false;
    if (!api.dryRun) {
      step = "membaca ulang secret";
      const problem = await verifySecret(api, username, { comment });
      if (problem) return b.fail("verification_failed", `Verifikasi adopsi '${username}' gagal: ${problem}`, { changes });
      verified = true;
    }
    return b.result({ status: "ok", changes, verified, detail: `Secret '${username}' diadopsi ERP: komentar menjadi '${comment}'. Kolom lain tidak diubah.` });
  } catch (error) {
    return b.fail(errorCodeOf(error) ?? "protocol", `Gagal ${step} '${username}' (adopsi secret): ${describeError(error)}`, { changes });
  }
}

// ---------------------------------------------------------------------------
// Putus sesi
// ---------------------------------------------------------------------------

/** Putus semua sesi aktif username (modem pelanggan akan dial ulang dalam hitungan detik). Secret tidak diubah. */
async function kickSession(api: PppActionTarget, input: PppActionInput): Promise<PppActionResult> {
  const b = new Builder(api, "kick_session");
  const { username } = input;
  if (blank(username)) return b.fail("invalid_argument", "Username PPPoE wajib diisi");
  try {
    const sessionsRemoved = await api.pppActive.removeByName(username);
    return b.result({
      status: "ok",
      sessionsRemoved,
      detail: sessionsRemoved > 0 ? `${sessionsRemoved} sesi aktif '${username}' diputus.` : `Tidak ada sesi aktif '${username}' di router.`,
    });
  } catch (error) {
    return b.fail(errorCodeOf(error) ?? "protocol", `Gagal memutus sesi '${username}': ${describeError(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Satu pintu untuk antrean jaringan
// ---------------------------------------------------------------------------

/** Jalankan satu aksi PPPoE. Tidak pernah melempar error. */
export async function runPppAction(api: PppActionTarget, kind: PppActionKind, input: PppActionInput): Promise<PppActionResult> {
  switch (kind) {
    case "isolate":
    case "restore":
    case "disable_secret":
      return changeExisting(api, kind, input);
    case "sync_secret":
      return syncSecret(api, input);
    case "adopt_secret":
      return adoptSecret(api, input);
    case "kick_session":
      return kickSession(api, input);
    default: {
      const unknown: never = kind;
      return new Builder(api, "kick_session").fail("invalid_argument", `Aksi PPPoE tidak dikenal: ${String(unknown)}`);
    }
  }
}

/**
 * Error yang layak dicoba ulang (router reboot, jaringan putus, timeout, batas laju tulis). Error
 * lain (login ditolak, sertifikat tidak cocok, perintah ditolak, bukan milik ERP) tidak akan
 * sembuh sendiri.
 */
export function isTransientRouterError(code: PppActionErrorCode | undefined): boolean {
  return code === "connection_failed" || code === "timeout" || code === "disconnected" || code === "fatal" || code === "rate_limited";
}
