/**
 * Mode efektif router MikroTik untuk ModeStrip halaman Router dan Rekonsiliasi (murni, diuji di modes.test.ts).
 * Aturannya sama dengan API (packages/core network.ts): LIVE hanya bila saklar global mikrotik.dryRun mati,
 * router aktif, DAN izin live router itu menyala. Tanpa status global (memuat/galat) modenya tidak diketahui.
 */
import { SUBSCRIPTION_STATUS_LABELS } from "@omvi/core";
import { modeEntry } from "../../components/olt/modes";
import { confirmButtonLabel } from "../../components/ui/confirm-dialog";
import type { DeviceModeEntry } from "../../components/ui/mode-chip";
import type { DeviceMode } from "../../lib/status";
import type { NetworkActionResponse, NetworkJobAction, NetworkPreview, NetworkStatus, RouterDevice } from "../../lib/types";

/**
 * Teks aksi jaringan. `simulate` = label tombol saat router disimulasikan; isolir dan buka isolir tetap memakai
 * kata kerjanya karena status layanan di ERP berubah sungguhan walau router disimulasikan (`changesErp`).
 */
export const NETWORK_ACTION_TEXT: Record<NetworkJobAction, { label: string; confirm: string; simulate: string; danger?: boolean; changesErp?: boolean }> = {
  isolate: { label: "Isolir sekarang", confirm: "Isolir", simulate: "Isolir", danger: true, changesErp: true },
  restore: { label: "Buka isolir", confirm: "Buka isolir", simulate: "Buka isolir", changesErp: true },
  kick_session: { label: "Putus sesi", confirm: "Putus sesi", simulate: "Simulasikan putus sesi", danger: true },
  sync_secret: { label: "Sinkron secret", confirm: "Sinkronkan", simulate: "Simulasikan sinkron" },
  disable_secret: { label: "Nonaktifkan secret", confirm: "Nonaktifkan", simulate: "Simulasikan nonaktifkan", danger: true },
  adopt_secret: { label: "Adopsi secret", confirm: "Adopsi", simulate: "Simulasikan adopsi" },
};

/**
 * Label dan varian tombol setuju per mode: LIVE = kata kerja + "(LIVE)" lewat helper kit confirmButtonLabel, merah;
 * simulasi = "Simulasikan ..." biru (isolir tetap merah: status ERP berubah sungguhan).
 */
export function networkConfirmButton(action: NetworkJobAction, mode: NetworkPreview["mode"] | undefined, routerName: string | null): { label: string; variant: "danger" | "primary" } {
  const text = NETWORK_ACTION_TEXT[action];
  if (mode === "live") return { label: confirmButtonLabel({ confirmLabel: text.confirm, mode: { live: true, device: routerName ?? "router" } }), variant: "danger" };
  if (mode === "dry_run") return { label: text.simulate, variant: text.danger && text.changesErp ? "danger" : "primary" };
  return { label: text.confirm, variant: text.danger ? "danger" : "primary" };
}

/** Pesan setelah aksi dikirim: diantrekan (jam netral), bukan "berhasil", karena router belum berubah saat itu. */
export function resultMessage(r: NetworkActionResponse): string {
  const label = NETWORK_ACTION_TEXT[r.action].label;
  const status = r.statusChanged ? ` Status layanan sekarang ${SUBSCRIPTION_STATUS_LABELS[r.status].toLowerCase()}.` : "";
  if (!r.queued) return `${label}: antrean jaringan tidak tersedia, kegagalan dicatat.${status}`;
  return r.dryRun
    ? `${label} diantrekan (simulasi: perintah hanya dicatat).${status}`
    : `${label} diantrekan ke router; tulis ke router dibatasi per menit, jadi perintah bisa menunggu giliran.${status}`;
}

export function routerEffectiveMode(router: Pick<RouterDevice, "active" | "liveMode">, status: Pick<NetworkStatus, "dryRun"> | undefined): DeviceMode {
  if (!status) return "unknown";
  return !status.dryRun && router.active && router.liveMode ? "live" : "dry_run";
}

export function routerModeReason(router: Pick<RouterDevice, "active" | "liveMode">, status: Pick<NetworkStatus, "dryRun"> | undefined): string | undefined {
  if (!status) return undefined;
  if (status.dryRun) return "Simulasi: saklar global MikroTik di Pengaturan masih simulasi";
  if (!router.active) return "Simulasi: router nonaktif";
  if (!router.liveMode) return "Simulasi: izin live router ini mati";
  return "LIVE: perintah tulis dikirim ke router sungguhan";
}

export function routerModeEntries(routers: readonly Pick<RouterDevice, "name" | "active" | "liveMode">[] | undefined, status: Pick<NetworkStatus, "dryRun"> | undefined): DeviceModeEntry[] | undefined {
  if (!routers || routers.length === 0) return undefined;
  return routers.map((r) => modeEntry("Router", r.name, routerEffectiveMode(r, status), routerModeReason(r, status)));
}
