/**
 * Mode router dan bahasa status halaman Voucher Hotspot (murni, diuji di modes.test.ts, tanpa React).
 *
 * Satu-satunya sumber mode di halaman ini: daftar router dari GET /hotspot/options (`routers[].liveMode`), karena
 * kasir juga membuka halaman ini dan tidak boleh memanggil endpoint pengaturan, OLT, atau device-modes (pelajaran
 * gelombang 6 f69f427). Saklar global mikrotik.dryRun tidak terlihat dari sini, jadi aturannya hati-hati, sama
 * dengan profil pelanggan dan penanda LIVE di bilah atas: izin live router menyala = anggap LIVE (konfirmasi tidak
 * boleh mengaku simulasi bila router mungkin diubah sungguhan); izin live mati = pasti simulasi (worker butuh
 * saklar global DAN izin router). Tanpa data: "Mode tidak diketahui".
 */
import { VOUCHER_STATUS_LABELS, type VoucherStatus } from "@omvi/core";
import { deviceLabel, modeEntry } from "../../components/olt/modes";
import type { DeviceModeEntry } from "../../components/ui/mode-chip";
import type { DeviceMode, StatusMeta } from "../../lib/status";

export interface HotspotRouterInfo {
  id: string;
  name: string;
  liveMode: boolean;
}

export function hotspotRouterMode(router: Pick<HotspotRouterInfo, "liveMode"> | undefined): DeviceMode {
  if (!router) return "unknown";
  return router.liveMode ? "live" : "dry_run";
}

export function hotspotRouterReason(mode: DeviceMode): string {
  if (mode === "live") return "Izin live router menyala: voucher ditulis ke router sungguhan, kecuali saklar global MikroTik di Pengaturan masih simulasi";
  if (mode === "dry_run") return "Simulasi: izin live router ini mati, perintah voucher hanya dicatat";
  return "Mode router belum diketahui; worker memeriksa ulang saat perintah dikirim";
}

/** Entri ModeStrip per router aktif. undefined = data belum termuat, gagal, atau tidak ada router ("Mode tidak diketahui"). */
export function hotspotModeEntries(routers: readonly HotspotRouterInfo[] | undefined): DeviceModeEntry[] | undefined {
  if (!routers || routers.length === 0) return undefined;
  return routers.map((r) => {
    const mode = hotspotRouterMode(r);
    return modeEntry("Router", r.name, mode, hotspotRouterReason(mode));
  });
}

export interface HotspotWriteMode {
  mode: DeviceMode;
  /** Nama perangkat untuk ModeChip dan konfirmasi ("Router Utama"), null bila tidak diketahui. */
  device: string | null;
}

/**
 * Mode gabungan untuk aksi yang menyentuh voucher dari satu atau beberapa router (tarik voucher pilihan, batch).
 * `routerIds` undefined = router voucher belum diketahui: semua router aktif dihitung. Satu router LIVE = LIVE.
 * Router yang tidak ada di daftar (nonaktif atau data belum termuat) membuat modenya tidak diketahui, kecuali
 * router lain sudah LIVE.
 */
export function hotspotWriteMode(routers: readonly HotspotRouterInfo[] | undefined, routerIds?: readonly string[]): HotspotWriteMode {
  if (!routers) return { mode: "unknown", device: null };
  const ids = routerIds ? [...new Set(routerIds)] : routers.map((r) => r.id);
  if (ids.length === 0) return { mode: "unknown", device: null };
  const found = ids.map((id) => routers.find((r) => r.id === id));
  const known = found.filter((r): r is HotspotRouterInfo => Boolean(r));
  const live = known.filter((r) => r.liveMode);
  const name = (list: readonly HotspotRouterInfo[]) => (list.length === 1 ? deviceLabel("Router", list[0]!.name) : `${list.length} router hotspot`);
  if (live.length > 0) return { mode: "live", device: name(live) };
  if (known.length < found.length) return { mode: "unknown", device: null };
  return { mode: "dry_run", device: name(known) };
}

/** Opsi `mode` untuk useConfirm: hanya bila modenya diketahui (tanpa data, konfirmasi tidak mengaku simulasi). */
export function confirmModeOf(m: HotspotWriteMode): { live: boolean; device: string } | undefined {
  return m.mode === "unknown" || !m.device ? undefined : { live: m.mode === "live", device: m.device };
}

/**
 * Status voucher: label dari @omvi/core, keluarga dari arti bisnisnya. Siap jual = info (bisa dijual), terjual dan
 * sedang dipakai = berhasil, belum di router dan kedaluwarsa = netral/peringatan, dinonaktifkan = netral bergembok.
 * Peta lokal (lib/status.ts tidak boleh mengimpor @omvi/core).
 */
const VOUCHER_FAMILY: Record<VoucherStatus, Pick<StatusMeta, "family" | "glyph">> = {
  generated: { family: "neutral", glyph: "clock" },
  synced: { family: "info" },
  sold: { family: "success" },
  active: { family: "success" },
  used: { family: "neutral" },
  expired: { family: "warning" },
  disabled: { family: "neutral", glyph: "lock" },
};

export const VOUCHER_STATUS_META: Record<VoucherStatus, StatusMeta> = Object.fromEntries(
  (Object.keys(VOUCHER_FAMILY) as VoucherStatus[]).map((s) => [s, { label: VOUCHER_STATUS_LABELS[s], ...VOUCHER_FAMILY[s] }]),
) as Record<VoucherStatus, StatusMeta>;

/** Status batch voucher. */
export const BATCH_STATUS_META: Record<"active" | "cancelled", StatusMeta> = {
  active: { label: "Aktif", family: "success" },
  cancelled: { label: "Dibatalkan", family: "neutral" },
};
