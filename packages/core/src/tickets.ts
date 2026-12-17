/**
 * Helpdesk / tiket gangguan (aturan murni, dipakai API & web).
 *
 * - Nomor tiket "TKT-<YYMM>-<NNNN>" (YYMM zona Asia/Jakarta, urutan per bulan dari tabel counters).
 * - Status: open -> in_progress / waiting_customer -> resolved -> closed; cancelled untuk tiket salah/duplikat.
 *   Tiket yang sudah selesai (resolved/closed) boleh dibuka lagi dalam 7 hari sejak diselesaikan.
 * - SLA: batas waktu selesai = waktu dibuat + jam SLA per prioritas (24/7, tidak ada jam kerja),
 *   jam SLA diatur di Pengaturan › Helpdesk. Tiket yang masih berjalan dan sudah lewat batas = "terlambat".
 * - Hak akses: owner, super_admin, admin, noc, kasir membuat & menangani; teknisi hanya membaca tiket
 *   yang terhubung ke work order miliknya; sales tidak punya akses.
 */
import { BUSINESS_TIMEZONE, todayLocal } from "./dates";

// ---------------------------------------------------------------------------
// Master data
// ---------------------------------------------------------------------------

export const TICKET_CHANNELS = ["whatsapp", "telepon", "datang", "sistem", "alarm", "portal"] as const;
export type TicketChannel = (typeof TICKET_CHANNELS)[number];
export const TICKET_CHANNEL_LABELS: Record<TicketChannel, string> = {
  whatsapp: "WhatsApp",
  telepon: "Telepon",
  datang: "Datang langsung",
  sistem: "Sistem",
  alarm: "Alarm",
  portal: "Portal pelanggan",
};
/** Saluran yang boleh dipilih staf (sistem, alarm & portal hanya dibuat otomatis). */
export const TICKET_MANUAL_CHANNELS: readonly TicketChannel[] = ["whatsapp", "telepon", "datang"];

export const TICKET_CATEGORIES = ["internet_mati", "lambat", "putus_putus", "ganti_password_wifi", "pindah_lokasi", "tagihan", "lainnya"] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export const TICKET_CATEGORY_LABELS: Record<TicketCategory, string> = {
  internet_mati: "Internet mati",
  lambat: "Internet lambat",
  putus_putus: "Putus-putus",
  ganti_password_wifi: "Ganti password WiFi",
  pindah_lokasi: "Pindah lokasi",
  tagihan: "Tagihan",
  lainnya: "Lainnya",
};
/** Kategori yang biasanya perlu teknisi ke lokasi (tombol "Buat WO gangguan" ditonjolkan). */
export const TICKET_FIELD_CATEGORIES: readonly TicketCategory[] = ["internet_mati", "lambat", "putus_putus"];

export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = { low: "Rendah", normal: "Normal", high: "Tinggi", urgent: "Mendesak" };

export const TICKET_STATUSES = ["open", "in_progress", "waiting_customer", "resolved", "closed", "cancelled"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: "Baru",
  in_progress: "Diproses",
  waiting_customer: "Menunggu pelanggan",
  resolved: "Selesai",
  closed: "Ditutup",
  cancelled: "Dibatalkan",
};

/** Status yang masih berjalan (dihitung SLA, tampil sebagai "tiket terbuka"). */
export const TICKET_ACTIVE_STATUSES: readonly TicketStatus[] = ["open", "in_progress", "waiting_customer"];

export function isTicketActive(s: TicketStatus): boolean {
  return TICKET_ACTIVE_STATUSES.includes(s);
}

/** Jenis event di timeline tiket. */
export const TICKET_EVENT_KINDS = ["created", "comment", "status", "assignment", "work_order", "update"] as const;
export type TicketEventKind = (typeof TICKET_EVENT_KINDS)[number];

/** Komentar: internal = hanya staf; customer = catatan yang boleh disampaikan ke pelanggan. */
export const TICKET_VISIBILITIES = ["internal", "customer"] as const;
export type TicketVisibility = (typeof TICKET_VISIBILITIES)[number];

// ---------------------------------------------------------------------------
// Nomor tiket
// ---------------------------------------------------------------------------

/** "2612" untuk Desember 2026 (zona Asia/Jakarta). */
export function ticketYymm(now: Date = new Date(), timeZone = BUSINESS_TIMEZONE): string {
  const d = todayLocal(now, timeZone);
  return `${d.slice(2, 4)}${d.slice(5, 7)}`;
}

/** Kunci baris di tabel counters, mis. "ticket:2612". */
export function ticketCounterKey(yymm: string): string {
  return `ticket:${yymm}`;
}

export function formatTicketCode(yymm: string, seq: number): string {
  if (!/^\d{4}$/.test(yymm)) throw new Error(`YYMM tidak valid: ${yymm}`);
  if (!Number.isInteger(seq) || seq < 1) throw new Error(`Nomor urut tiket harus bilangan bulat >= 1, didapat: ${seq}`);
  return `TKT-${yymm}-${String(seq).padStart(4, "0")}`;
}

