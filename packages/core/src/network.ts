/**
 * Integrasi MikroTik (aturan murni, tanpa I/O): antrean aksi jaringan, pemilihan router PPPoE,
 * profil/status secret yang diinginkan per status layanan, dan rekonsiliasi router vs ERP.
 *
 * Prinsip: status layanan di ERP adalah SUMBER KEBENARAN. Router mengikuti ERP lewat antrean
 * "network-actions" (apps/api enqueue, apps/worker eksekusi). Worker selalu membaca status terbaru
 * saat job dijalankan dan MELEWATI job yang sudah basi (mis. isolir yang keduluan pembayaran),
 * sehingga urutan job & percobaan ulang tidak pernah membuat router menyimpang dari ERP.
 */
import type { SubscriptionStatus } from "./subscription";

// ---------------------------------------------------------------------------
// Antrean
// ---------------------------------------------------------------------------

/** Nama antrean BullMQ (prefix kunci = WORKER_QUEUE_PREFIX). */
export const NETWORK_ACTIONS_QUEUE = "network-actions";

/**
 * Opsi job untuk produsen antrean (apps/api dan job harian apps/worker): percobaan ulang saat router tidak
 * terjangkau: 30 dtk, 1, 2, 4 menit (total 5 percobaan); riwayat job disimpan 7 hari (berhasil) / 30 hari (gagal).
 */
export const NETWORK_JOB_RETRY_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential" as const, delay: 30_000 },
  removeOnComplete: { age: 7 * 86_400, count: 2_000 },
  removeOnFail: { age: 30 * 86_400, count: 2_000 },
};

/** Aksi publik (kontrak apps/api/src/services/network-actions.ts). */
export const NETWORK_ACTION_KINDS = ["isolate", "restore", "sync_secret", "disable_secret"] as const;
export type NetworkActionKind = (typeof NETWORK_ACTION_KINDS)[number];

/**
 * Semua jenis job di antrean, termasuk aksi internal dari profil pelanggan / rekonsiliasi:
 * "putus sesi" dan "adopsi secret" (beri penanda omvi:<kode> pada secret lama; owner/super admin/NOC).
 */
export const NETWORK_JOB_ACTIONS = [...NETWORK_ACTION_KINDS, "kick_session", "adopt_secret"] as const;
export type NetworkJobAction = (typeof NETWORK_JOB_ACTIONS)[number];

export const NETWORK_ACTION_REASONS = ["overdue", "payment", "manual"] as const;
export type NetworkActionReason = (typeof NETWORK_ACTION_REASONS)[number];

/** Isi job di antrean (JSON). */
export interface NetworkJobData {
  action: NetworkJobAction;
  subscriptionId: string;
  reason: NetworkActionReason;
  actorUserId: string | null;
  /** ISO timestamp saat diminta. */
  requestedAt: string;
  /**
   * Hanya sync_secret: tulis password PPPoE ERP ke secret yang SUDAH ADA di router (ganti password
   * PPPoE). Default false supaya ganti paket tidak menimpa password lama yang masih dipakai modem.
   */
  syncPassword?: boolean;
  /**
   * Hanya sync_secret: langkah router pada rotasi password PPPoE (pppoe_rotations.id). Password diambil dari
   * baris rotasi (password baru, tersimpan terenkripsi) dan baru dijadikan password aktif setelah router
   * terverifikasi. Urutan wajib: ONU dulu, router kemudian.
   */
  rotationId?: string;
}

export const NETWORK_ACTION_LABELS: Record<NetworkJobAction, string> = {
  isolate: "Isolir",
  restore: "Buka isolir",
  sync_secret: "Sinkron secret",
  disable_secret: "Nonaktifkan secret",
  kick_session: "Putus sesi",
  adopt_secret: "Adopsi secret",
};

/** Hasil eksekusi yang dicatat (sama dengan kolom isolation_events.result). */
export type NetworkActionResult = "ok" | "failed" | "skipped" | "dry_run";

// ---------------------------------------------------------------------------
// Pengaturan "mikrotik"
// ---------------------------------------------------------------------------

