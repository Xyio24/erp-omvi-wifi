/**
 * Rotasi kunci enkripsi kredensial (OMVI_ENCRYPTION_KEY).
 *
 * Semua kolom kredensial terenkripsi (konvensi: nama kolom berakhiran "_enc" di schema public)
 * didekripsi dengan kunci lama lalu dienkripsi ulang dengan kunci baru dalam SATU transaksi:
 * berhasil semua atau tidak ada yang berubah. Kolom dicari otomatis dari information_schema,
 * jadi kolom *_enc baru ikut terotasi tanpa mengubah kode ini.
 *
 * Aman dijalankan ulang: nilai yang sudah memakai kunci baru dilewati. Nilai yang tidak bisa
 * dibuka dengan kunci lama maupun baru membatalkan seluruh rotasi.
 */
import { auditLogs, type DbOrTx, sql, type Db } from "@omvi/db";
import { createSecretBox, type SecretBox } from "./secrets";
import { voucherCodeHash } from "./voucher-hash";

export interface EncryptedColumn {
  table: string;
  column: string;
}

export interface ColumnReport extends EncryptedColumn {
  /** Nilai yang dienkripsi ulang dengan kunci baru. */
  rotated: number;
  /** Nilai yang sudah memakai kunci baru (mis. rotasi sebelumnya). */
  alreadyNew: number;
}

export interface RotationReport {
  applied: boolean;
  columns: ColumnReport[];
  rotated: number;
  alreadyNew: number;
}

export class KeyRotationError extends Error {}

/** Penanda untuk membatalkan transaksi pada mode uji (tanpa --apply). */
class DryRunRollback extends Error {}

function tryDecrypt(box: SecretBox, value: string): string | undefined {
  try {
    return box.decrypt(value);
  } catch {
    return undefined;
  }
}

export async function findEncryptedColumns(db: DbOrTx): Promise<EncryptedColumn[]> {
  const { rows } = await db.execute<{ table_name: string; column_name: string }>(sql`
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND t.table_type = 'BASE TABLE'
      AND right(c.column_name, 4) = '_enc'
      AND c.data_type = 'text'
    ORDER BY c.table_name, c.column_name
  `);
  return rows.map((r) => ({ table: r.table_name, column: r.column_name }));
}

async function rotateColumn(tx: DbOrTx, col: EncryptedColumn, oldBox: SecretBox, newBox: SecretBox): Promise<ColumnReport> {
  const table = sql.identifier(col.table);
  const column = sql.identifier(col.column);
  // ctid cukup sebagai penunjuk baris: baris dikunci FOR UPDATE di transaksi yang sama
  const { rows } = await tx.execute<{ row_ref: string; value: string }>(
    sql`SELECT ctid::text AS row_ref, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL FOR UPDATE`,
  );
  const report: ColumnReport = { ...col, rotated: 0, alreadyNew: 0 };
  for (const row of rows) {
    const plain = tryDecrypt(oldBox, row.value);
    if (plain === undefined) {
      if (tryDecrypt(newBox, row.value) !== undefined) {
        report.alreadyNew++;
        continue;
      }
      throw new KeyRotationError(
        `Nilai di ${col.table}.${col.column} tidak bisa dibuka dengan kunci lama maupun baru; rotasi dibatalkan`,
      );
    }
    const boxed = newBox.encrypt(plain);
    if (newBox.decrypt(boxed) !== plain) throw new KeyRotationError("Verifikasi enkripsi ulang gagal");
    await tx.execute(sql`UPDATE ${table} SET ${column} = ${boxed} WHERE ctid = ${row.row_ref}::tid`);
    report.rotated++;
  }
  return report;
}

/**
 * Hash kode voucher memakai kunci turunan OMVI_ENCRYPTION_KEY; setelah kode dienkripsi ulang, hash dihitung
 * ulang dengan kunci baru supaya pencarian kode tetap bekerja. Dipanggil SETELAH kolom *_enc dirotasi.
 */
async function rehashVouchers(tx: DbOrTx, newBox: SecretBox, newKey: string): Promise<number> {
  const { rows } = await tx.execute<{ row_ref: string; code_enc: string }>(sql`SELECT ctid::text AS row_ref, code_enc FROM vouchers FOR UPDATE`);
  for (const row of rows) {
    const code = newBox.decrypt(row.code_enc);
    await tx.execute(sql`UPDATE vouchers SET code_hash = ${voucherCodeHash(newKey, code)} WHERE ctid = ${row.row_ref}::tid`);
  }
  return rows.length;
}

export async function rotateEncryptionKey(
  db: Db,
  keys: { oldKey: string; newKey: string },
  options: { apply: boolean; actorLabel?: string },
): Promise<RotationReport> {
  const oldBox = createSecretBox(keys.oldKey);
  const newBox = createSecretBox(keys.newKey);
  if (Buffer.from(keys.oldKey, "base64").equals(Buffer.from(keys.newKey, "base64"))) {
    throw new KeyRotationError("Kunci baru sama dengan kunci lama");
  }

  let report: RotationReport | undefined;
  try {
    await db.transaction(async (tx) => {
      const columns: ColumnReport[] = [];
      for (const col of await findEncryptedColumns(tx)) columns.push(await rotateColumn(tx, col, oldBox, newBox));
      await rehashVouchers(tx, newBox, keys.newKey);
      report = {
        applied: options.apply,
        columns,
        rotated: columns.reduce((n, c) => n + c.rotated, 0),
        alreadyNew: columns.reduce((n, c) => n + c.alreadyNew, 0),
      };
      if (!options.apply) throw new DryRunRollback();
      await tx.insert(auditLogs).values({
        actorUserId: null,
        actorLabel: options.actorLabel ?? "sistem (rotate-encryption-key)",
        action: "rotate_encryption_key",
        entityType: "system",
        // Hanya jumlah per kolom: tidak ada nilai rahasia maupun kunci di audit
        after: { rotated: report.rotated, alreadyNew: report.alreadyNew, columns },
      });
    });
  } catch (e) {
    if (!(e instanceof DryRunRollback)) throw e;
  }
  return report!;
}
