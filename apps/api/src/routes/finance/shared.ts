/**
 * Bagian bersama modul Keuangan: hak akses, skema input & ekspresi SQL.
 *
 * Hak akses (owner & super_admin selalu lolos):
 * - admin  : penuh (akun, kategori, koreksi, tanda perlu dicek, fee & cashback, kasbon, semua laporan).
 * - kasir  : melihat ringkasan, akun, kategori & buku kas; menambah entri manual, transfer antar akun
 *            dan setoran kasir; laporan rekening koran & setoran kasir. TIDAK bisa mengubah/menghapus
 *            akun & kategori, mengoreksi baris, mengubah pengaturan, membuka fee/kasbon, arus kas
 *            per kategori maupun laba rugi.
 * - role lain (noc, teknisi, sales): tidak punya akses ke modul Keuangan.
 */
import { MAX_CASH_AMOUNT, todayLocal } from "@omvi/core";
import { sql, type SQL } from "@omvi/db";
import { cashTransactions } from "@omvi/db/schema";
import { z } from "zod";
import { requireRole } from "../../middleware/auth";
import type { StaffRole } from "../../types";

export const FINANCE_READ_ROLES: readonly StaffRole[] = ["admin", "kasir"];
export const FINANCE_ENTRY_ROLES: readonly StaffRole[] = ["admin", "kasir"];
export const FINANCE_MANAGE_ROLES: readonly StaffRole[] = ["admin"];

export const canReadFinance = requireRole(...FINANCE_READ_ROLES);
export const canEnterFinance = requireRole(...FINANCE_ENTRY_ROLES);
export const canManageFinance = requireRole(...FINANCE_MANAGE_ROLES);

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

export const amountSchema = z
  .number("Nominal wajib angka")
  .int("Nominal harus bilangan bulat (rupiah)")
  .min(1, "Nominal minimal Rp1")
  .max(MAX_CASH_AMOUNT, "Nominal terlalu besar");

export const dateSchema = z.iso.date("Tanggal tidak valid (YYYY-MM-DD)");

/** Teks wajib dengan batas panjang. */
export const reqText = (max: number, label = "Wajib diisi") => z.string().trim().min(1, label).max(max, `maksimal ${max} karakter`);

/** Teks opsional dari form: "" -> null. */
export const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `maksimal ${max} karakter`)
    .transform((s) => (s === "" ? null : s))
    .nullish();

export const reasonSchema = z.object({ reason: reqText(300, "Alasan wajib diisi") });

/** Rentang tanggal laporan (default: bulan berjalan di Asia/Jakarta). */
export const periodSchema = z
  .object({ from: dateSchema.optional(), to: dateSchema.optional() })
  .refine((p) => !p.from || !p.to || p.from <= p.to, { message: "Tanggal awal harus sebelum tanggal akhir", path: ["to"] });

export const pageSchema = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
};

export const today = () => todayLocal();

// ---------------------------------------------------------------------------
// Ekspresi SQL
// ---------------------------------------------------------------------------

/** +nominal untuk uang masuk, −nominal untuk keluar (dasar saldo). */
export const signedAmount = sql<number>`(case when ${cashTransactions.direction} = 'in' then ${cashTransactions.amount} else -${cashTransactions.amount} end)`;

/**
 * Masuk/keluar "efektif" untuk laporan: baris koreksi mengurangi sisi baris aslinya
 * (koreksi atas pengeluaran Rp50.000 = pengeluaran −Rp50.000, bukan pemasukan Rp50.000),
 * jadi koreksi tidak menggelembungkan total masuk & keluar. Selisih masuk − keluar tetap sama.
 */
export const effectiveIn = sql<number>`(case
  when ${cashTransactions.reversalOfId} is null and ${cashTransactions.direction} = 'in' then ${cashTransactions.amount}
  when ${cashTransactions.reversalOfId} is not null and ${cashTransactions.direction} = 'out' then -${cashTransactions.amount}
  else 0 end)`;
export const effectiveOut = sql<number>`(case
  when ${cashTransactions.reversalOfId} is null and ${cashTransactions.direction} = 'out' then ${cashTransactions.amount}
  when ${cashTransactions.reversalOfId} is not null and ${cashTransactions.direction} = 'in' then -${cashTransactions.amount}
  else 0 end)`;

/** sum(...) sebagai number (bigint -> float8 supaya tidak jadi string di driver pg). */
export const sumNum = (expr: SQL) => sql<number>`coalesce(sum(${expr}), 0)::float8`;
