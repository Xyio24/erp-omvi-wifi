/**
 * Pemberitahuan reboot setelah update kernel: saat pemantau di host melaporkan permintaan reboot
 * baru ("pending"), antrekan satu pesan ALARM_NOC ke grup NOC lewat layanan pesan yang ada
 * (enqueueTemplateMessage). Selama kirim otomatis WhatsApp mati, pesan ditahan (held) seperti pesan
 * otomatis lain. Idempoten per request_id (dedupeKey), jadi aman dipanggil berulang.
 */
import { HTTPException } from "hono/http-exception";
import { getRebootStatus, type RebootStatus } from "./host-status";
import { enqueueTemplateMessage } from "./messages";

export const REBOOT_NOTIFY_TARGET = "noc_group";
/** Jeda coba ulang bila pesan gagal dibuat (mis. chat ID grup NOC belum diisi). */
const RETRY_AFTER_MS = 15 * 60_000;

const notified = new Set<string>();
const failedAt = new Map<string, number>();

const wib = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) + " WIB"
    : "-";

/** Variabel template ALARM_NOC untuk permintaan reboot. */
export function rebootAlarmVariables(s: RebootStatus): Record<string, string> {
  const what = s.packages.length ? s.packages.slice(0, 5).join(", ") : "update keamanan";
  return {
    judul_alarm: "Server ERP perlu reboot",
    severity: "Info",
    lokasi: "Server NOC (OMVI ERP)",
    jumlah_terdampak: "0",
    waktu_mulai: wib(s.requestedAt),
    detail: [
      `Update ${what} menunggu reboot.`,
      `Buka ERP > Status Server lalu tekan "Setujui reboot malam ini"; server reboot otomatis mulai pukul ${s.windowStart ?? "02:30"} WIB setelah backup selesai (layanan mati beberapa menit).`,
    ].join("\n"),
  };
}

export type NotifyResult = "skipped" | "queued" | "exists" | "failed";

/** Antrekan pemberitahuan bila ada permintaan reboot baru. Tidak pernah melempar error. */
export async function notifyRebootRequest(now = new Date()): Promise<NotifyResult> {
  const status = await getRebootStatus(now);
  const id = status.requestId;
  if (!status.available || status.stale || status.state !== "pending" || !id) return "skipped";
  if (notified.has(id)) return "skipped";
  const lastFail = failedAt.get(id);
  if (lastFail && now.getTime() - lastFail < RETRY_AFTER_MS) return "skipped";

  try {
    const result = await enqueueTemplateMessage({
      templateKey: "ALARM_NOC",
      to: { type: "group", targetKey: REBOOT_NOTIFY_TARGET },
      mode: "auto",
      variables: rebootAlarmVariables(status),
      dedupeKey: `server-reboot:${id}`,
    });
    notified.add(id);
    failedAt.delete(id);
    return result.created ? "queued" : "exists";
  } catch (e) {
    failedAt.set(id, now.getTime());
    const why = e instanceof HTTPException ? e.message : e instanceof Error ? e.message : "kesalahan tidak diketahui";
    console.warn(`[host] Pemberitahuan reboot ke grup NOC gagal dibuat: ${why}`);
    return "failed";
  }
}

/** Untuk tes: lupakan permintaan yang sudah diberitahukan. */
export function resetRebootNotifications(): void {
  notified.clear();
  failedAt.clear();
}

/** Cek berkala (di proses API; satu instance) supaya pemberitahuan terkirim walau tidak ada yang membuka aplikasi. */
export function startHostWatcher(intervalMs = 60_000): () => void {
  const timer = setInterval(() => void notifyRebootRequest(), intervalMs);
  timer.unref();
  void notifyRebootRequest();
  return () => clearInterval(timer);
}
