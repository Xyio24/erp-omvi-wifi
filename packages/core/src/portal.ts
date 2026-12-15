/**
 * Portal pelanggan (/portal): aturan murni tanpa I/O, dipakai API dan web.
 *
 * - Login: ID pelanggan + OTP 6 digit lewat WhatsApp (5 menit, maks 5 percobaan) ATAU tautan sekali pakai
 *   yang dibuat staf (24 jam). Sesi 30 hari bergulir; token acak hanya disimpan sebagai hash.
 * - Pelanggan hanya melihat datanya sendiri; tiket hanya status dan komentar yang boleh dilihat pelanggan.
 * - Pengaturan "portal": bawaan nonaktif (tanpa pengaturan ini /portal dan /api/portal menjawab 404).
 */
import { diffDays, formatDateId, todayLocal, type LocalDate } from "./dates";
import type { TicketCategory, TicketStatus } from "./tickets";

// ---------------------------------------------------------------------------
// Pengaturan
// ---------------------------------------------------------------------------

export interface PortalSettings {
  /** Portal dinyalakan. Nonaktif = /portal dan /api/portal/* menjawab 404. */
  enabled: boolean;
  /** Kirim OTP lewat WhatsApp (tautan login dari staf tetap bisa dipakai bila dimatikan). */
  otpViaWhatsapp: boolean;
  /** Pelanggan boleh meminta ganti nama/password WiFi. */
  allowWifiChange: boolean;
  /** Pelanggan boleh melapor gangguan (membuat tiket) dan berkomentar. */
  allowTicket: boolean;
}

export const DEFAULT_PORTAL_SETTINGS: PortalSettings = {
  enabled: false,
  otpViaWhatsapp: true,
  allowWifiChange: true,
  allowTicket: true,
};

// ---------------------------------------------------------------------------
// Login: OTP, tautan, sesi
// ---------------------------------------------------------------------------

export const PORTAL_OTP_LENGTH = 6;
export const PORTAL_OTP_TTL_MS = 5 * 60_000;
export const PORTAL_OTP_MAX_ATTEMPTS = 5;
/** Tautan login sekali pakai yang dibuat staf. */
export const PORTAL_LINK_TTL_MS = 24 * 3_600_000;
export const PORTAL_SESSION_DAYS = 30;
export const PORTAL_SESSION_TTL_MS = PORTAL_SESSION_DAYS * 86_400_000;
/** Perpanjang sesi (dan tulis lastSeenAt) paling sering sekali per jam, supaya tidak menulis di setiap permintaan. */
export const PORTAL_SESSION_TOUCH_MS = 3_600_000;
/** Sesi aktif maksimum per pelanggan; yang tertua dicabut saat melewati batas. */
export const PORTAL_MAX_SESSIONS = 10;

/** Pesan seragam supaya akun tidak bisa ditebak (tidak membedakan ID tidak ada / kode salah / kedaluwarsa). */
export const PORTAL_LOGIN_ERROR = "Kode salah atau sudah kedaluwarsa. Minta kode baru, atau hubungi admin untuk tautan login.";
export const PORTAL_OTP_REQUESTED_MESSAGE =
  "Jika ID pelanggan terdaftar dan punya nomor WhatsApp, kode login sudah dikirim ke nomor itu. Kode berlaku 5 menit.";

export function isPortalOtpFormat(code: string): boolean {
  return new RegExp(`^\\d{${PORTAL_OTP_LENGTH}}$`).test(code);
}

export type PortalOtpVerdict = "ok_to_compare" | "expired" | "consumed" | "locked";

/**
 * Apakah OTP ini masih boleh dibandingkan dengan kode yang diketik? Urutan pemeriksaan tetap: terpakai,
 * kedaluwarsa, lalu terkunci (percobaan habis), sehingga hasilnya deterministik.
 */
export function portalOtpState(
  otp: { expiresAt: Date; attempts: number; consumedAt: Date | null },
  now: Date = new Date(),
): PortalOtpVerdict {
  if (otp.consumedAt) return "consumed";
  if (otp.expiresAt.getTime() <= now.getTime()) return "expired";
  if (otp.attempts >= PORTAL_OTP_MAX_ATTEMPTS) return "locked";
  return "ok_to_compare";
}

