/**
 * Kotak masuk WhatsApp (pesan dari pelanggan lewat WAHA) dan balasan otomatis berbasis kata kunci.
 * Aturan murni tanpa I/O supaya mudah diuji; penyimpanan & pengiriman ada di apps/api/src/services/inbox.ts.
 *
 * Prinsip privasi: isi pesan adalah data pelanggan (hanya admin, kasir, noc, owner, super_admin).
 * Data pelanggan hanya boleh keluar (balasan otomatis) ke nomor yang cocok dengan TEPAT SATU pelanggan;
 * nomor tak dikenal atau ambigu tidak pernah menerima data apa pun.
 */
import { BUSINESS_TIMEZONE, formatDateId } from "./dates";
import { formatRupiah } from "./money";
import { normalizeMsisdn } from "./phone";
import type { PublicBill } from "./public-billing";

// ---------------------------------------------------------------------------
// Hak akses
// ---------------------------------------------------------------------------

/** Role yang boleh membaca & membalas kotak masuk (owner dan super_admin selalu lolos di middleware). */
export const INBOX_ROLES = ["admin", "kasir", "noc"] as const;

export function canUseInbox(roles: readonly string[]): boolean {
  return roles.some((r) => r === "owner" || r === "super_admin" || (INBOX_ROLES as readonly string[]).includes(r));
}

// ---------------------------------------------------------------------------
// Pengaturan "inbox"
// ---------------------------------------------------------------------------

export const INBOX_INTENTS = ["bill", "ticket", "menu"] as const;
export type InboxIntent = (typeof INBOX_INTENTS)[number];
export const INBOX_INTENT_LABELS: Record<InboxIntent, string> = {
  bill: "Cek tagihan",
  ticket: "Lapor gangguan",
  menu: "Menu",
};

export interface InboxOfficeHours {
  /** false = tidak ada pembatasan jam (selalu dianggap jam kerja). */
  enabled: boolean;
  /** Hari kerja, 1 = Senin ... 7 = Minggu. */
  days: number[];
  /** "HH:MM" zona Asia/Jakarta; mulai inklusif, selesai eksklusif. */
  start: string;
  end: string;
}

export interface InboxSettings {
  /** Balasan otomatis berdasarkan kata kunci. Bawaan MATI: pesan hanya disimpan untuk dibaca staf. */
  autoReply: boolean;
  officeHours: InboxOfficeHours;
  /** Kata kunci per aksi; dicocokkan dengan kata PERTAMA pesan (tanpa membedakan huruf besar/kecil). */
  keywords: Record<InboxIntent, string[]>;
  /** Maksimum balasan otomatis ke satu pengirim per jam (mencegah spam & perulangan bot). */
  perSenderLimitPerHour: number;
  /** Pesan lebih tua dari ini (bulan) dihapus job harian. */
  retentionMonths: number;
}

export const INBOX_LIMITS = {
  perSenderLimitPerHour: [1, 60],
  retentionMonths: [1, 120],
  maxKeywordsPerIntent: 10,
  maxKeywordLength: 30,
} as const;

export const DEFAULT_INBOX_SETTINGS: InboxSettings = {
  autoReply: false,
  officeHours: { enabled: false, days: [1, 2, 3, 4, 5, 6], start: "08:00", end: "17:00" },
  keywords: { bill: ["tagihan", "cek"], ticket: ["gangguan"], menu: ["menu"] },
  perSenderLimitPerHour: 5,
  retentionMonths: 12,
};

// ---------------------------------------------------------------------------
// Kata kunci
// ---------------------------------------------------------------------------

