/**
 * Aturan keuangan murni (pengganti workbook "LOG UANG WIFI"): kategori sistem, kunci baris buku kas,
 * pembagian fee PSB, potongan kasbon dari fee, periode laporan & ekspor CSV.
 *
 * Prinsip buku kas:
 * - Saldo selalu dihitung dari mutasi (view cash_account_balances), tidak pernah disimpan.
 * - Nominal baris yang sudah tercatat tidak pernah diubah/dihapus. Koreksi = baris pembalik
 *   (arah berlawanan, nominal sama, reversalOfId = baris asli), jadi saldo tetap benar.
 * - Baris milik modul lain (pembayaran pelanggan, pembayaran fee, kasbon) hanya bisa dikoreksi
 *   lewat modulnya (mis. batalkan pembayaran di kasir), bukan dari buku kas.
 */
import { addDays, addMonths, type LocalDate } from "./dates";

// ---------------------------------------------------------------------------
// Akun & arah mutasi
// ---------------------------------------------------------------------------

export const CASH_DIRECTIONS = ["in", "out"] as const;
export type CashDirection = (typeof CASH_DIRECTIONS)[number];
export type CategoryDirection = CashDirection | "both";
export const CATEGORY_DIRECTIONS = ["in", "out", "both"] as const satisfies readonly CategoryDirection[];

export const CASH_DIRECTION_LABELS: Record<CashDirection, string> = { in: "Masuk", out: "Keluar" };
export const CATEGORY_DIRECTION_LABELS: Record<CategoryDirection, string> = { in: "Pemasukan", out: "Pengeluaran", both: "Keduanya" };

export const CASH_ACCOUNT_TYPES = ["cash", "bank", "ewallet"] as const;
export type CashAccountType = (typeof CASH_ACCOUNT_TYPES)[number];
export const CASH_ACCOUNT_TYPE_LABELS: Record<CashAccountType, string> = {
  cash: "Kas tunai",
  bank: "Rekening bank",
  ewallet: "E-wallet",
};

/** Nominal rupiah (bilangan bulat) per baris: batas atas jauh di bawah batas integer Postgres. */
export const MAX_CASH_AMOUNT = 1_000_000_000;

export function categoryAllowsDirection(category: CategoryDirection, direction: CashDirection): boolean {
  return category === "both" || category === direction;
}

export const oppositeDirection = (d: CashDirection): CashDirection => (d === "in" ? "out" : "in");

// ---------------------------------------------------------------------------
// Kategori sistem
// ---------------------------------------------------------------------------

export interface SystemCategoryDef {
  name: string;
  direction: CategoryDirection;
  /** Tidak dihitung di laba rugi (pindah uang, piutang pegawai). */
  excludeFromPnl: boolean;
  /** Boleh dipilih pada entri manual buku kas? false = hanya lewat modulnya. */
  manualEntry: boolean;
}

/**
 * Kategori sistem: dibuat oleh seed & migrasi, dicari lewat systemKey (bukan nama), tidak bisa
 * dihapus, diganti nama, atau diubah arahnya.
 */
export const SYSTEM_CASH_CATEGORIES = {
  customer_payment: { name: "Pembayaran Pelanggan", direction: "in", excludeFromPnl: false, manualEntry: false },
  psb_fee: { name: "Fee PSB Teknisi", direction: "out", excludeFromPnl: false, manualEntry: true },
  ae_fee: { name: "Fee AE/Sales", direction: "out", excludeFromPnl: false, manualEntry: true },
  cashback: { name: "Cashback Pelanggan", direction: "out", excludeFromPnl: false, manualEntry: true },
  advance: { name: "Kasbon", direction: "out", excludeFromPnl: true, manualEntry: false },
  advance_repayment: { name: "Pengembalian Kasbon", direction: "in", excludeFromPnl: true, manualEntry: false },
  purchase: { name: "Pembelian Barang", direction: "out", excludeFromPnl: false, manualEntry: true },
  transfer: { name: "Transfer Antar Akun", direction: "both", excludeFromPnl: true, manualEntry: false },
  operational: { name: "Operasional", direction: "out", excludeFromPnl: false, manualEntry: true },
  hotspot_voucher: { name: "Voucher hotspot", direction: "in", excludeFromPnl: false, manualEntry: false },
  /** Biaya provider payment gateway (perkiraan, dicatat otomatis saat pembayaran online diposting). */
  gateway_fee: { name: "Biaya Payment Gateway", direction: "out", excludeFromPnl: false, manualEntry: false },
  /** Biaya admin yang ditagihkan ke pelanggan pada pembayaran online. */
  gateway_admin_fee: { name: "Biaya Admin Pembayaran Online", direction: "in", excludeFromPnl: false, manualEntry: false },
} as const satisfies Record<string, SystemCategoryDef>;