export interface MikrotikSettings {
  /** true (bawaan) = perintah tulis hanya dicatat, router tidak diubah. */
  dryRun: boolean;
  /** Router PPPoE yang dipakai; null = satu-satunya router PPPoE aktif. */
  defaultRouterId: string | null;
  /** Batas perintah tulis per router per menit (keputusan owner #56). Voucher hotspot punya batas sendiri. */
  writeRateLimitPerMinute: number;
}

/** Rentang batas tulis router per menit yang boleh diatur di Pengaturan. */
export const MIKROTIK_WRITE_RATE_LIMIT = { min: 10, max: 600, default: 60 } as const;

export const DEFAULT_MIKROTIK_SETTINGS: Readonly<MikrotikSettings> = {
  dryRun: true,
  defaultRouterId: null,
  writeRateLimitPerMinute: MIKROTIK_WRITE_RATE_LIMIT.default,
};

export type NetworkMode = "dry_run" | "live";

/**
 * Mode eksekusi efektif: LIVE hanya bila pengaturan global mikrotik.dryRun dimatikan DAN router itu
 * sendiri diaktifkan mode live-nya (kolom network_devices.live_mode, bawaan mati). Dry-run selalu
 * menang: pengaturan global berfungsi sebagai kill switch.
 */
export function resolveNetworkMode(
  settings: Pick<MikrotikSettings, "dryRun">,
  router: { name: string; liveMode: boolean } | null,
): { mode: NetworkMode; reason: string | null } {
  if (settings.dryRun) return { mode: "dry_run", reason: "pengaturan MikroTik masih dry-run" };
  if (!router) return { mode: "dry_run", reason: "router belum dipilih" };
  if (!router.liveMode) return { mode: "dry_run", reason: `mode live belum diaktifkan untuk router '${router.name}'` };
  return { mode: "live", reason: null };
}

/** Bawaan pengaturan isolation.isolateProfile. */
export const DEFAULT_ISOLATE_PROFILE = "ISOLIR";

// ---------------------------------------------------------------------------
// Aturan aksi per status layanan
// ---------------------------------------------------------------------------

export type Applicability = { ok: true } | { ok: false; reason: string };

const STATUS_TEXT: Record<SubscriptionStatus, string> = {
  pending_install: "menunggu pasang",
  active: "aktif",
  isolated: "isolir",
  suspended: "ditangguhkan",
  terminated: "berhenti",
};

/**
 * Dipakai worker SAAT JOB DIJALANKAN: apakah aksi masih sesuai dengan status layanan terbaru?
 * - isolate hanya untuk layanan berstatus isolir, restore hanya untuk layanan aktif;
 * - sync_secret untuk layanan aktif / isolir / ditangguhkan (secret dibuat saat aktivasi);
 * - disable_secret untuk layanan ditangguhkan / berhenti;
 * - kick_session (putus sesi) selalu boleh.
 */
export function networkActionApplicability(action: NetworkJobAction, status: SubscriptionStatus): Applicability {
  const now = `status layanan saat ini ${STATUS_TEXT[status]}`;
  switch (action) {
    case "isolate":
      return status === "isolated" ? { ok: true } : { ok: false, reason: `Isolir dilewati: ${now} (bukan isolir)` };
    case "restore":
      return status === "active" ? { ok: true } : { ok: false, reason: `Buka isolir dilewati: ${now} (bukan aktif)` };
    case "sync_secret":
      return status === "active" || status === "isolated" || status === "suspended"
        ? { ok: true }
        : { ok: false, reason: `Sinkron secret dilewati: ${now}` };
    case "disable_secret":
      return status === "suspended" || status === "terminated"
        ? { ok: true }
        : { ok: false, reason: `Nonaktifkan secret dilewati: ${now} (hanya untuk layanan ditangguhkan/berhenti)` };
    case "kick_session":
    case "adopt_secret":
      return { ok: true };
  }
}

/**
 * Aksi router setelah status layanan diubah manual di ERP (PATCH /api/subscriptions/:id), dipanggil
 * SETELAH commit lewat enqueueNetworkAction (keputusan owner 14 Des 2026: isolir/buka isolir manual
 * ikut menjalankan aksi di router; dry-run sampai mode live diaktifkan):
 * - menjadi isolir                       -> isolate
 * - isolir -> aktif                      -> restore
 * - ditangguhkan / menunggu pasang -> aktif -> sync_secret (secret dibuat/diaktifkan lagi)
 * - menjadi ditangguhkan / berhenti      -> disable_secret
 * Selain itu (status tidak berubah, dsb.) null.
 */