const TICKET_CODE = /^TKT-(\d{4})-(\d{4,})$/;

export function parseTicketCode(code: string): { yymm: string; seq: number } | null {
  const m = TICKET_CODE.exec(code.trim());
  return m ? { yymm: m[1]!, seq: Number(m[2]) } : null;
}

// ---------------------------------------------------------------------------
// Transisi status
// ---------------------------------------------------------------------------

/** Berapa hari tiket yang sudah selesai boleh dibuka lagi. */
export const TICKET_REOPEN_DAYS = 7;
const DAY_MS = 86_400_000;

/** Transisi normal (tanpa membuka ulang). */
const TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ["in_progress", "waiting_customer", "resolved", "cancelled"],
  in_progress: ["open", "waiting_customer", "resolved", "cancelled"],
  waiting_customer: ["in_progress", "resolved", "cancelled"],
  resolved: ["closed"],
  closed: [],
  cancelled: [],
};

export class TicketTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TicketTransitionError";
  }
}

export function isTicketStatus(v: unknown): v is TicketStatus {
  return typeof v === "string" && (TICKET_STATUSES as readonly string[]).includes(v);
}

/** Status tujuan yang sah dari status ini (tanpa membuka ulang). */
export function allowedTicketTransitions(from: TicketStatus): readonly TicketStatus[] {
  return TRANSITIONS[from];
}

/** Status yang wajib disertai catatan (hasil penanganan / alasan batal). */
export function ticketTransitionNeedsNote(to: TicketStatus): boolean {
  return to === "resolved" || to === "cancelled";
}

/** Periksa transisi status. Melempar TicketTransitionError dengan pesan Indonesia bila tidak sah. */
export function assertTicketTransition(from: TicketStatus, to: TicketStatus, opts: { note?: string | null } = {}): void {
  if (from === to) throw new TicketTransitionError(`Tiket sudah berstatus "${TICKET_STATUS_LABELS[to]}"`);
  if (!TRANSITIONS[from].includes(to)) {
    throw new TicketTransitionError(`Tiket berstatus "${TICKET_STATUS_LABELS[from]}" tidak bisa diubah ke "${TICKET_STATUS_LABELS[to]}"`);
  }
  if (ticketTransitionNeedsNote(to) && !opts.note?.trim()) {
    throw new TicketTransitionError(to === "resolved" ? "Catatan penyelesaian wajib diisi" : "Alasan pembatalan wajib diisi");
  }
}

/** Batas akhir membuka ulang tiket yang diselesaikan pada `resolvedAt`. */
export function reopenDeadline(resolvedAt: Date): Date {
  return new Date(resolvedAt.getTime() + TICKET_REOPEN_DAYS * DAY_MS);
}

/** Tiket selesai/ditutup boleh dibuka lagi bila belum lewat 7 hari sejak diselesaikan. */
export function canReopenTicket(t: { status: TicketStatus; resolvedAt: Date | null }, now: Date = new Date()): boolean {
  if (t.status !== "resolved" && t.status !== "closed") return false;
  if (!t.resolvedAt) return false;
  return now.getTime() <= reopenDeadline(t.resolvedAt).getTime();
}

export function assertTicketReopen(t: { status: TicketStatus; resolvedAt: Date | null }, now: Date = new Date()): void {
  if (t.status !== "resolved" && t.status !== "closed") {
    throw new TicketTransitionError("Hanya tiket yang sudah selesai atau ditutup yang bisa dibuka lagi");
  }
  if (!canReopenTicket(t, now)) {
    throw new TicketTransitionError(`Tiket hanya bisa dibuka lagi dalam ${TICKET_REOPEN_DAYS} hari sejak diselesaikan; buat tiket baru`);
  }
}

// ---------------------------------------------------------------------------
// SLA
// ---------------------------------------------------------------------------

export type TicketSlaHours = Record<TicketPriority, number>;

export interface HelpdeskSettings {
  slaHours: TicketSlaHours;
}

export const DEFAULT_SLA_HOURS: TicketSlaHours = { urgent: 4, high: 8, normal: 24, low: 72 };
export const DEFAULT_HELPDESK_SETTINGS: HelpdeskSettings = { slaHours: { ...DEFAULT_SLA_HOURS } };

/** Batas waktu penyelesaian: 24/7, jadi cukup tambah jam SLA ke waktu mulai. */
export function slaDueAt(start: Date, priority: TicketPriority, sla: TicketSlaHours = DEFAULT_SLA_HOURS): Date {
  return new Date(start.getTime() + sla[priority] * 3_600_000);
}

export interface TicketSlaInput {
  status: TicketStatus;
  slaDueAt: Date | null;
  resolvedAt: Date | null;
}