export function portalOtpExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + PORTAL_OTP_TTL_MS);
}

export function portalLinkExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + PORTAL_LINK_TTL_MS);
}

export type PortalLinkVerdict = "ok" | "expired" | "used" | "revoked";

export function portalLinkState(link: { expiresAt: Date; usedAt: Date | null; revokedAt: Date | null }, now: Date = new Date()): PortalLinkVerdict {
  if (link.revokedAt) return "revoked";
  if (link.usedAt) return "used";
  if (link.expiresAt.getTime() <= now.getTime()) return "expired";
  return "ok";
}

export function portalSessionExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + PORTAL_SESSION_TTL_MS);
}

/** Sesi hidup: belum dicabut dan belum lewat batas. */
export function portalSessionAlive(s: { expiresAt: Date; revokedAt: Date | null }, now: Date = new Date()): boolean {
  return !s.revokedAt && s.expiresAt.getTime() > now.getTime();
}

/** Perlu memperpanjang sesi (sliding) bila terakhir disentuh lebih dari satu jam lalu. */
export function portalSessionNeedsTouch(lastSeenAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - lastSeenAt.getTime() >= PORTAL_SESSION_TOUCH_MS;
}

/** Batas laju endpoint portal (per IP, per ID pelanggan, dan pasangan). */
export const PORTAL_LIMITS = {
  otpRequestPerIp: { limit: 10, windowSec: 900 },
  otpRequestPerId: { limit: 3, windowSec: 600 },
  otpRequestPerIdIp: { limit: 5, windowSec: 3600 },
  otpVerifyPerIp: { limit: 20, windowSec: 900 },
  otpVerifyPerId: { limit: 15, windowSec: 3600 },
  linkPerIp: { limit: 20, windowSec: 900 },
  api: { limit: 120, windowSec: 60 },
  ticketCreatePerCustomer: { limit: 5, windowSec: 86_400 },
  commentPerCustomer: { limit: 20, windowSec: 3_600 },
  wifiPerCustomer: { limit: 5, windowSec: 86_400 },
  checkoutPerCustomer: { limit: 10, windowSec: 3_600 },
} as const;

// ---------------------------------------------------------------------------
// Tampilan terbatas
// ---------------------------------------------------------------------------

