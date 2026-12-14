/**
 * Aksi OLT (provisioning ONU, aksi jarak jauh ONU, rotasi password PPPoE): aturan murni tanpa I/O.
 *
 * Prinsip sama dengan antrean aksi jaringan MikroTik (network.ts): API hanya mencatat satu baris
 * `olt_action_runs` lalu memasukkan job {runId} ke antrean "olt-actions"; apps/worker yang menjalankannya
 * ke OLT. Mode LIVE hanya bila pengaturan global `zte`.dryRun dimatikan DAN OLT itu sendiri diaktifkan
 * live (olts.live_mode). Dry-run selalu menang.
 */

/** Nama antrean BullMQ (prefix kunci = WORKER_QUEUE_PREFIX). */
export const OLT_ACTIONS_QUEUE = "olt-actions";

export const OLT_ACTIONS = [
  "test_connection",
  "scan_uncfg",
  "provision",
  "onu_detail",
  "onu_reboot",
  "onu_wifi",
  "onu_remove",
  "rotate_pppoe",
] as const;
export type OltAction = (typeof OLT_ACTIONS)[number];

export const OLT_ACTION_LABELS: Record<OltAction, string> = {
  test_connection: "Tes koneksi OLT",
  scan_uncfg: "Scan ONU baru",
  provision: "Provisioning ONU",
  onu_detail: "Detail & redaman ONU",
  onu_reboot: "Reboot ONU",
  onu_wifi: "Ganti WiFi ONU",
  onu_remove: "Hapus ONU dari OLT",
  rotate_pppoe: "Rotasi password PPPoE (sisi ONU)",
};

/** Aksi baca saja: boleh dijalankan ke OLT terdaftar walau dry-run, dan boleh dicoba ulang. */
export const OLT_READ_ACTIONS: readonly OltAction[] = ["test_connection", "scan_uncfg", "onu_detail"];

export function isOltReadAction(action: OltAction): boolean {
  return OLT_READ_ACTIONS.includes(action);
}

/** Status baris olt_action_runs. */
export const OLT_RUN_STATUSES = ["queued", "running", "ok", "failed", "dry_run"] as const;
export type OltRunStatus = (typeof OLT_RUN_STATUSES)[number];

export const OLT_RUN_STATUS_LABELS: Record<OltRunStatus, string> = {
  queued: "Menunggu",
  running: "Berjalan",
  ok: "Berhasil",
  failed: "Gagal",
  dry_run: "Dry-run (tidak dikirim)",
};

export function isFinalOltRunStatus(status: OltRunStatus): boolean {
  return status === "ok" || status === "failed" || status === "dry_run";
}

export type OltMode = "dry_run" | "live";

export interface OltModeInput {
  /** Pengaturan global "zte".dryRun (kill switch). Tidak terbaca = true. */
  zteDryRun: boolean;
  /** Pengaturan lama "provisioning".dryRun; dry-run bila salah satunya dry-run. */
  provisioningDryRun?: boolean;
  /** olts.live_mode */
  oltLive: boolean;
}

/**
 * Mode efektif aksi TULIS ke OLT. Live hanya bila kedua pengaturan global dimatikan dry-run-nya
 * DAN OLT diaktifkan live. Dry-run selalu menang (kill switch global mengalahkan flag per OLT).
 */
export function resolveOltMode(input: OltModeInput, oltName = "OLT"): { mode: OltMode; reason: string | null } {
  if (input.zteDryRun) return { mode: "dry_run", reason: "pengaturan OLT ZTE masih dry-run" };
  if (input.provisioningDryRun) return { mode: "dry_run", reason: "pengaturan provisioning masih dry-run" };
  if (!input.oltLive) return { mode: "dry_run", reason: `mode live belum diaktifkan untuk ${oltName}` };
  return { mode: "live", reason: null };
}

/** Isi job di antrean (JSON): data lengkap ada di baris olt_action_runs. */
export interface OltJobData {
  runId: string;
}

/** Percobaan ulang hanya untuk aksi baca (aksi tulis TIDAK pernah diulang otomatis). */
export const OLT_READ_JOB_ATTEMPTS = 3;

/** Kredensial CLI OLT lengkap (host, username, password) untuk dipakai worker. */
export function oltCliProblem(olt: { mgmtHost: string | null; cliUsername: string | null; hasCliPassword: boolean }): string | null {
  if (!olt.mgmtHost) return "alamat IP manajemen OLT belum diisi";
  if (!olt.cliUsername) return "username CLI OLT belum diisi";
  if (!olt.hasCliPassword) return "password CLI OLT belum diisi";
  return null;
}

// ---------------------------------------------------------------------------
// Rotasi password PPPoE (urutan: ONU dulu, baru router)
// ---------------------------------------------------------------------------