export type SystemCategoryKey = keyof typeof SYSTEM_CASH_CATEGORIES;
export const SYSTEM_CATEGORY_KEYS = Object.keys(SYSTEM_CASH_CATEGORIES) as [SystemCategoryKey, ...SystemCategoryKey[]];

export function isSystemCategoryKey(v: unknown): v is SystemCategoryKey {
  return typeof v === "string" && Object.hasOwn(SYSTEM_CASH_CATEGORIES, v);
}

/** Kategori boleh dipakai di entri manual buku kas? (kategori buatan pengguna selalu boleh) */
export function categoryAllowsManualEntry(systemKey: string | null | undefined): boolean {
  return !isSystemCategoryKey(systemKey) || SYSTEM_CASH_CATEGORIES[systemKey].manualEntry;
}

// ---------------------------------------------------------------------------
// Referensi & kunci baris buku kas
// ---------------------------------------------------------------------------

/** refType yang dipakai baris kas. Selain ini (mis. hasil migrasi) diperlakukan seperti entri manual. */
export const CASH_REF_TYPE_LABELS: Record<string, string> = {
  payment: "Pembayaran pelanggan",
  payment_void: "Pembatalan pembayaran",
  commission_payout: "Pembayaran fee/cashback",
  staff_advance: "Kasbon",
  advance_repayment: "Pengembalian kasbon",
  cashier_deposit: "Setoran kasir",
  hotspot_sale: "Penjualan voucher hotspot",
  gateway_charge: "Biaya pembayaran online",
};

/** Baris yang dikelola modul lain: tidak bisa diubah/dibalik dari buku kas. */
export const MODULE_MANAGED_REF_TYPES = ["payment", "payment_void", "commission_payout", "staff_advance", "advance_repayment", "hotspot_sale", "gateway_charge"] as const;

const MODULE_CORRECTION_HINT: Record<(typeof MODULE_MANAGED_REF_TYPES)[number], string> = {
  payment: "Baris ini berasal dari pembayaran pelanggan. Koreksi lewat pembatalan pembayaran di menu Kasir.",
  payment_void: "Baris ini pembatalan pembayaran pelanggan dari menu Kasir dan tidak bisa diubah.",
  commission_payout: "Baris ini berasal dari pembayaran fee/cashback. Koreksi lewat Batalkan pembayaran di tab Fee & Cashback.",
  staff_advance: "Baris ini berasal dari kasbon pegawai. Koreksi lewat Batalkan kasbon di tab Kasbon.",
  advance_repayment: "Baris ini berasal dari pengembalian kasbon. Koreksi lewat Batalkan pengembalian di tab Kasbon.",
  hotspot_sale: "Baris ini berasal dari penjualan voucher hotspot. Koreksi lewat Batalkan penjualan di menu Voucher Hotspot.",
  gateway_charge: "Baris ini dicatat otomatis dari pembayaran online. Pembatalan pembayaran di Kasir otomatis membalik baris ini dan memindahkan tagihan online ke tinjauan; pengembalian dana ke pelanggan dilakukan manual di provider.",
};

export function isModuleManagedRefType(refType: string | null | undefined): refType is (typeof MODULE_MANAGED_REF_TYPES)[number] {
  return typeof refType === "string" && (MODULE_MANAGED_REF_TYPES as readonly string[]).includes(refType);
}

