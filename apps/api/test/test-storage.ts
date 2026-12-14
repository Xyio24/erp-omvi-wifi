import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Folder upload untuk tes: di folder temp OS, satu per database uji (aman bila beberapa
 * worktree menjalankan tes bersamaan). Tes TIDAK PERNAH menulis ke storage/ asli.
 */
export function testStorageDir(testDatabaseUrl: string): string {
  const dbName = new URL(testDatabaseUrl).pathname.slice(1);
  return join(tmpdir(), `omvi-test-storage-${dbName}`);
}

/**
 * Folder pertukaran status dengan host untuk tes (HOST_STATUS_DIR & HOST_APPROVAL_DIR): di folder
 * temp OS, satu pasang per database uji. Tes menulis berkas status palsu ke sini.
 */
export function testHostDirs(testDatabaseUrl: string): { status: string; approval: string } {
  const dbName = new URL(testDatabaseUrl).pathname.slice(1);
  return {
    status: join(tmpdir(), `omvi-test-host-status-${dbName}`),
    approval: join(tmpdir(), `omvi-test-host-approval-${dbName}`),
  };
}
