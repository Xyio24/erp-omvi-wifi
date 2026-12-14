/**
 * Siklus hidup work order (WO), pengganti sheet "Shet Wo RK/ODP", "WO.Pasng Baru" & "Jadwal New".
 *
 *   draft ──assign──> assigned ──start──> in_progress ──submit──> submitted ──validate──> validated ──close──> closed
 *     │                  │                   ▲    │                  │
 *     │                  │                   └────┼──── return ──────┘  (dikembalikan untuk revisi, catatan wajib)
 *     └──────────────────┴───────────────────────┴──────────────────┴──> cancelled (alasan wajib)
 *
 * - assign butuh minimal satu teknisi.
 * - validated, closed & cancelled final; satu-satunya jalan keluar dari validated adalah close.
 * - validate (validasi super admin + efek samping) dibangun di gelombang 3.
 */

export const WO_TYPES = ["open_area", "build_rk", "build_odp", "psb", "gangguan", "dismantle", "relocate", "device_swap"] as const;
export type WoType = (typeof WO_TYPES)[number];

export const WO_TYPE_LABELS: Record<WoType, string> = {
  open_area: "Buka area",
  build_rk: "Bangun RK",
  build_odp: "Bangun ODP",
  psb: "Pasang baru (PSB)",
  gangguan: "Gangguan",
  dismantle: "Cabut layanan",
  relocate: "Pindah alamat",
  device_swap: "Ganti perangkat",
};

export const WO_STATUSES = ["draft", "assigned", "in_progress", "submitted", "validated", "closed", "cancelled"] as const;
export type WoStatus = (typeof WO_STATUSES)[number];

export const WO_STATUS_LABELS: Record<WoStatus, string> = {
  draft: "Draf",
  assigned: "Ditugaskan",
  in_progress: "Dikerjakan",
  submitted: "Menunggu validasi",
  validated: "Tervalidasi",
  closed: "Selesai",
  cancelled: "Dibatalkan",
};

export const WO_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type WoPriority = (typeof WO_PRIORITIES)[number];

export const WO_PRIORITY_LABELS: Record<WoPriority, string> = {
  low: "Rendah",
  normal: "Normal",
  high: "Tinggi",
  urgent: "Mendesak",
};

/** WO yang masih berjalan (belum validasi/selesai/batal). */
export const WO_OPEN_STATUSES: readonly WoStatus[] = ["draft", "assigned", "in_progress", "submitted"];
/** Status final: tidak ada transisi lagi kecuali validated -> closed. */
export const WO_FINAL_STATUSES: readonly WoStatus[] = ["validated", "closed", "cancelled"];

export type WoAction = "assign" | "start" | "submit" | "return" | "cancel" | "validate" | "close";

export const WO_ACTIONS: Record<WoAction, { from: readonly WoStatus[]; to: WoStatus; label: string }> = {
  assign: { from: ["draft"], to: "assigned", label: "Tugaskan" },
  start: { from: ["assigned"], to: "in_progress", label: "Mulai kerjakan" },
  submit: { from: ["in_progress"], to: "submitted", label: "Kirim hasil" },
  return: { from: ["submitted"], to: "in_progress", label: "Kembalikan untuk revisi" },
  cancel: { from: ["draft", "assigned", "in_progress", "submitted"], to: "cancelled", label: "Batalkan" },
  validate: { from: ["submitted"], to: "validated", label: "Validasi" },
  close: { from: ["validated"], to: "closed", label: "Tutup" },
};

const ACTION_ORDER: readonly WoAction[] = ["assign", "start", "submit", "return", "validate", "close", "cancel"];

export function isWoType(v: unknown): v is WoType {
  return typeof v === "string" && (WO_TYPES as readonly string[]).includes(v);
}

export function isWoStatus(v: unknown): v is WoStatus {
  return typeof v === "string" && (WO_STATUSES as readonly string[]).includes(v);
}

export function isOpenWoStatus(s: WoStatus): boolean {
  return WO_OPEN_STATUSES.includes(s);
}

export function isFinalWoStatus(s: WoStatus): boolean {
  return WO_FINAL_STATUSES.includes(s);
}

/** Data WO (judul, jadwal, payload) hanya boleh diubah selama draft/assigned. */
export function isWoEditable(s: WoStatus): boolean {
  return s === "draft" || s === "assigned";
}

/** Aksi yang memindahkan WO dari `from` ke `to`, atau null bila tidak ada. */
export function woActionFor(from: WoStatus, to: WoStatus): WoAction | null {
  return ACTION_ORDER.find((a) => WO_ACTIONS[a].to === to && WO_ACTIONS[a].from.includes(from)) ?? null;
}

/** Status tujuan yang sah dari `from` (urutan: alur normal dulu, batal terakhir). */
export function woTransitions(from: WoStatus): WoStatus[] {
  return ACTION_ORDER.filter((a) => WO_ACTIONS[a].from.includes(from)).map((a) => WO_ACTIONS[a].to);
}

export function canTransitionWo(from: WoStatus, to: WoStatus): boolean {
  return woActionFor(from, to) !== null;
}

export interface WoTransitionContext {
  /** Jumlah teknisi yang ditugaskan (setelah perubahan). */
  assigneeCount?: number;
  /** Catatan pengembalian / alasan pembatalan. */
  note?: string | null;
}

export class WoTransitionError extends Error {
  constructor(
    message: string,
    readonly from: WoStatus,
    readonly to: WoStatus,
  ) {
    super(message);
    this.name = "WoTransitionError";
  }
}

/** Lempar WoTransitionError (pesan bahasa Indonesia) bila transisi tidak sah. Mengembalikan aksinya. */
export function assertWoTransition(from: WoStatus, to: WoStatus, ctx: WoTransitionContext = {}): WoAction {
  const label = (s: WoStatus) => `"${WO_STATUS_LABELS[s]}"`;
  const fail = (message: string): never => {
    throw new WoTransitionError(message, from, to);
  };
  if (from === to) fail(`Work order sudah berstatus ${label(from)}`);
  const action = woActionFor(from, to);
  if (!action) {
    if (from === "closed" || from === "cancelled") fail(`Work order berstatus ${label(from)} sudah final dan tidak bisa diubah lagi`);
    if (from === "validated") fail(`Work order yang sudah tervalidasi hanya bisa ditutup`);
    fail(`Status work order tidak bisa diubah dari ${label(from)} ke ${label(to)}`);
  }
  const note = ctx.note?.trim() ?? "";
  if (action === "assign" && (ctx.assigneeCount ?? 0) < 1) fail("Pilih minimal satu teknisi sebelum menugaskan work order");
  if (action === "return" && !note) fail("Catatan revisi wajib diisi saat mengembalikan work order");
  if (action === "cancel" && !note) fail("Alasan pembatalan wajib diisi");
  return action!;
}