export interface CashTxLockInput {
  refType: string | null;
  transferGroupId: string | null;
  reversalOfId: string | null;
  /** ID baris pembalik bila baris ini sudah dikoreksi. */
  reversedById: string | null;
}

export interface CashTxLock {
  /** Boleh dibuat baris pembalik (koreksi)? */
  canReverse: boolean;
  /** Boleh ubah keterangan & pihak terkait? */
  canEditText: boolean;
  /** Boleh ubah kategori, tanggal, pegawai & pelanggan terkait? (hanya entri manual biasa) */
  canEditClassification: boolean;
  /** Alasan bila tidak bisa dikoreksi (untuk ditampilkan). */
  reason: string | null;
}

/**
 * Apa yang boleh dilakukan pada satu baris kas. Nominal, akun & arah TIDAK PERNAH bisa diubah;
 * penanda "perlu dicek" selalu boleh diubah (tidak mengubah uang).
 */
export function cashTransactionLock(row: CashTxLockInput): CashTxLock {
  if (isModuleManagedRefType(row.refType)) {
    return { canReverse: false, canEditText: false, canEditClassification: false, reason: MODULE_CORRECTION_HINT[row.refType] };
  }
  if (row.reversalOfId) {
    return { canReverse: false, canEditText: true, canEditClassification: false, reason: "Baris koreksi tidak bisa dibalik lagi." };
  }
  const plain = !row.transferGroupId && !row.refType;
  if (row.reversedById) {
    return { canReverse: false, canEditText: true, canEditClassification: false, reason: "Baris ini sudah dikoreksi." };
  }
  return { canReverse: true, canEditText: true, canEditClassification: plain, reason: null };
}

/** Kategori sistem yang berkaitan dengan seorang pegawai (fee & kasbon): form ubah baris menampilkan isian "Pegawai". */
export const STAFF_LINKED_CATEGORY_KEYS: readonly SystemCategoryKey[] = ["psb_fee", "ae_fee", "advance", "advance_repayment"];

export function categoryUsesStaff(systemKey: string | null | undefined): boolean {
  return typeof systemKey === "string" && (STAFF_LINKED_CATEGORY_KEYS as readonly string[]).includes(systemKey);
}

/**
 * Aksi tautan dari baris Buku Kas tanpa menulis baris kas baru (keputusan owner #68): uang keluar
 * menjadi kasbon, uang masuk ditautkan sebagai pengembalian kasbon. Hanya baris manual biasa
 * (mis. hasil migrasi) yang belum dikoreksi/ditautkan; server memeriksa ulang di claimTransaction.
 */
export function cashRowLinkActions(row: { direction: CashDirection; lock: Pick<CashTxLock, "canEditClassification"> }): {
  makeAdvance: boolean;
  linkRepayment: boolean;
} {
  return {
    makeAdvance: row.direction === "out" && row.lock.canEditClassification,
    linkRepayment: row.direction === "in" && row.lock.canEditClassification,
  };
}

// ---------------------------------------------------------------------------
// Fee PSB, fee AE & cashback
// ---------------------------------------------------------------------------

export const COMMISSION_TYPES = ["psb_fee", "ae_fee", "cashback", "other"] as const;
export type CommissionType = (typeof COMMISSION_TYPES)[number];
export const COMMISSION_TYPE_LABELS: Record<CommissionType, string> = {
  psb_fee: "Fee PSB teknisi",
  ae_fee: "Fee AE/sales",
  cashback: "Cashback pelanggan",
  other: "Lainnya",
};
export const COMMISSION_STATUSES = ["accrued", "paid", "cancelled"] as const;
export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];
export const COMMISSION_STATUS_LABELS: Record<CommissionStatus, string> = {
  accrued: "Belum dibayar",
  paid: "Dibayar",
  cancelled: "Dibatalkan",
};

/** Kategori kas untuk pembayaran tiap jenis komisi. */
export const COMMISSION_CATEGORY: Record<CommissionType, SystemCategoryKey> = {
  psb_fee: "psb_fee",
  ae_fee: "ae_fee",
  cashback: "cashback",
  other: "operational",
};