/** Nomor HP disamarkan: 4 digit awal dan 4 digit akhir ("62812****0001"). Null bila terlalu pendek. */
export function maskPhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  return `${digits.slice(0, 4)}${"*".repeat(Math.max(2, digits.length - 8))}${digits.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// Tiket dari portal
// ---------------------------------------------------------------------------

/** Kategori yang boleh dipilih pelanggan di portal. */
export const PORTAL_TICKET_CATEGORIES = ["internet_mati", "lambat", "putus_putus", "ganti_password_wifi", "pindah_lokasi", "tagihan", "lainnya"] as const satisfies readonly TicketCategory[];

export const PORTAL_TICKET_LIMITS = { descriptionMin: 10, descriptionMax: 1000, commentMax: 1000 } as const;

export interface TicketTimelineSourceEvent {
  id: number;
  kind: string;
  visibility: string;
  body: string | null;
  toStatus: string | null;
  meta: Record<string, unknown> | null;
  at: Date;
}

export interface CustomerTicketEvent {
  id: number;
  at: Date;
  kind: "created" | "comment" | "status";
  /** "customer" = pelanggan sendiri, "staff" = tim (nama staf tidak pernah ditampilkan). */
  by: "customer" | "staff" | "system";
  text: string;
  status?: TicketStatus;
}

const CUSTOMER_STATUS_TEXT: Partial<Record<TicketStatus, string>> = {
  open: "Tiket dibuka kembali",
  in_progress: "Tiket sedang diproses tim kami",
  waiting_customer: "Kami menunggu informasi dari Anda",
  resolved: "Tiket sudah diselesaikan",
  closed: "Tiket ditutup",
  cancelled: "Tiket dibatalkan",
};

/**
 * Linimasa tiket untuk pelanggan. Catatan internal TIDAK PERNAH ikut: komentar hanya yang berlabel
 * "customer", perubahan status hanya berupa teks baku (isi catatan staf dibuang), kecuali
 * `meta.customerNote` yang memang ditulis untuk pelanggan. Penugasan, work order, dan update lain disembunyikan.
 */
export function customerTicketTimeline(events: readonly TicketTimelineSourceEvent[]): CustomerTicketEvent[] {
  const out: CustomerTicketEvent[] = [];
  for (const e of events) {
    if (e.kind === "created") {
      out.push({ id: e.id, at: e.at, kind: "created", by: "customer", text: "Laporan diterima", status: "open" });
    } else if (e.kind === "comment" && e.visibility === "customer" && e.body?.trim()) {
      out.push({ id: e.id, at: e.at, kind: "comment", by: e.meta?.source === "portal" ? "customer" : "staff", text: e.body });
    } else if (e.kind === "status" && e.toStatus) {
      const status = e.toStatus as TicketStatus;
      const note = typeof e.meta?.customerNote === "string" ? e.meta.customerNote.trim() : "";
      const base = CUSTOMER_STATUS_TEXT[status] ?? "Status tiket berubah";
      out.push({ id: e.id, at: e.at, kind: "status", by: "system", text: note ? `${base}: ${note}` : base, status });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// WiFi
// ---------------------------------------------------------------------------

/**
 * Aturan SSID & password WiFi yang ditampilkan sebelum kirim (cermin dari validasi OLT di @omvi/zte, yang
 * tetap menjadi penentu di server). SSID: huruf, angka, _ . - @ + tanpa spasi, maks 32. Password: 8-63 ASCII.
 */
export function portalWifiProblems(input: { ssid?: string | null; password?: string | null }): string[] {
  const problems: string[] = [];
  const ssid = input.ssid?.trim() ?? "";
  const password = input.password ?? "";
  if (!ssid && !password) problems.push("Isi nama WiFi atau password yang baru");
  if (ssid) {
    if (ssid.length > 32) problems.push("Nama WiFi maksimal 32 karakter");
    else if (!/^[A-Za-z0-9_.\-@+]+$/.test(ssid)) problems.push("Nama WiFi hanya boleh huruf, angka, dan tanda _ . - @ + (tanpa spasi)");
  }
  if (password) {
    if (password.length < 8 || password.length > 63) problems.push("Password WiFi harus 8 sampai 63 karakter");
    else if (!/^[\x21-\x7e]+$/.test(password) || /["'?\\|`]/.test(password)) problems.push("Password WiFi tidak boleh memakai spasi atau tanda ? \" ' \\ | `");
  }
  return problems;
}

export type PortalWifiRunState = "pending" | "applied" | "recorded" | "failed";

/** Status run OLT dalam bahasa pelanggan; pesan galat teknis tidak pernah diteruskan. */
export function portalWifiRunState(status: string): PortalWifiRunState {
  switch (status) {
    case "queued":
    case "running":
      return "pending";
    case "ok":
      return "applied";
    case "dry_run":
      return "recorded";
    default:
      return "failed";
  }
}

export const PORTAL_WIFI_STATE_LABELS: Record<PortalWifiRunState, string> = {
  pending: "Sedang diproses",
  applied: "Berhasil diterapkan",
  recorded: "Permintaan diterima, menunggu diterapkan oleh admin",
  failed: "Gagal diterapkan, silakan hubungi admin",
};

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------

/** Semua halaman portal berada di bawah /portal. */
export function isPortalPath(pathname: string): boolean {
  return pathname === "/portal" || pathname.startsWith("/portal/");
}

/** Teks sisa waktu menuju jatuh tempo untuk beranda; null bila belum ada tanggal. */
export function portalDueText(dueDate: LocalDate | null, today: LocalDate): string | null {
  if (!dueDate) return null;
  return dueDate <= today ? "Sudah jatuh tempo" : `${diffDays(today, dueDate)} hari lagi`;
}

/** "16 Des 2026 08:15" (waktu bisnis Asia/Jakarta) untuk pesan ke pelanggan. */
export function formatDateTimeId(d: Date): string {
  const time = d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Jakarta" }).replace(".", ":");
  return `${formatDateId(todayLocal(d))} ${time}`;
}
