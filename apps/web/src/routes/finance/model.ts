/**
 * Peta status dan logika murni halaman Keuangan (diuji di model.test.ts).
 * Peta status komisi dan kasbon tetap di sini karena labelnya dari @omvi/core, sedangkan lib/status.ts sengaja
 * bebas @omvi/core (bundel publik). LEDGER_FLAG ada di lib/status.ts. Uang masuk/keluar BUKAN status.
 */
import { ADVANCE_STATUS_LABELS, COMMISSION_STATUS_LABELS, type AdvanceStatus, type CommissionStatus } from "@omvi/core";
import type { StatusMeta } from "../../lib/status";
import type { LedgerFilters, LedgerList } from "./types";

export const COMMISSION_STATUS: Record<CommissionStatus, StatusMeta> = {
  accrued: { label: COMMISSION_STATUS_LABELS.accrued, family: "warning" },
  paid: { label: COMMISSION_STATUS_LABELS.paid, family: "success" },
  cancelled: { label: COMMISSION_STATUS_LABELS.cancelled, family: "neutral" },
};

export const ADVANCE_STATUS: Record<AdvanceStatus, StatusMeta> = {
  open: { label: ADVANCE_STATUS_LABELS.open, family: "warning" },
  settled: { label: ADVANCE_STATUS_LABELS.settled, family: "success" },
  cancelled: { label: ADVANCE_STATUS_LABELS.cancelled, family: "neutral" },
};

/**
 * Filter yang menyaring sebagian baris dalam periode (kategori, arah, pencarian, perlu dicek). Saldo awal dan
 * akhir dari API tidak ikut tersaring, jadi persamaan "awal + masuk − keluar = akhir" hanya benar tanpa filter ini.
 */
export function isNarrowed(f: Pick<LedgerFilters, "categoryId" | "direction" | "q" | "needsReview">): boolean {
  return Boolean(f.categoryId || f.direction || f.q || f.needsReview === "1");
}

/** Jumlah filter aktif untuk tombol "Filter (n)" dan "Hapus filter". */
export function activeLedgerFilterCount(f: LedgerFilters): number {
  return [f.accountId, f.from, f.to, f.categoryId, f.direction, f.q, f.needsReview === "1" ? "1" : undefined].filter(Boolean).length;
}

export type LedgerBalance =
  | { kind: "equation"; opening: number; totalIn: number; totalOut: number; closing: number }
  | { kind: "filtered"; opening: number; totalIn: number; totalOut: number; closing: number };

/**
 * Persamaan saldo untuk kepala Buku Kas. Tanpa filter penyaring: persamaan lengkap (dan bila angkanya tidak
 * cocok, mis. data sedang berubah, tetap jujur menampilkan versi "filtered" tanpa tanda sama dengan).
 */
export function ledgerBalance(list: Pick<LedgerList, "openingBalance" | "totalIn" | "totalOut" | "closingBalance">, narrowed: boolean): LedgerBalance {
  const base = { opening: list.openingBalance, totalIn: list.totalIn, totalOut: list.totalOut, closing: list.closingBalance };
  const holds = list.openingBalance + list.totalIn - list.totalOut === list.closingBalance;
  return { kind: !narrowed && holds ? "equation" : "filtered", ...base };
}