export interface CommissionSettings {
  /** Fee total per pemasangan (PSB), dibagi rata ke semua teknisi yang memasang. */
  psbFeePerInstall: number;
  /** Fee AE/sales per closing (pelanggan baru terpasang). */
  aeFeePerClosing: number;
  /** Cashback bawaan untuk pelanggan yang ikut program cashback. */
  defaultCashback: number;
}

/** Semua 0 sampai owner mengisinya di Pengaturan: fee 0 tidak dicatat. */
export const DEFAULT_COMMISSION_SETTINGS: CommissionSettings = { psbFeePerInstall: 0, aeFeePerClosing: 0, defaultCashback: 0 };

/**
 * Bagi `total` rupiah rata ke `count` orang. Sisa pembagian (bila tidak habis dibagi) diberikan
 * Rp1 per orang mulai dari orang pertama (ketua tim), sehingga jumlahnya selalu tepat `total`.
 * Contoh: 100.000 / 3 = [33.334, 33.333, 33.333].
 */
export function splitEvenly(total: number, count: number): number[] {
  if (!Number.isInteger(total) || total < 0) throw new Error(`Nominal tidak valid: ${total}`);
  if (!Number.isInteger(count) || count < 0) throw new Error(`Jumlah penerima tidak valid: ${count}`);
  if (count === 0) return [];
  const base = Math.floor(total / count);
  const remainder = total - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < remainder ? 1 : 0));
}

export interface PlannedCommission {
  type: CommissionType;
  staffId: string | null;
  customerId: string | null;
  amount: number;
}

export interface PsbCommissionInput {
  customerId: string | null;
  /** Teknisi pemasang, urutan pertama = ketua tim (menerima sisa pembagian). Duplikat diabaikan. */
  technicianStaffIds: readonly string[];
  closingByStaffId: string | null;
  /** true = cashback bawaan, angka = nominal khusus, false/undefined = tanpa cashback. */
  cashback?: boolean | number;
}

/**
 * Rencana komisi satu PSB yang tervalidasi:
 * - Fee PSB: `psbFeePerInstall` dibagi rata ke teknisi (splitEvenly), bukan per orang.
 * - Fee AE: `aeFeePerClosing` untuk pegawai closing (bila ada).
 * - Cashback: untuk pelanggan (tanpa pegawai) bila diminta.
 * Komisi bernominal 0 tidak dibuat.
 */
export function planPsbCommissions(settings: CommissionSettings, input: PsbCommissionInput): PlannedCommission[] {
  const out: PlannedCommission[] = [];
  const techs = [...new Set(input.technicianStaffIds)];
  const shares = splitEvenly(Math.max(0, Math.trunc(settings.psbFeePerInstall)), techs.length);
  techs.forEach((staffId, i) => {
    if (shares[i]! > 0) out.push({ type: "psb_fee", staffId, customerId: input.customerId, amount: shares[i]! });
  });
  if (input.closingByStaffId && settings.aeFeePerClosing > 0) {
    out.push({ type: "ae_fee", staffId: input.closingByStaffId, customerId: input.customerId, amount: Math.trunc(settings.aeFeePerClosing) });
  }
  const cashback = typeof input.cashback === "number" ? Math.trunc(input.cashback) : input.cashback ? Math.trunc(settings.defaultCashback) : 0;
  if (input.customerId && cashback > 0) out.push({ type: "cashback", staffId: null, customerId: input.customerId, amount: cashback });
  return out;
}

// ---------------------------------------------------------------------------
// Kasbon & potongan dari fee
// ---------------------------------------------------------------------------

export const ADVANCE_STATUSES = ["open", "settled", "cancelled"] as const;
export type AdvanceStatus = (typeof ADVANCE_STATUSES)[number];
export const ADVANCE_STATUS_LABELS: Record<AdvanceStatus, string> = { open: "Belum lunas", settled: "Lunas", cancelled: "Dibatalkan" };
export const REPAYMENT_METHODS = ["cash", "commission_deduction"] as const;
export type RepaymentMethod = (typeof REPAYMENT_METHODS)[number];
export const REPAYMENT_METHOD_LABELS: Record<RepaymentMethod, string> = { cash: "Tunai/transfer", commission_deduction: "Potong fee" };

