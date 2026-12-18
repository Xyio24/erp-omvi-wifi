/** Aturan murni halaman topologi (diuji di access.test.ts): siapa boleh mengubah, dan mode efektif OLT. */
import { canEditCables } from "@omvi/core";
import type { DeviceModes } from "../../lib/device-modes";
import type { DeviceMode } from "../../lib/status";
import type { Olt } from "../../lib/types";

/**
 * Peran yang boleh menambah/mengubah OLT, PON, area, RK, dan ODP. Sama dengan `canEditTopology` di API
 * (admin, noc; owner & super_admin selalu boleh) dan sama dengan peran pengubah kabel.
 */
export const canEditTopology = (roles: readonly string[]): boolean => canEditCables(roles);

/** Hapus RK/ODP: hanya admin di API (owner & super_admin selalu boleh). */
export const canDeleteTopology = (roles: readonly string[]): boolean => roles.some((r) => r === "admin" || r === "owner" || r === "super_admin");

/** Nama perangkat untuk chip mode: "OLT Pusat", tanpa "OLT OLT ..." bila namanya sudah diawali OLT. */
export function oltDeviceName(name: string): string {
  return /^olt\b/i.test(name.trim()) ? name.trim() : `OLT ${name.trim()}`;
}

/**
 * Mode efektif OLT dan alasannya. Saklar OLT mati = pasti simulasi. Saklar OLT menyala: mode efektif
 * hanya diketahui dari /system/device-modes (admin/NOC); peran lain melihat "Mode tidak diketahui".
 */
export function oltEffectiveMode(olt: Pick<Olt, "id" | "liveMode">, modes: DeviceModes | undefined): { mode: DeviceMode; reason: string } {
  if (!olt.liveMode) return { mode: "dry_run", reason: "Saklar live OLT ini mati: perintah hanya dicatat." };
  const entry = modes?.olts.find((o) => o.id === olt.id);
  if (!entry) return { mode: "unknown", reason: "Saklar live OLT ini menyala; mode efektif hanya terlihat oleh admin dan NOC." };
  return entry.effectiveMode === "live"
    ? { mode: "live", reason: "Perintah ke OLT ini dikirim sungguhan." }
    : { mode: "dry_run", reason: "Saklar live OLT ini menyala, tetapi simulasi global masih aktif: perintah hanya dicatat." };
}