export function networkActionForStatusChange(from: SubscriptionStatus, to: SubscriptionStatus): NetworkActionKind | null {
  if (from === to) return null;
  if (to === "isolated") return "isolate";
  if (to === "active") return from === "isolated" ? "restore" : "sync_secret";
  if (to === "suspended" || to === "terminated") return from === "pending_install" ? null : "disable_secret";
  return null;
}

export interface ManualActionPlan {
  /** Status ERP yang ikut diubah sebelum aksi diantrekan (isolir sekarang / buka isolir). */
  statusChangeTo: "isolated" | "active" | null;
}

/**
 * Aksi manual dari profil pelanggan / halaman rekonsiliasi (admin/NOC): apakah boleh diminta?
 * Isolir sekarang pada layanan aktif sekaligus mengubah status ERP menjadi isolir; buka isolir pada
 * layanan isolir mengubahnya menjadi aktif. Pada status yang sudah sesuai, aksi hanya diterapkan
 * ulang ke router. Melempar Error berbahasa Indonesia bila tidak boleh.
 */
export function planManualNetworkAction(action: NetworkJobAction, status: SubscriptionStatus): ManualActionPlan {
  switch (action) {
    case "isolate":
      if (status === "active") return { statusChangeTo: "isolated" };
      if (status === "isolated") return { statusChangeTo: null };
      throw new Error(`Isolir hanya untuk layanan aktif atau isolir (status sekarang ${STATUS_TEXT[status]})`);
    case "restore":
      if (status === "isolated") return { statusChangeTo: "active" };
      if (status === "active") return { statusChangeTo: null };
      throw new Error(`Buka isolir hanya untuk layanan isolir atau aktif (status sekarang ${STATUS_TEXT[status]})`);
    default: {
      const check = networkActionApplicability(action, status);
      if (!check.ok) throw new Error(check.reason);
      return { statusChangeTo: null };
    }
  }
}

/** Profil & status nonaktif secret yang diinginkan untuk layanan; null = tidak perlu secret. */
export function desiredSecretState(
  status: SubscriptionStatus,
  packageProfile: string,
  isolateProfile: string,
): { profile: string; disabled: boolean } | null {
  switch (status) {
    case "active":
      return { profile: packageProfile, disabled: false };
    case "isolated":
      return { profile: isolateProfile, disabled: false };
    case "suspended":
      return { profile: packageProfile, disabled: true };
    default:
      return null;
  }
}

/** Profil target per aksi (isolate -> profil isolir; restore/sync -> sesuai status); null untuk aksi tanpa profil. */
export function targetProfileFor(
  action: NetworkJobAction,
  status: SubscriptionStatus,
  packageProfile: string,
  isolateProfile: string,
): string | null {
  if (action === "isolate") return isolateProfile;
  if (action === "restore") return packageProfile;
  if (action === "sync_secret") return desiredSecretState(status, packageProfile, isolateProfile)?.profile ?? packageProfile;
  return null;
}

// ---------------------------------------------------------------------------
// Pemilihan router
// ---------------------------------------------------------------------------

export interface RouterCandidate {
  id: string;
  name: string;
  role: string;
  active: boolean;
}

export type RouterPick<T extends RouterCandidate> =
  | { ok: true; router: T }
  | { ok: false; reason: "none" | "ambiguous" | "default_missing" | "default_inactive"; message: string };

/** Router untuk aksi PPPoE: router bawaan di pengaturan, atau satu-satunya router PPPoE aktif. */
export function pickPppoeRouter<T extends RouterCandidate>(routers: readonly T[], defaultRouterId: string | null): RouterPick<T> {
  if (defaultRouterId) {
    const chosen = routers.find((r) => r.id === defaultRouterId);
    if (!chosen) return { ok: false, reason: "default_missing", message: "Router bawaan di Pengaturan MikroTik sudah tidak ada" };
    if (!chosen.active) return { ok: false, reason: "default_inactive", message: `Router bawaan '${chosen.name}' sedang nonaktif` };
    return { ok: true, router: chosen };
  }
  const candidates = routers.filter((r) => r.active && r.role === "pppoe_server");
  if (candidates.length === 1) return { ok: true, router: candidates[0]! };
  if (candidates.length === 0) return { ok: false, reason: "none", message: "Belum ada router PPPoE aktif (menu Router MikroTik)" };
  return {
    ok: false,
    reason: "ambiguous",
    message: `Ada ${candidates.length} router PPPoE aktif; pilih router bawaan di Pengaturan MikroTik`,
  };
}

