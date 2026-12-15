/**
 * Pemroses job payment gateway: kedaluwarsa, cek status ke provider, dan rekonsiliasi harian.
 * Logika ada di @omvi/payment-gateway/jobs (dipakai juga API untuk rekonsiliasi manual); di sini hanya penyambungan.
 *
 * Job "poll" tidak memanggil jaringan sama sekali bila tidak ada charge provider sungguhan yang menunggu lama
 * ATAU kunci API-nya belum disimpan (kunci di tabel payment_gateway_credentials, terenkripsi).
 */
import { addDays, todayLocal, type GatewayJobData } from "@omvi/core";
import { createSecretBox, type Db, type SecretBox } from "@omvi/db";
import { expireDueCharges, pollPendingCharges, runReconciliation } from "@omvi/payment-gateway/jobs";

export interface GatewayJobProcessorOptions {
  db: Db;
  /** Kunci enkripsi (OMVI_ENCRYPTION_KEY); kosong = polling dilewati. */
  encryptionKey: string | null;
  log?: (line: string) => void;
  now?: () => Date;
}

export type GatewayJobReport =
  | { job: "expire"; expired: number }
  | { job: "poll"; skipped: boolean; checked: number; foundPaid: number; expired: number; failed: number; errors: number }
  | { job: "reconcile"; businessDate: string; claimed: boolean; findings: number };

export function createGatewayJobProcessor(opts: GatewayJobProcessorOptions) {
  const box: SecretBox | null = opts.encryptionKey ? createSecretBox(opts.encryptionKey) : null;
  const clock = opts.now ?? (() => new Date());
  return {
    async run(data: GatewayJobData): Promise<GatewayJobReport> {
      const now = clock();
      switch (data.job) {
        case "expire": {
          const { expired } = await expireDueCharges(opts.db, now);
          return { job: "expire", expired };
        }
        case "poll": {
          const r = await pollPendingCharges(opts.db, { box, now, log: opts.log });
          return { job: "poll", ...r };
        }
        case "reconcile": {
          // Job terjadwal jalan lewat tengah malam dan merekonsiliasi KEMARIN (hari itu sudah tutup)
          const businessDate = data.businessDate ?? (data.trigger === "schedule" ? addDays(todayLocal(now), -1) : todayLocal(now));
          const out = await runReconciliation(opts.db, { businessDate, trigger: data.trigger, requestedBy: data.requestedBy, now });
          return { job: "reconcile", businessDate, claimed: out.id !== null, findings: out.findingCount };
        }
      }
    },
  };
}

export function describeGatewayReport(r: GatewayJobReport): string {
  switch (r.job) {
    case "expire":
      return r.expired ? `Kedaluwarsa: ${r.expired} tagihan online ditandai kedaluwarsa` : "";
    case "poll":
      return r.skipped ? "" : r.checked ? `Cek status: ${r.checked} diperiksa, ${r.foundPaid} lunas (ke tinjauan), ${r.expired} kedaluwarsa, ${r.failed} gagal, ${r.errors} galat` : "";
    case "reconcile":
      return r.claimed ? `Rekonsiliasi ${r.businessDate}: ${r.findings} temuan` : `Rekonsiliasi ${r.businessDate}: sudah pernah dijalankan`;
  }
}
