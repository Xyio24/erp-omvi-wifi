/**
 * Penomoran dokumen (KW-2612-0001, WO-PSB-2612-0001, ...) lewat tabel counters.
 *
 * Wajib dipanggil di dalam transaksi yang menyimpan dokumennya: baris counter terkunci sampai
 * commit sehingga nomor tidak pernah dobel, dan rollback ikut mengembalikan nomornya (tanpa lompatan).
 */
import { counters, sql, type DbOrTx } from "@omvi/db";

/** Naikkan counter `key` dan kembalikan nilai barunya (1 untuk kunci yang belum ada). */
export async function nextCounterValue(tx: DbOrTx, key: string): Promise<number> {
  const [row] = await tx
    .insert(counters)
    .values({ key, value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return row!.value;
}