// ---------------------------------------------------------------------------
// Rekonsiliasi router vs ERP
// ---------------------------------------------------------------------------

export interface ReconcileSecret {
  name: string;
  profile: string;
  disabled: boolean;
  service: string;
  comment: string | null;
  /** Kode pelanggan pada penanda komentar "omvi:<kode>"; null = secret tidak dikelola ERP. */
  managedCode: string | null;
}

export interface ReconcileSession {
  name: string;
  address: string | null;
  uptime: string | null;
}

export interface ReconcileSubscription {
  id: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  status: SubscriptionStatus;
  pppoeUsername: string;
  /** Profil PPP paket (packages.mikrotik_profile). */
  packageProfile: string | null;
}

export const RECONCILE_ISSUE_KINDS = [
  "secret_without_customer",
  "customer_without_secret",
  "profile_mismatch",
  "disabled_secret",
  "terminated_online",
  "unmanaged_secret",
  "duplicate_secret",
  "tag_mismatch",
] as const;
export type ReconcileIssueKind = (typeof RECONCILE_ISSUE_KINDS)[number];

export const RECONCILE_ISSUE_LABELS: Record<ReconcileIssueKind, string> = {
  secret_without_customer: "Secret tanpa pelanggan",
  customer_without_secret: "Pelanggan tanpa secret",
  profile_mismatch: "Profil tidak sesuai",
  disabled_secret: "Status secret tidak sesuai",
  terminated_online: "Pelanggan berhenti masih online",
  unmanaged_secret: "Secret belum dikelola ERP",
  duplicate_secret: "Nama secret ganda di router",
  tag_mismatch: "Penanda secret milik pelanggan lain",
};

export interface ReconcileIssue {
  kind: ReconcileIssueKind;
  username: string;
  /** Layanan ERP terkait (layanan hidup, atau layanan berhenti untuk secret sisa). */
  subscription: ReconcileSubscription | null;
  secret: { profile: string; disabled: boolean; comment: string | null } | null;
  session: ReconcileSession | null;
  /** Profil yang seharusnya menurut ERP (bila ada). */
  expectedProfile: string | null;
  detail: string;
  /** Aksi perbaikan lewat antrean jaringan; null = perbaiki manual di router. */
  fix: NetworkActionKind | "adopt_secret" | null;
}

export interface ReconcileInput {
  secrets: readonly ReconcileSecret[];
  sessions: readonly ReconcileSession[];
  subscriptions: readonly ReconcileSubscription[];
  isolateProfile: string;
}

export interface ReconcileResult {
  issues: ReconcileIssue[];
  summary: {
    /** Secret PPPoE di router (service pppoe/any). */
    routerSecrets: number;
    /** Secret layanan lain (L2TP, OVPN, ...) yang tidak dibandingkan. */
    ignoredSecrets: number;
    onlineSessions: number;
    /** Layanan ERP yang belum berhenti. */
    liveSubscriptions: number;
    /** Secret yang cocok dengan layanan hidup. */
    matched: number;
    byKind: Record<ReconcileIssueKind, number>;
  };
}

const KIND_ORDER = new Map<ReconcileIssueKind, number>(RECONCILE_ISSUE_KINDS.map((k, i) => [k, i]));

