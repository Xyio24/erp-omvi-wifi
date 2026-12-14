/**
 * Aturan halaman publik tanpa login: halaman isolir (/isolir) dan "Cek tagihan" (/cek-tagihan).
 * Semua murni (tanpa Node API) supaya mudah diuji. Data yang ditampilkan ke publik sengaja
 * minimal: nama disamarkan, tanpa alamat, nomor HP, atau ID internal.
 */
import { compareDates, diffDays, type LocalDate } from "./dates";
import { waMeLink } from "./phone";

/** Sampel traffic lebih tua dari ini tidak dipakai untuk mengenali pelanggan lewat IP (IP bisa sudah berpindah). */
export const ISOLIR_SESSION_MAX_AGE_MS = 30 * 60_000;

export interface PaymentBankAccount {
  bank: string;
  number: string;
  holder: string;
}
export interface PaymentEwallet {
  name: string;
  number: string;
  holder: string;
}
/** Pengaturan "payment_instructions": cara bayar yang ditampilkan di halaman publik. */
export interface PaymentInstructions {
  bankAccounts: PaymentBankAccount[];
  ewallets: PaymentEwallet[];
  note: string;
}
export const DEFAULT_PAYMENT_INSTRUCTIONS: PaymentInstructions = { bankAccounts: [], ewallets: [], note: "" };
export const PAYMENT_INSTRUCTIONS_LIMITS = { maxAccounts: 10 } as const;

/** Satu kata nama disamarkan: 2 huruf pertama + bintang + huruf terakhir ("Budi" -> "Bu*i"); kata sangat pendek tetap diberi bintang. */
function maskWord(word: string): string {
  const chars = [...word];
  if (chars.length <= 1) return `${chars[0] ?? ""}*`;
  if (chars.length === 2) return `${chars[0]}*`;
  if (chars.length === 3) return `${chars[0]}*${chars[2]}`;
  return `${chars[0]}${chars[1]}${"*".repeat(chars.length - 3)}${chars[chars.length - 1]}`;
}

/**
 * Samarkan nama pelanggan untuk halaman publik. Kata pertama diperlihatkan sebagian
 * ("Budi Santoso Putra" -> "Bu*i S. P."); kata berikutnya hanya inisial. Tidak pernah
 * mengembalikan nama utuh, termasuk untuk nama satu kata.
 */
export function maskCustomerName(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "Pelanggan";
  const [first, ...rest] = words;
  const masked = [maskWord(first!)];
  for (const w of rest.slice(0, 3)) masked.push(`${[...w][0]!.toUpperCase()}.`);
  return masked.join(" ");
}

/** Empat digit terakhir nomor HP (hanya angka), atau null bila nomor kurang dari 4 digit. */
export function phoneLast4(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** Normalisasi ID pelanggan yang diketik pengguna (spasi pinggir dibuang, huruf besar). */
export function normalizeCustomerCode(input: string): string {
  return input.trim().toUpperCase();
}

export interface PublicBillInput {
  packageName: string;
  packagePrice: number;
  isFasum: boolean;
  status: string;
  nextDueDate: LocalDate | null;
  today: LocalDate;
}

export type PublicBillState = "paid" | "due_soon" | "overdue" | "fasum" | "unknown";

export interface PublicBill {
  packageName: string;
  /** Tagihan satu periode (Rp). 0 untuk fasum atau layanan yang belum jatuh tempo. */
  amountDue: number;
  /** Harga satu periode paket (Rp), untuk info perpanjangan. */
  price: number;
  dueDate: LocalDate | null;
  /** Hari lewat jatuh tempo (0 bila belum). */
  daysOverdue: number;
  /** Sisa hari sampai jatuh tempo (0 bila sudah lewat). */
  daysLeft: number;
  isolated: boolean;
  state: PublicBillState;
}

/**
 * Tagihan satu layanan untuk publik. Prabayar & siklus bergulir: yang harus dibayar adalah SATU periode
 * (harga paket) begitu jatuh tempo tiba atau layanan diisolir; sebelum itu tidak ada tagihan berjalan.
 */
export function publicBill(input: PublicBillInput): PublicBill {
  const isolated = input.status === "isolated";
  const base = { packageName: input.packageName, price: input.packagePrice, dueDate: input.nextDueDate, isolated };
  if (input.isFasum) return { ...base, amountDue: 0, daysOverdue: 0, daysLeft: 0, state: "fasum" };
  if (!input.nextDueDate) {
    return { ...base, amountDue: isolated ? input.packagePrice : 0, daysOverdue: 0, daysLeft: 0, state: isolated ? "overdue" : "unknown" };
  }
  const overdueByDate = compareDates(input.nextDueDate, input.today) <= 0;
  const daysOverdue = overdueByDate ? Math.max(0, diffDays(input.nextDueDate, input.today)) : 0;
  const daysLeft = overdueByDate ? 0 : diffDays(input.today, input.nextDueDate);
  if (isolated || overdueByDate) return { ...base, amountDue: input.packagePrice, daysOverdue, daysLeft: 0, state: "overdue" };
  return { ...base, amountDue: 0, daysOverdue: 0, daysLeft, state: daysLeft <= 3 ? "due_soon" : "paid" };
}

/**
 * Link WhatsApp admin dengan pesan terisi. Null bila nomor admin belum diatur.
 * Pesan tidak memuat nama pelanggan utuh; hanya ID pelanggan bila diketahui.
 */
export function adminWhatsappLink(adminMsisdn: string | null | undefined, customerCode: string | null, companyName: string): string | null {
  const msisdn = (adminMsisdn ?? "").replace(/\D/g, "");
  if (!msisdn) return null;
  const text = customerCode
    ? `Halo admin ${companyName}, saya pelanggan dengan ID ${customerCode}. Saya ingin menanyakan/melaporkan pembayaran tagihan internet saya.`
    : `Halo admin ${companyName}, saya ingin menanyakan tagihan internet saya.`;
  return waMeLink(msisdn, text);
}
