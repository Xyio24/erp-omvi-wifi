/** Bagian penulisan database yang dipakai bersama oleh migrasi pembayaran, buku kas & stok. */
import { eq, type DbOrTx } from "@omvi/db";
import { auditLogs, cashAccounts, customers, staff } from "@omvi/db/schema";
import type { AccountRef } from "./cash/accounts";
import { MIGRATION_ACTOR } from "./db-helpers";
import type { NameCandidate } from "./name-match";

export type Audit = (action: string, entityType: string, entityId: string, after: unknown, before?: unknown) => Promise<unknown>;

/** Penulis audit log dengan actorLabel migrasi, di transaksi yang sama. */
export function auditWriter(tx: DbOrTx): Audit {
  return (action, entityType, entityId, after, before) =>
    tx.insert(auditLogs).values({ actorLabel: MIGRATION_ACTOR, action, entityType, entityId, after, ...(before === undefined ? {} : { before }) });
}

export interface CashAccountRow {
  id: string;
  name: string;
  type: string;
}

/**
 * Akun kas berdasarkan nama (huruf besar/kecil diabaikan); dibuat bila belum ada.
 * `cache` menyimpan hasil per nama supaya akun yang sama tidak dicari berulang.
 */
export async function ensureCashAccount(
  tx: DbOrTx,
  ref: AccountRef,
  audit: Audit,
  cache: Map<string, CashAccountRow & { created: boolean }>,
): Promise<CashAccountRow & { created: boolean }> {
  const key = ref.name.toLowerCase();
  const cached = cache.get(key);
  if (cached) return cached;
  const all = await tx.select({ id: cashAccounts.id, name: cashAccounts.name, type: cashAccounts.type }).from(cashAccounts);
  const found = all.find((a) => a.name.toLowerCase() === key);
  let result: CashAccountRow & { created: boolean };
  if (found) {
    result = { ...found, created: false };
  } else {
    const [created] = await tx.insert(cashAccounts).values({ name: ref.name, type: ref.type }).returning({ id: cashAccounts.id });
    await audit("cash_account.create", "cash_account", created!.id, { name: ref.name, type: ref.type });
    result = { id: created!.id, name: ref.name, type: ref.type, created: true };
  }
  cache.set(key, result);
  return result;
}

/** Pelanggan sebagai kandidat pencocokan nama (dengan ID pelanggan). */
export async function customerCandidates(tx: DbOrTx): Promise<(NameCandidate & { code: string })[]> {
  return tx.select({ id: customers.id, name: customers.name, code: customers.code }).from(customers);
}

/** Pegawai aktif sebagai kandidat pencocokan nama. */
export async function staffCandidates(tx: DbOrTx): Promise<NameCandidate[]> {
  return tx.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.active, true));
}

/** Pegawai dengan nama persis (huruf besar/kecil & spasi diabaikan); nama ganda atau tidak ada -> null. */
export function staffByExactName(list: readonly NameCandidate[], label: string | null): string | null {
  if (!label) return null;
  const key = label.trim().toLowerCase().replace(/\s+/g, " ");
  const found = list.filter((s) => s.name.trim().toLowerCase().replace(/\s+/g, " ") === key);
  return found.length === 1 ? found[0]!.id : null;
}
