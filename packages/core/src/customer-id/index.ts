import { legacyOdpPortStrategy } from "./legacy-odp-port";
import type { CustomerIdContext, CustomerIdStrategy, IssueCustomerIdResult } from "./types";

export type { CustomerIdContext, CustomerIdStrategy, IssueCustomerIdResult } from "./types";
export { legacyOdpPortStrategy } from "./legacy-odp-port";

/**
 * Registri strategi ID pelanggan. Untuk menambah format baru (kalau skema lama mulai bentrok):
 * buat file strategi baru, daftarkan di sini, lalu pilih di Pengaturan. ID yang sudah terbit
 * tidak pernah dibuat ulang, jadi pelanggan lama tidak terpengaruh.
 */
const strategies = new Map<string, CustomerIdStrategy>([[legacyOdpPortStrategy.key, legacyOdpPortStrategy]]);

export const DEFAULT_CUSTOMER_ID_STRATEGY = legacyOdpPortStrategy.key;

export function registerCustomerIdStrategy(strategy: CustomerIdStrategy): void {
  strategies.set(strategy.key, strategy);
}

export function getCustomerIdStrategy(key: string): CustomerIdStrategy {
  const s = strategies.get(key);
  if (!s) throw new Error(`Strategi ID pelanggan tidak dikenal: ${key}`);
  return s;
}

export function listCustomerIdStrategies(): CustomerIdStrategy[] {
  return [...strategies.values()];
}

/**
 * Terbitkan ID baru. `isTaken` harus memeriksa SEMUA pelanggan, termasuk yang sudah berhenti,
 * supaya port yang dipakai ulang tidak menghasilkan ID yang sama dengan riwayat pelanggan lama.
 */
export async function issueCustomerId(
  strategyKey: string,
  ctx: CustomerIdContext,
  isTaken: (id: string) => boolean | Promise<boolean>,
): Promise<IssueCustomerIdResult> {
  const strategy = getCustomerIdStrategy(strategyKey);
  const id = strategy.generate(ctx);
  if (await isTaken(id)) {
    return {
      ok: false,
      reason: "COLLISION",
      id,
      strategy: strategy.key,
      message:
        `ID ${id} sudah pernah dipakai (kemungkinan port ini dulu dipakai pelanggan lain). ` +
        `ID tidak diterbitkan supaya riwayat tagihan tidak tercampur. ` +
        `Pilih port lain atau aktifkan format ID baru di Pengaturan.`,
    };
  }
  return { ok: true, id, strategy: strategy.key, warnings: strategy.warnings?.(ctx) ?? [] };
}
