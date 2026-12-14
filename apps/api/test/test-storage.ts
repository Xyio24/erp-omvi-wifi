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