export const PPPOE_ROTATION_STATUSES = [
  /** Password baru dibuat & disimpan (terenkripsi); ONU belum diperbarui. */
  "pending",
  /** ONU sudah memakai password baru dan terverifikasi; router belum ("ONU sudah, router belum"). */
  "onu_done",
  /** ONU dan router sudah; password baru menjadi password aktif. */
  "completed",
  /** Gagal di langkah ONU SEBELUM ada perintah terkirim: ONU dan router masih memakai password lama. Bisa diulang atau dibatalkan. */
  "failed",
  /**
   * Perintah ke ONU sudah (sebagian) terkirim tetapi hasilnya tidak terverifikasi (verifikasi gagal, koneksi putus,
   * atau proses terhenti): ONU MUNGKIN sudah memakai password baru. Password baru harus tetap tersimpan; hanya bisa
   * diulang dengan password yang sama, tidak boleh dibatalkan.
   */
  "onu_unsure",
  /** Dry-run: rantai hanya disimulasikan dan dicatat, tidak ada perangkat yang diubah. */
  "simulated",
  /** Dibatalkan sebelum ONU diubah. */
  "cancelled",
] as const;
export type PppoeRotationStatus = (typeof PPPOE_ROTATION_STATUSES)[number];

export const PPPOE_ROTATION_STATUS_LABELS: Record<PppoeRotationStatus, string> = {
  pending: "Menunggu ONU",
  onu_done: "ONU sudah, router belum",
  completed: "Selesai",
  failed: "Gagal di ONU (router belum diubah, bisa diulang)",
  onu_unsure: "Hasil di ONU tidak pasti (router belum diubah; periksa lalu ulangi)",
  simulated: "Simulasi (dry-run)",
  cancelled: "Dibatalkan",
};

/** Rotasi yang masih terbuka: hanya satu per layanan. */
export const OPEN_ROTATION_STATUSES: readonly PppoeRotationStatus[] = ["pending", "onu_done", "failed", "onu_unsure"];

export type RotationRetryStep = "onu" | "router" | null;

/** Langkah yang diulang saat tombol "Ulangi": ONU (pending/failed/onu_unsure) atau router (onu_done). */
export function rotationRetryStep(status: PppoeRotationStatus): RotationRetryStep {
  if (status === "pending" || status === "failed" || status === "onu_unsure") return "onu";
  if (status === "onu_done") return "router";
  return null;
}

/**
 * Rotasi nyata hanya bila OLT DAN router sama-sama live. Bila salah satunya dry-run, seluruh rantai
 * disimulasikan: mengubah ONU saja (router dry-run) atau router saja (OLT dry-run) akan memutus pelanggan.
 */
export function resolveRotationMode(olt: OltMode, router: OltMode): { mode: OltMode; reason: string | null } {
  if (olt === "dry_run") return { mode: "dry_run", reason: "OLT masih dry-run" };
  if (router === "dry_run") return { mode: "dry_run", reason: "router MikroTik masih dry-run (rotasi nyata butuh OLT dan router sama-sama live)" };
  return { mode: "live", reason: null };
}

/** Layanan yang boleh dirotasi: sudah punya ONU di OLT, bukan menunggu pasang / berhenti. */
export function rotationEligibility(sub: {
  status: string;
  ponPortId: string | null;
  onuIndex: number | null;
}): { ok: true } | { ok: false; reason: string } {
  if (sub.status === "terminated") return { ok: false, reason: "Layanan sudah berhenti" };
  if (sub.status === "pending_install") return { ok: false, reason: "Layanan belum dipasang; password dibuat saat provisioning pertama" };
  if (!sub.ponPortId || !sub.onuIndex) return { ok: false, reason: "ONU layanan ini belum tercatat di OLT (port PON / nomor ONU kosong)" };
  return { ok: true };
}

/** Teks konfirmasi yang harus diketik untuk menghapus ONU dari OLT (kode pelanggan, tanpa beda huruf besar/kecil). */
export function removalConfirmationMatches(typed: string, customerCode: string): boolean {
  return typed.trim().toUpperCase() === customerCode.trim().toUpperCase() && customerCode.trim() !== "";
}

/**
 * Rotasi boleh dibatalkan hanya bila JELAS belum ada perintah yang sampai ke ONU. "onu_unsure" dan "onu_done"
 * tidak boleh: ONU mungkin/sudah memakai password baru, jadi password baru harus tetap tersimpan.
 */
export function canCancelRotation(status: PppoeRotationStatus): boolean {
  return status === "pending" || status === "failed";
}

/** Bandingkan SN ONU (tanpa beda huruf besar/kecil dan spasi). */
export function sameOnuSn(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}