/** Status kasbon dari sisa utang (kasbon batal tetap batal). */
export function advanceStatusFor(amount: number, repaid: number): Exclude<AdvanceStatus, "cancelled"> {
  return repaid >= amount ? "settled" : "open";
}

export interface DeductionAllocation {
  commissionId: string;
  advanceId: string;
  amount: number;
}

export class DeductionError extends Error {}

/**
 * Alokasikan potongan kasbon ke fee yang dibayar dan ke kasbon yang dilunasi.
 * Kasbon dilunasi dari yang TERTUA (urutan `advances`), fee dipotong sesuai urutan `commissions`.
 * Potongan tidak boleh melebihi total fee maupun total sisa kasbon.
 */
export function allocateDeduction(
  deduction: number,
  commissions: readonly { id: string; amount: number }[],
  advances: readonly { id: string; outstanding: number }[],
): DeductionAllocation[] {
  if (!Number.isInteger(deduction) || deduction < 0) throw new DeductionError("Potongan kasbon tidak valid");
  const totalFee = commissions.reduce((s, c) => s + c.amount, 0);
  const totalOutstanding = advances.reduce((s, a) => s + Math.max(0, a.outstanding), 0);
  if (deduction > totalFee) throw new DeductionError("Potongan kasbon melebihi total fee yang dibayar");
  if (deduction > totalOutstanding) throw new DeductionError("Potongan kasbon melebihi sisa kasbon pegawai");

  const out: DeductionAllocation[] = [];
  const fees = commissions.map((c) => ({ id: c.id, left: c.amount }));
  const debts = advances.map((a) => ({ id: a.id, left: Math.max(0, a.outstanding) }));
  let remaining = deduction;
  let fi = 0;
  let di = 0;
  while (remaining > 0) {
    while (fees[fi]!.left === 0) fi++;
    while (debts[di]!.left === 0) di++;
    const take = Math.min(remaining, fees[fi]!.left, debts[di]!.left);
    const last = out.at(-1);
    if (last && last.commissionId === fees[fi]!.id && last.advanceId === debts[di]!.id) last.amount += take;
    else out.push({ commissionId: fees[fi]!.id, advanceId: debts[di]!.id, amount: take });
    fees[fi]!.left -= take;
    debts[di]!.left -= take;
    remaining -= take;
  }
  return out;
}

/** Jumlah potongan per fee dari hasil alokasi. */
export function deductionPerCommission(allocations: readonly DeductionAllocation[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const a of allocations) m.set(a.commissionId, (m.get(a.commissionId) ?? 0) + a.amount);
  return m;
}

// ---------------------------------------------------------------------------
// Periode laporan (tanggal Asia/Jakarta, lihat todayLocal)
// ---------------------------------------------------------------------------

/** Awal & akhir bulan dari tanggal lokal: "2026-12-14" -> 2026-12-01 s.d. 2026-12-31. */
export function monthRange(d: LocalDate): { from: LocalDate; to: LocalDate } {
  const from = `${d.slice(0, 7)}-01`;
  return { from, to: addDays(addMonths(from, 1), -1) };
}

/** Bulan "YYYY-MM" -> rentang tanggal. */
export function monthKeyRange(month: string): { from: LocalDate; to: LocalDate } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Bulan tidak valid (YYYY-MM): ${month}`);
  return monthRange(`${month}-01`);
}

// ---------------------------------------------------------------------------
// Ekspor CSV (dibuka di Excel/Google Sheets)
// ---------------------------------------------------------------------------

/**
 * CSV dengan pemisah ";" (Excel berbahasa Indonesia memakai koma sebagai desimal).
 * Teks yang diawali = + - @ diberi awalan ' supaya tidak dijalankan sebagai rumus (CSV injection);
 * angka ditulis apa adanya.
 */
export function toCsv(rows: readonly (readonly (string | number | null | undefined)[])[], separator = ";"): string {
  const cell = (v: string | number | null | undefined): string => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    let s = v;
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /["\n\r]/.test(s) || s.includes(separator) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(separator)).join("\r\n");
}
