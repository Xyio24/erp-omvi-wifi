/**
 * Antrean aksi jaringan (isolir / buka isolir / sinkron secret PPPoE di MikroTik).
 *
 * STUB sementara dari paket kasir (gelombang 2): implementasi sebenarnya dibangun paralel oleh
 * modul isolir dan akan MENGGANTIKAN file ini saat integrasi. Kontraknya harus tetap sama:
 * dipanggil SETELAH transaksi commit, tidak pernah melempar error, dan tidak pernah menghubungi
 * perangkat secara langsung (eksekusi ke MikroTik dilakukan worker, default dry-run).
 */
export type NetworkAction = "isolate" | "restore" | "sync_secret" | "disable_secret";

export interface NetworkActionRequest {
  action: NetworkAction;
  subscriptionId: string;
  reason: "overdue" | "payment" | "manual";
  actorUserId?: string | null;
}

/** Stub: hanya mencatat ke log server; tidak pernah melempar error. */
export async function enqueueNetworkAction(req: NetworkActionRequest): Promise<void> {
  try {
    if (process.env.NODE_ENV !== "test") {
      console.info(`[network-actions] stub: ${req.action} layanan ${req.subscriptionId} (alasan: ${req.reason})`);
    }
  } catch {
    // stub: abaikan
  }
}