/** Bandingkan /ppp/secret & /ppp/active dengan layanan ERP. Murni: tidak menyentuh router. */
export function reconcilePppoe(input: ReconcileInput): ReconcileResult {
  const { isolateProfile } = input;
  const pppoeSecrets = input.secrets.filter((s) => s.service === "pppoe" || s.service === "any" || s.service === "");
  const secretNames = new Set(pppoeSecrets.map((s) => s.name));

  const live = new Map<string, ReconcileSubscription>();
  const terminated = new Map<string, ReconcileSubscription>();
  for (const sub of input.subscriptions) {
    if (sub.status === "terminated") {
      if (!terminated.has(sub.pppoeUsername)) terminated.set(sub.pppoeUsername, sub);
    } else if (!live.has(sub.pppoeUsername)) {
      live.set(sub.pppoeUsername, sub);
    }
  }
  const sessions = new Map<string, ReconcileSession>();
  for (const s of input.sessions) if (!sessions.has(s.name)) sessions.set(s.name, s);

  const issues: ReconcileIssue[] = [];
  const reported = new Set<string>();
  let matched = 0;
  const push = (issue: ReconcileIssue) => {
    issues.push(issue);
    reported.add(issue.username);
  };

  const nameCount = new Map<string, number>();
  for (const s of pppoeSecrets) nameCount.set(s.name, (nameCount.get(s.name) ?? 0) + 1);
  const seenDuplicate = new Set<string>();

  for (const secret of pppoeSecrets) {
    const session = sessions.get(secret.name) ?? null;
    const secretInfo = { profile: secret.profile, disabled: secret.disabled, comment: secret.comment, managedCode: secret.managedCode };
    const sub = live.get(secret.name);

    // Nama ganda di router: ERP tidak mengubah apa pun sampai dirapikan manual di router
    const copies = nameCount.get(secret.name) ?? 1;
    if (copies > 1) {
      if (seenDuplicate.has(secret.name)) continue;
      seenDuplicate.add(secret.name);
      push({
        kind: "duplicate_secret",
        username: secret.name,
        subscription: sub ?? terminated.get(secret.name) ?? null,
        secret: secretInfo,
        session,
        expectedProfile: null,
        detail: `Ada ${copies} secret bernama '${secret.name}' di router; ERP tidak mengubah satu pun sampai duplikatnya dirapikan manual`,
        fix: null,
      });
      if (sub) matched++;
      continue;
    }

    if (!sub) {
      const old = terminated.get(secret.name) ?? null;
      if (old && session) {
        push({
          kind: "terminated_online",
          username: secret.name,
          subscription: old,
          secret: secretInfo,
          session,
          expectedProfile: null,
          detail: `Layanan ${old.customerCode} sudah berhenti tetapi masih online${secret.disabled ? " (secret nonaktif, sesi lama belum diputus)" : ""}${secret.managedCode ? "" : "; secret belum dikelola ERP (adopsi dulu)"}`,
          fix: secret.managedCode ? "disable_secret" : "adopt_secret",
        });
      } else if (old && secret.disabled) {
        // Secret sisa pelanggan berhenti yang sudah nonaktif & offline: keadaan bersih.
      } else {
        push({
          kind: "secret_without_customer",
          username: secret.name,
          subscription: old,
          secret: secretInfo,
          session,
          expectedProfile: null,
          detail: old
            ? `Secret masih aktif milik layanan yang sudah berhenti (${old.customerCode})`
            : `Tidak ada layanan ERP dengan username ini${secret.disabled ? " (secret nonaktif)" : ""}`,
          fix: old ? (secret.managedCode ? "disable_secret" : "adopt_secret") : null,
        });
      }
      continue;
    }

    matched++;
    // Menunggu pasang: secret boleh sudah disiapkan teknisi, belum dibandingkan.
    if (sub.status === "pending_install") continue;
    const packageProfile = sub.packageProfile ?? "";
    const desired = desiredSecretState(sub.status, packageProfile, isolateProfile);
    if (!desired) continue;

    // ERP hanya mengubah secret bertanda omvi:<kode pelanggan ini>
    if (secret.managedCode === null) {
      const drift = secret.disabled !== desired.disabled || (desired.profile !== "" && secret.profile !== desired.profile);
      push({
        kind: "unmanaged_secret",
        username: secret.name,
        subscription: sub,
        secret: secretInfo,
        session,
        expectedProfile: desired.profile || null,
        detail:
          "Secret di router belum bertanda ERP (komentar 'omvi:<ID pelanggan>'); ERP tidak mengubahnya sebelum diadopsi" +
          (drift
            ? `. Selain itu keadaannya belum sesuai ERP (router: profil '${secret.profile}'${secret.disabled ? ", nonaktif" : ""}; seharusnya profil '${desired.profile}'${desired.disabled ? ", nonaktif" : ""})`
            : ""),
        fix: "adopt_secret",
      });
      continue;
    }
    if (secret.managedCode !== sub.customerCode) {
      push({
        kind: "tag_mismatch",
        username: secret.name,
        subscription: sub,
        secret: secretInfo,
        session,
        expectedProfile: desired.profile || null,
        detail: `Secret bertanda milik pelanggan '${secret.managedCode}', padahal username ini dipakai layanan ${sub.customerCode}; ERP tidak mengubahnya, periksa manual`,
        fix: null,
      });
      continue;
    }

    if (desired.disabled !== secret.disabled) {
      push({
        kind: "disabled_secret",
        username: secret.name,
        subscription: sub,
        secret: secretInfo,
        session,
        expectedProfile: desired.profile,
        detail: secret.disabled
          ? `Secret nonaktif di router padahal layanan ${STATUS_TEXT[sub.status]} di ERP`
          : "Layanan ditangguhkan di ERP tetapi secret masih aktif di router",
        fix: "sync_secret",
      });
      continue;
    }
    if (sub.status === "isolated" && secret.profile !== isolateProfile) {
      push({
        kind: "profile_mismatch",
        username: secret.name,
        subscription: sub,
        secret: secretInfo,
        session,
        expectedProfile: isolateProfile,
        detail: `Isolir di ERP tetapi profil router '${secret.profile}' (seharusnya '${isolateProfile}')`,
        fix: "isolate",
      });
    } else if (sub.status === "active" && secret.profile === isolateProfile) {
      push({
        kind: "profile_mismatch",
        username: secret.name,
        subscription: sub,
        secret: secretInfo,
        session,
        expectedProfile: packageProfile || null,
        detail: `Aktif di ERP tetapi masih memakai profil isolir '${isolateProfile}' di router`,
        fix: "restore",
      });
    } else if (sub.status === "active" && packageProfile && secret.profile !== packageProfile) {
      push({
        kind: "profile_mismatch",
        username: secret.name,
        subscription: sub,
        secret: secretInfo,
        session,
        expectedProfile: packageProfile,
        detail: `Profil router '${secret.profile}' berbeda dengan profil paket '${packageProfile}'`,
        fix: "sync_secret",
      });
    }
  }

  for (const sub of live.values()) {
    if (secretNames.has(sub.pppoeUsername)) continue;
    if (sub.status !== "active" && sub.status !== "isolated") continue;
    const desired = desiredSecretState(sub.status, sub.packageProfile ?? "", isolateProfile);
    push({
      kind: "customer_without_secret",
      username: sub.pppoeUsername,
      subscription: sub,
      secret: null,
      session: sessions.get(sub.pppoeUsername) ?? null,
      expectedProfile: desired?.profile ?? null,
      detail: `Layanan ${STATUS_TEXT[sub.status]} di ERP tetapi secret PPPoE tidak ada di router`,
      fix: "sync_secret",
    });
  }

  // Sesi online tanpa secret (mis. lewat RADIUS) milik layanan yang sudah berhenti.
  for (const session of sessions.values()) {
    if (reported.has(session.name) || secretNames.has(session.name) || live.has(session.name)) continue;
    const old = terminated.get(session.name);
    if (!old) continue;
    push({
      kind: "terminated_online",
      username: session.name,
      subscription: old,
      secret: null,
      session,
      expectedProfile: null,
      detail: `Layanan ${old.customerCode} sudah berhenti tetapi masih online (tanpa secret di router)`,
      fix: null,
    });
  }

  issues.sort((a, b) => KIND_ORDER.get(a.kind)! - KIND_ORDER.get(b.kind)! || a.username.localeCompare(b.username));
  const byKind = Object.fromEntries(RECONCILE_ISSUE_KINDS.map((k) => [k, 0])) as Record<ReconcileIssueKind, number>;
  for (const issue of issues) byKind[issue.kind]++;

  return {
    issues,
    summary: {
      routerSecrets: pppoeSecrets.length,
      ignoredSecrets: input.secrets.length - pppoeSecrets.length,
      onlineSessions: input.sessions.length,
      liveSubscriptions: live.size,
      matched,
      byKind,
    },
  };
}