/** Huruf kecil, tanpa tanda baca/emoji di pinggir: "  Tagihan!! " -> "tagihan". */
export function normalizeKeyword(word: string): string {
  return word
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/** Kata pertama pesan (sudah dinormalisasi); "" bila pesan kosong. */
export function firstWord(text: string): string {
  const first = text.trim().split(/\s+/)[0] ?? "";
  return normalizeKeyword(first);
}

/**
 * Aksi yang diminta pesan: dicocokkan dengan KATA PERTAMA saja ("Tagihan saya" -> bill, tetapi
 * "kapan tagihan saya" tidak), supaya obrolan biasa tidak memicu balasan otomatis. null = bukan kata kunci.
 */
export function detectInboxIntent(text: string, keywords: Record<InboxIntent, readonly string[]>): InboxIntent | null {
  const word = firstWord(text);
  if (!word) return null;
  for (const intent of INBOX_INTENTS) {
    if (keywords[intent].some((k) => normalizeKeyword(k) === word)) return intent;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Jam kerja
// ---------------------------------------------------------------------------

function localParts(now: Date, timeZone: string): { isoWeekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const idx = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday"));
  return { isoWeekday: idx + 1, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Apakah `now` termasuk jam kerja? Pembatasan dimatikan = selalu true. */
export function isWithinOfficeHours(now: Date, hours: InboxOfficeHours, timeZone = BUSINESS_TIMEZONE): boolean {
  if (!hours.enabled) return true;
  const { isoWeekday, minutes } = localParts(now, timeZone);
  if (!hours.days.includes(isoWeekday)) return false;
  const start = hhmmToMinutes(hours.start);
  const end = hhmmToMinutes(hours.end);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

const DAY_NAMES = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"];

/** "Senin–Sabtu 08:00–17:00 WIB" untuk variabel {{jam_kerja}}. */
export function describeOfficeHours(hours: InboxOfficeHours): string {
  if (!hours.enabled) return "setiap hari, 24 jam";
  const days = [...new Set(hours.days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  let label: string;
  if (days.length === 7) label = "Setiap hari";
  else if (days.length > 1 && days.every((d, i) => i === 0 || d === days[i - 1]! + 1)) label = `${DAY_NAMES[days[0]! - 1]}–${DAY_NAMES[days[days.length - 1]! - 1]}`;
  else label = days.map((d) => DAY_NAMES[d - 1]).join(", ") || "-";
  return `${label} ${hours.start}–${hours.end} WIB`;
}

// ---------------------------------------------------------------------------
// Pencocokan nomor ke pelanggan
// ---------------------------------------------------------------------------

export type PhoneMatchState = "single" | "ambiguous" | "none";

export interface PhoneMatch {
  state: PhoneMatchState;
  /** Terisi hanya bila state = "single". */
  customerId: string | null;
  /** Semua pelanggan yang cocok (untuk pilihan tautan manual saat ambigu). */
  customerIds: string[];
}

/**
 * Cocokkan nomor pengirim (sudah 62...) dengan nomor pelanggan (format apa pun di data).
 * Tepat satu pelanggan = "single"; dua atau lebih = "ambiguous" (tidak ada aksi otomatis); nol = "none".
 */
export function classifyPhoneMatch(msisdn: string, customers: readonly { id: string; phone: string | null }[]): PhoneMatch {
  const ids = [...new Set(customers.filter((c) => normalizeMsisdn(c.phone) === msisdn).map((c) => c.id))];
  if (ids.length === 1) return { state: "single", customerId: ids[0]!, customerIds: ids };
  return { state: ids.length > 1 ? "ambiguous" : "none", customerId: null, customerIds: ids };
}

// ---------------------------------------------------------------------------
// Keputusan balasan otomatis
// ---------------------------------------------------------------------------

export type AutoReplyAction =
  /** Tidak ada balasan/aksi (balasan otomatis mati, atau staf sedang menangani). */
  | "none"
  /** Batas balasan per pengirim per jam tercapai: pesan hanya disimpan. */
  | "rate_limited"
  /** Status tagihan untuk satu pelanggan yang cocok. */
  | "bill"
  /** Tiket gangguan (atau komentar di tiket aktif) untuk satu pelanggan yang cocok. */
  | "ticket"
  | "menu"
  | "outside_hours"
  /** Nomor tak dikenal / ambigu menanyakan data: balasan generik tanpa data apa pun. */
  | "unknown_sender";

export interface AutoReplyContext {
  settings: InboxSettings;
  intent: InboxIntent | null;
  match: PhoneMatchState;
  now: Date;
  /** Balasan otomatis ke pengirim ini dalam 1 jam terakhir. */
  autoRepliesLastHour: number;
  /** Staf membalas percakapan ini belum lama (hindari bot menyela). */
  humanActive: boolean;
}

/** Pemilihan aksi balasan otomatis: satu-satunya tempat aturan ini ditulis. */
export function decideAutoReply(ctx: AutoReplyContext): AutoReplyAction {
  if (!ctx.settings.autoReply) return "none";
  if (ctx.autoRepliesLastHour >= ctx.settings.perSenderLimitPerHour) return "rate_limited";
  if (ctx.intent === "bill" || ctx.intent === "ticket") {
    if (ctx.match !== "single") return "unknown_sender";
    return ctx.intent;
  }
  if (ctx.intent === "menu") return "menu";
  // Pesan biasa: jangan menyela staf yang sedang membalas; di luar jam kerja beri tahu jam layanan.
  if (ctx.humanActive) return "none";
  return isWithinOfficeHours(ctx.now, ctx.settings.officeHours) ? "menu" : "outside_hours";
}

/** Berapa lama setelah balasan staf bot tidak menyela pesan biasa. */
export const INBOX_HUMAN_ACTIVE_MS = 2 * 3_600_000;
/** Jendela hitung batas balasan per pengirim. */
export const INBOX_RATE_WINDOW_MS = 3_600_000;

// ---------------------------------------------------------------------------
// Retensi
// ---------------------------------------------------------------------------

/** Pesan dengan waktu terima lebih tua dari batas ini dihapus. */
export function inboxRetentionCutoff(now: Date, months: number): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - Math.max(1, Math.floor(months)));
  return d;
}

// ---------------------------------------------------------------------------
// Tampilan
// ---------------------------------------------------------------------------

/** Pesan tanpa teks (hanya media) diberi keterangan di daftar. */
export function inboxPreview(body: string, mediaType: string | null, max = 120): string {
  const text = body.trim().replace(/\s+/g, " ");
  if (text) return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  return mediaType ? `[Lampiran: ${mediaType}]` : "[Lampiran]";
}

/**
 * Satu baris status tagihan untuk balasan WhatsApp ("• 15 Mbps: ..."). Tanpa nama, alamat, atau ID internal;
 * angka dan tanggal sama dengan halaman publik "Cek tagihan".
 */
export function describeBillLine(bill: PublicBill): string {
  const due = bill.dueDate ? formatDateId(bill.dueDate) : null;
  const money = formatRupiah(bill.amountDue || bill.price);
  switch (bill.state) {
    case "fasum":
      return `• ${bill.packageName}: layanan fasilitas umum, tidak ada tagihan.`;
    case "overdue":
      return `• ${bill.packageName}: ${bill.isolated ? "layanan sedang diisolir, " : ""}${due ? `jatuh tempo ${due}${bill.daysOverdue > 0 ? ` (lewat ${bill.daysOverdue} hari)` : ""}, ` : ""}tagihan ${money}.`;
    case "due_soon":
      return `• ${bill.packageName}: jatuh tempo ${due} (${bill.daysLeft} hari lagi), tagihan ${money}.`;
    case "paid":
      return `• ${bill.packageName}: belum perlu dibayar, jatuh tempo berikutnya ${due}.`;
    default:
      return `• ${bill.packageName}: belum ada jadwal jatuh tempo.`;
  }
}

/** Isian awal formulir "Buat tiket" dari sebuah pesan: subjek dipotong, isi pesan jadi deskripsi. */
export function ticketDraftFromMessage(body: string): { subject: string; description: string } {
  const text = body.trim().replace(/\r\n/g, "\n");
  const oneLine = text.replace(/\s+/g, " ");
  const subject = oneLine ? (oneLine.length > 80 ? `${oneLine.slice(0, 79)}…` : oneLine) : "Pesan WhatsApp dari pelanggan";
  return { subject: subject.length >= 3 ? subject : "Pesan WhatsApp dari pelanggan", description: text.slice(0, 4000) };
}
