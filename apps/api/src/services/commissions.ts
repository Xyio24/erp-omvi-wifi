/**
 * Komisi: fee PSB teknisi, fee AE/sales, cashback pelanggan.
 *
 * Aturan pembagian fee PSB (lihat planPsbCommissions/splitEvenly di @omvi/core):
 * pengaturan "commissions".psbFeePerInstall adalah fee TOTAL per pemasangan, dibagi rata ke semua
 * teknisi yang memasang. Bila tidak habis dibagi, sisa rupiahnya diberikan Rp1 per orang mulai dari
 * teknisi pertama (ketua tim), sehingga jumlah fee selalu tepat sama dengan pengaturan.
 * Fee AE (aeFeePerClosing) untuk pegawai closing; cashback (defaultCashback) untuk pelanggan yang
 * ikut program cashback (kolom cashbackProgram terisi) kecuali ditentukan lain oleh pemanggil.
 * Nominal 0 (bawaan sampai owner mengisi pengaturan) tidak dicatat.
 */
import {
  DEFAULT_COMMISSION_SETTINGS,
  planPsbCommissions,
  type CommissionSettings,
  type CommissionType,
} from "@omvi/core";
import { and, eq, ne, type DbOrTx } from "@omvi/db";
import { commissions, customers, settings, workOrders } from "@omvi/db/schema";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { audit } from "../lib/audit";
import type { AuthedEnv } from "../types";
import { SETTING_SCHEMAS } from "../routes/settings";

export type CommissionRow = typeof commissions.$inferSelect;

/** Pengaturan fee dibaca di dalam transaksi pemanggil; bawaan 0 bila belum di-seed. */
export async function readCommissionSettings(tx: DbOrTx): Promise<CommissionSettings> {
  const [row] = await tx.select().from(settings).where(eq(settings.key, "commissions"));
  return row ? SETTING_SCHEMAS.commissions.parse(row.value) : { ...DEFAULT_COMMISSION_SETTINGS };
}

export interface AccrueCommissionsInput {
  workOrderId: string;
  customerId: string | null;
  /** Teknisi pemasang; urutan pertama = ketua tim. */
  technicianStaffIds: readonly string[];
  closingByStaffId: string | null;
  /**
   * true = cashback bawaan, angka = nominal khusus, false = tanpa cashback.
   * Bila tidak diisi: cashback bawaan hanya untuk pelanggan dengan program cashback.
   */
  cashback?: boolean | number;
}

export interface AccrueOptions {
  /** Context request untuk audit log (disarankan); tanpa ini tidak ada audit per komisi. */
  c?: Context<AuthedEnv>;
  createdBy?: string | null;
}

/**
 * Catat komisi PSB yang sudah divalidasi super admin (dipanggil modul work order, gelombang 3).
 * Idempoten per work order & jenis: jenis yang sudah tercatat (belum dibatalkan) untuk WO ini
 * dilewati, jadi validasi ulang tidak menggandakan fee. Kembalikan komisi yang baru dibuat.
 */
export async function accrueCommissions(tx: DbOrTx, input: AccrueCommissionsInput, opts: AccrueOptions = {}): Promise<CommissionRow[]> {
  // Kunci WO supaya dua validasi bersamaan tidak sama-sama mencatat fee
  const [wo] = await tx.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.id, input.workOrderId)).for("update");
  if (!wo) throw new HTTPException(404, { message: "Work order tidak ditemukan" });

  let cashback = input.cashback;
  if (cashback === undefined && input.customerId) {
    const [cust] = await tx.select({ program: customers.cashbackProgram }).from(customers).where(eq(customers.id, input.customerId));
    cashback = Boolean(cust?.program?.trim());
  }

  const planned = planPsbCommissions(await readCommissionSettings(tx), {
    customerId: input.customerId,
    technicianStaffIds: input.technicianStaffIds,
    closingByStaffId: input.closingByStaffId,
    cashback,
  });
  if (!planned.length) return [];

  const existing = await tx
    .select({ type: commissions.type })
    .from(commissions)
    .where(and(eq(commissions.workOrderId, input.workOrderId), ne(commissions.status, "cancelled")));
  const done = new Set<CommissionType>(existing.map((e) => e.type));
  const toInsert = planned.filter((p) => !done.has(p.type));
  if (!toInsert.length) return [];

  const createdBy = opts.createdBy ?? opts.c?.get("user").id ?? null;
  const rows = await tx
    .insert(commissions)
    .values(toInsert.map((p) => ({ ...p, workOrderId: input.workOrderId, createdBy })))
    .returning();
  if (opts.c) {
    for (const r of rows) await audit(opts.c, tx, { action: "commission.accrue", entityType: "commission", entityId: r.id, after: r });
  }
  return rows;
}
