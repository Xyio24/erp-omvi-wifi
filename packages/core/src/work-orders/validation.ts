/**
 * Aturan murni validasi work order oleh super admin (pengganti Apps Script validasiWoRKKeDbRK,
 * validasiWoODPKeDbODP & validasiWorkOrderPSB). Efek samping ke database ada di
 * apps/api/src/services/work-order-validation.ts; di sini hanya keputusan yang bisa diuji tanpa database.
 *
 * Alur: submitted --validate--> validated --(otomatis, setelah semua efek samping berhasil)--> closed.
 * Status "validated" tetap terlihat di timeline; WO langsung ditutup supaya tidak menggantung.
 */
import { compareDates, isLocalDate, todayLocal, type LocalDate } from "../dates";
import { firstDueDate } from "../billing";
import { woMissingFields } from "./checklist";
import type { OldDeviceCondition } from "./schemas";
import type { WoType } from "./status";

// ---------------------------------------------------------------------------
// Siapa yang boleh memvalidasi
// ---------------------------------------------------------------------------

/** Role yang bisa diberi hak validasi lewat pengaturan work_orders.validatorRoles (owner selalu boleh). */
export const WO_VALIDATOR_ROLES = ["super_admin", "admin"] as const;
export type WoValidatorRole = (typeof WO_VALIDATOR_ROLES)[number];

export const WO_VALIDATOR_ROLE_LABELS: Record<WoValidatorRole, string> = { super_admin: "Super Admin", admin: "Admin" };

/** Bawaan (keputusan #73): Admin juga boleh memvalidasi; pemilik dapat mencabutnya di Pengaturan > Work order. */
export const DEFAULT_WO_VALIDATOR_ROLES: readonly WoValidatorRole[] = ["super_admin", "admin"];

/** Owner selalu lolos; selain itu role harus ada di daftar pengaturan. */
export function canValidateWorkOrder(userRoles: readonly string[], validatorRoles: readonly string[] = DEFAULT_WO_VALIDATOR_ROLES): boolean {
  return userRoles.some((r) => r === "owner" || validatorRoles.includes(r));
}

// ---------------------------------------------------------------------------
// Kelengkapan
// ---------------------------------------------------------------------------

/** Isian wajib yang belum terisi; validasi hanya boleh bila daftar ini kosong. */
export function validationBlockers(type: WoType, submission: unknown): string[] {
  return woMissingFields(type, submission).map((label) => `${label} belum diisi`);
}

// ---------------------------------------------------------------------------
// Tanggal pemasangan & jatuh tempo pertama
// ---------------------------------------------------------------------------

/**
 * Tanggal pemasangan: pilihan validator > tanggal di hasil kerja teknisi > tanggal hasil kerja diterima server
 * (workOrders.submittedAt, WIB; keputusan #74) > tanggal validasi (hari ini, WIB) bila WO tidak punya waktu kirim.
 * Tidak boleh di masa depan.
 */
export function resolveInstallDate(input: {
  override?: string | null;
  submitted?: string | null;
  /** Tanggal (WIB) hasil kerja diterima server; cadangan sebelum tanggal validasi. */
  submittedAtDate?: string | null;
  today: LocalDate;
}): LocalDate {
  const date = input.override || input.submitted || input.submittedAtDate || input.today;
  if (!isLocalDate(date)) throw new Error("Format tanggal pemasangan tidak valid (YYYY-MM-DD)");
  if (compareDates(date, input.today) > 0) throw new Error("Tanggal pemasangan tidak boleh di masa depan");
  return date;
}

/**
 * Waktu pembayaran pertama dicatat: sekarang bila tanggal pemasangan = hari ini; selain itu tengah hari WIB
 * di tanggal pemasangan. Dengan begitu tanggal bayar = tanggal pasang dan jatuh tempo pertama = tanggal pasang + siklus
 * (aturan Apps Script lama), baik layanan dibayar maupun tidak.
 */
export function firstPaymentTime(installDate: LocalDate, now: Date): Date {
  return installDate === todayLocal(now) ? now : new Date(`${installDate}T12:00:00+07:00`);
}

/** Jatuh tempo pertama layanan ditagih tanpa pembayaran saat PSB. */
export function unpaidFirstDueDate(installDate: LocalDate, cycleDays: number): LocalDate {
  return firstDueDate(installDate, cycleDays);
}

// ---------------------------------------------------------------------------
// Pembayaran pertama PSB
// ---------------------------------------------------------------------------

export interface FirstPaymentPlan {
  /** false = tidak ada pembayaran yang dicatat (fasum atau nominal 0). */
  pay: boolean;
  reason: "fasum" | "no_amount" | null;
  /** Nominal berbeda dengan harga paket: dicatat sebagai nominal manual dengan alasan. */
  override: boolean;
  amount: number;
}