/**
 * Tiket terlambat bila:
 * - masih berjalan dan sekarang sudah lewat batas SLA, atau
 * - sudah diselesaikan setelah batas SLA (tetap tercatat terlambat).
 * Tiket dibatalkan tidak pernah terlambat.
 */
export function isSlaBreached(t: TicketSlaInput, now: Date = new Date()): boolean {
  if (!t.slaDueAt || t.status === "cancelled") return false;
  const due = t.slaDueAt.getTime();
  if (isTicketActive(t.status)) return now.getTime() > due;
  return t.resolvedAt ? t.resolvedAt.getTime() > due : false;
}

/** Sisa waktu SLA dalam milidetik (negatif = sudah lewat); null bila tidak berlaku (selesai/dibatalkan). */
export function slaRemainingMs(t: TicketSlaInput, now: Date = new Date()): number | null {
  if (!t.slaDueAt || !isTicketActive(t.status)) return null;
  return t.slaDueAt.getTime() - now.getTime();
}

/** "2 j 15 m" / "45 m" / "3 h 2 j" untuk badge SLA; durasi ditampilkan positif. */
export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.floor(Math.abs(ms) / 60_000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const minutes = totalMin % 60;
  if (days > 0) return hours ? `${days} h ${hours} j` : `${days} h`;
  if (hours > 0) return minutes ? `${hours} j ${minutes} m` : `${hours} j`;
  return `${minutes} m`;
}

export type SlaTone = "ok" | "warn" | "breach" | "none";

/** Teks & warna badge SLA: sisa waktu atau "Terlambat ...". Peringatan saat sisa < 25% jam SLA. */
export function slaBadge(
  t: TicketSlaInput & { priority: TicketPriority },
  sla: TicketSlaHours = DEFAULT_SLA_HOURS,
  now: Date = new Date(),
): { tone: SlaTone; label: string } {
  const remaining = slaRemainingMs(t, now);
  if (remaining === null) {
    if (isSlaBreached(t, now)) return { tone: "breach", label: "Selesai terlambat" };
    return { tone: "none", label: "-" };
  }
  if (remaining < 0) return { tone: "breach", label: `Terlambat ${formatDuration(remaining)}` };
  const warnAt = sla[t.priority] * 3_600_000 * 0.25;
  return { tone: remaining <= warnAt ? "warn" : "ok", label: `Sisa ${formatDuration(remaining)}` };
}

// ---------------------------------------------------------------------------
// Hak akses
// ---------------------------------------------------------------------------

const SUPER = ["owner", "super_admin"];
const HANDLERS = ["admin", "noc", "kasir"];

export interface TicketPermissions {
  /** Boleh melihat semua tiket. */
  viewAll: boolean;
  /** Teknisi: hanya tiket yang terhubung ke work order yang ditugaskan ke dirinya. */
  viewAssigned: boolean;
  /** Boleh membuat, mengubah, menugaskan, berkomentar, mengubah status & membuat WO. */
  manage: boolean;
}

export function ticketPermissions(roles: readonly string[]): TicketPermissions {
  const manage = roles.some((r) => SUPER.includes(r) || HANDLERS.includes(r));
  return { viewAll: manage, viewAssigned: roles.includes("teknisi"), manage };
}

/**
 * Keputusan owner #90: semua penangani tiket (admin, NOC, kasir, owner, super admin) boleh membuat WO gangguan
 * dari halaman tiket dan memilih teknisinya. Ini TIDAK memberi kasir menu Work Order: hak itu terpisah
 * (woPermissions.createTypes tidak memuat kasir), hanya jalur "buat dari tiket" yang dibuka.
 */
export function canCreateWorkOrderFromTicket(roles: readonly string[]): boolean {
  return ticketPermissions(roles).manage;
}

export function canUseTickets(p: TicketPermissions): boolean {
  return p.viewAll || p.viewAssigned;
}

/** Aksi yang tersedia untuk tiket pada status ini (tombol di UI = hanya yang sah). */
export interface TicketAvailableActions {
  update: boolean;
  assign: boolean;
  comment: boolean;
  /** Status tujuan yang boleh dipilih (tanpa membuka ulang). */
  transitions: TicketStatus[];
  reopen: boolean;
  createWorkOrder: boolean;
}

export function ticketAvailableActions(
  p: TicketPermissions,
  t: { status: TicketStatus; resolvedAt: Date | null; hasSubscription: boolean; hasActiveWorkOrder: boolean },
  now: Date = new Date(),
): TicketAvailableActions {
  const none: TicketAvailableActions = { update: false, assign: false, comment: false, transitions: [], reopen: false, createWorkOrder: false };
  if (!p.manage) return none;
  const active = isTicketActive(t.status);
  return {
    update: active,
    assign: active,
    comment: t.status !== "cancelled",
    transitions: [...allowedTicketTransitions(t.status)],
    reopen: canReopenTicket(t, now),
    createWorkOrder: active && t.hasSubscription && !t.hasActiveWorkOrder,
  };
}
