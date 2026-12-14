/** Penomoran dokumen dari tabel counters (RAB-2612-001, ...). */
import { sql, type DbOrTx } from "@omvi/db";
import { counters } from "@omvi/db/schema";

/**
 * Naikkan counter `key` dan kembalikan nilai barunya (mulai 1). Aman dipanggil paralel: baris
 * counter terkunci sampai transaksi pemanggil selesai, jadi dua transaksi tidak pernah mendapat
 * nomor yang sama. Bila transaksi dibatalkan, nomornya ikut batal (tidak ada nomor loncat).
 */
export async function nextCounterValue(tx: DbOrTx, key: string): Promise<number> {
  const [row] = await tx
    .insert(counters)
    .values({ key, value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return row!.value;
}