export function planFirstPayment(input: { isFasum: boolean; submittedAmount: number | null | undefined; packagePrice: number }): FirstPaymentPlan {
  if (input.isFasum) return { pay: false, reason: "fasum", override: false, amount: 0 };
  const amount = input.submittedAmount ?? 0;
  if (!Number.isInteger(amount) || amount <= 0) return { pay: false, reason: "no_amount", override: false, amount: 0 };
  return { pay: true, reason: null, override: amount !== input.packagePrice, amount };
}

// ---------------------------------------------------------------------------
// ONT
// ---------------------------------------------------------------------------

export type DismantleOnuOutcome =
  /** SN yang dikembalikan sama dengan ONT terpasang: status "Ditarik". */
  | { action: "release"; status: "returned"; review: null }
  /** Teknisi melaporkan ONT tidak kembali: status "Hilang". */
  | { action: "release"; status: "lost"; review: null }
  /** Laporan tidak cocok dengan data (SN berbeda): ONT tidak diubah, diberi tanda untuk ditinjau. */
  | { action: "review"; status: null; review: string }
  /** Layanan tidak punya ONT terdaftar di ERP. */
  | { action: "none"; status: null; review: string | null };

/** Nasib ONT saat layanan dicabut. */
export function dismantleOnuOutcome(input: {
  ontReturned: boolean | null | undefined;
  returnedSn: string | null | undefined;
  installedSn: string | null | undefined;
}): DismantleOnuOutcome {
  const installed = input.installedSn?.trim().toUpperCase() || null;
  const returned = input.returnedSn?.trim().toUpperCase() || null;
  if (!installed) {
    return {
      action: "none",
      status: null,
      review: input.ontReturned && returned ? `ONT ${returned} dikembalikan, tetapi layanan ini tidak punya ONT terdaftar di ERP; periksa stok ONT` : null,
    };
  }
  if (input.ontReturned === false) return { action: "release", status: "lost", review: null };
  if (input.ontReturned === true && returned === installed) return { action: "release", status: "returned", review: null };
  return {
    action: "review",
    status: null,
    review: `SN ONT yang dikembalikan${returned ? ` (${returned})` : ""} tidak sama dengan ONT terpasang (${installed}); status ONT tidak diubah, perlu ditinjau`,
  };
}

/** Status ONT lama saat ganti perangkat menurut kondisi yang dilaporkan teknisi. */
export function swapReleaseStatus(condition: OldDeviceCondition | null | undefined): "returned" | "faulty" | "lost" {
  if (condition === "good") return "returned";
  if (condition === "lost") return "lost";
  return "faulty";
}

// ---------------------------------------------------------------------------
// Stok material
// ---------------------------------------------------------------------------

export interface StockCheckLine {
  itemId: string;
  name: string;
  unit: string | null;
  qty: number;
  /** Saldo gudang saat ini. */
  balance: number;
}

export interface StockShortage extends StockCheckLine {
  shortage: number;
}

const roundQty = (n: number) => Math.round(n * 1000) / 1000;

/** Baris yang saldonya kurang dari yang dipakai (jumlah kekurangan dibulatkan 3 desimal). */
export function stockShortages(lines: readonly StockCheckLine[]): StockShortage[] {
  return lines.filter((l) => l.balance < l.qty).map((l) => ({ ...l, shortage: roundQty(l.qty - Math.max(l.balance, 0)) }));
}

const fmtQty = (n: number) => String(roundQty(n)).replace(".", ",");

export function describeStockLine(l: { name: string; unit: string | null; qty: number }): string {
  return `${l.name} ${fmtQty(l.qty)}${l.unit ? ` ${l.unit}` : ""}`;
}

export function describeShortages(shortages: readonly StockShortage[]): string {
  return shortages.map((s) => `${s.name} kurang ${fmtQty(s.shortage)}${s.unit ? ` ${s.unit}` : ""} (butuh ${fmtQty(s.qty)}, stok ${fmtQty(s.balance)})`).join("; ");
}

/** Catatan event WO saat validasi tanpa potong stok: baris material dicatat untuk dikoreksi stoknya nanti. */
export function skippedStockNote(lines: readonly { name: string; unit: string | null; qty: number }[], reason: string, kind: "keluar" | "kembali"): string {
  return `Validasi tanpa potong stok (alasan: ${reason.trim()}). Material ${kind} yang belum dicatat di stok: ${lines.map(describeStockLine).join("; ")}`;
}

// ---------------------------------------------------------------------------
// Fee & aksi router (ringkasan untuk pratinjau)
// ---------------------------------------------------------------------------

/** Jenis WO yang mengaktifkan/ memindahkan secret PPPoE setelah commit. */
export function networkActionFor(type: WoType): "sync_secret" | "disable_secret" | null {
  if (type === "psb" || type === "relocate") return "sync_secret";
  if (type === "dismantle") return "disable_secret";
  return null;
}
