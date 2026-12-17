/**
 * Heartbeat untuk health check container. Bila HEALTHCHECK_FILE diisi (compose produksi), file itu
 * diperbarui berkala selama loop antrean masih berjalan. `node /app/apps/api/dist/healthcheck.mjs`
 * menilai worker sehat bila umur file <= HEALTHCHECK_MAX_AGE_SEC (default 120 detik).
 */
import { writeFileSync } from "node:fs";
import { formatErrorForLog } from "@omvi/core";

export interface Heartbeat {
  /** Tandai worker masih hidup; file hanya ditulis paling sering sekali per `minIntervalMs`. */
  beat(now?: number): void;
}

const NOOP: Heartbeat = { beat() {} };

export function createHeartbeat(file: string | undefined, minIntervalMs = 30_000): Heartbeat {
  const path = file?.trim();
  if (!path) return NOOP;
  let last = Number.NEGATIVE_INFINITY;
  return {
    beat(now = Date.now()) {
      if (now - last < minIntervalMs) return;
      try {
        // Menulis ulang isi file sekaligus memperbarui mtime (yang dibaca health check)
        writeFileSync(path, `${new Date(now).toISOString()}\n`);
        last = now;
      } catch (e) {
        console.error(formatErrorForLog(`[worker] Gagal memperbarui file heartbeat ${path}:`, e));
      }
    },
  };
}
