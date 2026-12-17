/**
 * Dispatch WO ke grup WhatsApp teknisi (pengganti Apps Script woRK/woODP/submitFormPelanggan):
 * pemilihan template & pengisian variabel. Pengiriman sendiri lewat layanan pesan API
 * (enqueueTemplateMessage) yang menghormati mode kirim manual/otomatis tiap template.
 */
import { formatCoordinate, googleMapsLink, type LatLng } from "../coordinates";
import type { WoType } from "./status";
import type { WoValidatorRole } from "./validation";

export interface WorkOrderSettings {
  /** Kunci grup tujuan (wa_targets.key) untuk grup teknisi. */
  technicianGroupKey: string;
  /** Kirim otomatis ke grup saat WO berstatus "Ditugaskan". */
  dispatchOnAssign: boolean;
  /** Role (selain owner) yang boleh memvalidasi WO; bawaan super admin + admin (keputusan #73). */
  validatorRoles: WoValidatorRole[];
}

export const DEFAULT_WORK_ORDER_SETTINGS: WorkOrderSettings = { technicianGroupKey: "technician_group", dispatchOnAssign: true, validatorRoles: ["super_admin", "admin"] };

/** Template pesan per jenis WO; jenis lain memakai teks umum. */
export function woDispatchTemplateKey(type: WoType): string {
  switch (type) {
    case "psb":
      return "WO_PSB";
    case "build_rk":
      return "WO_RK";
    case "build_odp":
      return "WO_ODP";
    default:
      return "WO_UMUM";
  }
}

/** Isi kosong ditulis "-" supaya template tidak menolak pesan karena variabel kosong. */
export function dashIfEmpty(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "-";
  const s = String(v).trim();
  return s === "" ? "-" : s;
}

/** Variabel {{koordinat}} & {{link_maps}} dari titik (atau "-"). */
export function locationVariables(p: LatLng | null | undefined): { koordinat: string; link_maps: string } {
  if (!p) return { koordinat: "-", link_maps: "-" };
  return { koordinat: formatCoordinate(p, 6), link_maps: googleMapsLink(p) };
}

/** Nilai semua variabel dengan "-" untuk yang kosong. */
export function fillDispatchVariables(values: Record<string, string | number | null | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, dashIfEmpty(v)]));
}
