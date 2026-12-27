/**
 * Audit log menu Impor Data (aksi `sheet_import.*`). SENGAJA tanpa data pelanggan: hanya angka, kode, langkah, dan
 * sidik jari berkas (delapan karakter pertama sha256). Nama berkas, isi sel, dan pesan isu tidak ikut (nama berkas
 * export bisa memuat nama orang). Tipe `ImportAuditFacts` membatasi apa yang boleh ditulis.
 */
import type { SheetImportStep } from "@omvi/core";
import type { DbOrTx } from "@omvi/db";
import { writeAudit, type AuditActor } from "../../lib/audit";

export const IMPORT_AUDIT_ENTITY = "sheet_import";

export type ImportAuditAction =
  | "sheet_import.upload"
  | "sheet_import.file_delete"
  | "sheet_import.session_end"
  | "sheet_import.simulate"
  | "sheet_import.apply"
  | "sheet_import.apply_rejected"
  | "sheet_import.lock"
  | "sheet_import.lock_rejected";

export interface ImportAuditFacts {
  step?: SheetImportStep;
  update?: boolean;
  outcome?: string;
  committed?: boolean;
  writes?: number;
  digest?: string;
  code?: string;
  sizeBytes?: number;
  fileHashes?: string[];
  fileCount?: number;
  kinds?: string[];
  issueCounts?: { error: number; warning: number; info: number };
  applyEnabled?: boolean;
  openUntil?: string | null;
  backupNoteGiven?: boolean;
}

export const hashPrefix = (sha256: string): string => sha256.slice(0, 8);

export async function auditImport(tx: DbOrTx, actor: AuditActor, action: ImportAuditAction, sessionId: string, facts: ImportAuditFacts): Promise<void> {
  await writeAudit(tx, actor, { action, entityType: IMPORT_AUDIT_ENTITY, entityId: sessionId, after: facts });
}
