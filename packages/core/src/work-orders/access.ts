/**
 * Hak akses work order (aturan murni, dipakai API & web):
 * - owner / super_admin: semua.
 * - admin: lihat semua, buat semua jenis, ubah/tugaskan/batalkan/kirim ulang/kembalikan, dan boleh
 *   mengisi hasil atas nama teknisi.
 * - noc: lihat semua; buat & kelola WO gangguan saja.
 * - teknisi: hanya WO yang ditugaskan ke data pegawainya; boleh mulai, simpan & kirim hasil.
 * - sales: hanya WO yang terhubung ke lead miliknya (baca saja).
 * - kasir: tidak punya akses.
 * Validasi (efek samping aktivasi, stok, kas): owner dan role di pengaturan work_orders.validatorRoles (lihat validation.ts).
 */
import { isOpenWoStatus, isWoEditable, WO_TYPES, type WoStatus, type WoType } from "./status";

export interface WoPermissions {
  viewAll: boolean;
  viewAssigned: boolean;
  viewOwnLeads: boolean;
  /** Jenis WO yang boleh dibuat. */
  createTypes: WoType[];
  /** Jenis WO yang boleh dikelola (ubah, tugaskan, batalkan, kirim ulang, kembalikan untuk revisi). */
  manageTypes: WoType[];
  /** Boleh mulai/mengisi/mengirim hasil WO apa pun (bukan hanya yang ditugaskan). */
  workAll: boolean;
  /** Boleh mulai/mengisi/mengirim hasil WO yang ditugaskan ke dirinya. */
  workAssigned: boolean;
}

const SUPER = ["owner", "super_admin"];

export function woPermissions(roles: readonly string[]): WoPermissions {
  const all = roles.some((r) => SUPER.includes(r) || r === "admin");
  const noc = roles.includes("noc");
  return {
    viewAll: all || noc,
    viewAssigned: roles.includes("teknisi"),
    viewOwnLeads: roles.includes("sales"),
    createTypes: all ? [...WO_TYPES] : noc ? ["gangguan"] : [],
    manageTypes: all ? [...WO_TYPES] : noc ? ["gangguan"] : [],
    workAll: all,
    workAssigned: roles.includes("teknisi"),
  };
}

/** Punya akses ke menu Work Order sama sekali? */
export function canUseWorkOrders(p: WoPermissions): boolean {
  return p.viewAll || p.viewAssigned || p.viewOwnLeads;
}

export interface WoViewContext {
  /** Pengguna (data pegawainya) termasuk teknisi yang ditugaskan. */
  isAssignee: boolean;
  /** WO terhubung ke lead yang closing-nya pengguna ini. */
  isOwnLead: boolean;
}

export function canViewWorkOrder(p: WoPermissions, ctx: WoViewContext): boolean {
  return p.viewAll || (p.viewAssigned && ctx.isAssignee) || (p.viewOwnLeads && ctx.isOwnLead);
}

export interface WoAvailableActions {
  update: boolean;
  assign: boolean;
  start: boolean;
  saveSubmission: boolean;
  submit: boolean;
  return: boolean;
  cancel: boolean;
  dispatch: boolean;
  /** Validasi super admin: hanya bila pengguna boleh memvalidasi (pengaturan work_orders.validatorRoles) dan WO menunggu validasi. */
  validate: boolean;
}

/** Aksi yang boleh dilakukan pengguna pada WO ini (tombol di UI = hanya transisi yang sah). */
export function woAvailableActions(
  p: WoPermissions,
  wo: { type: WoType; status: WoStatus },
  ctx: { isAssignee: boolean; canValidate?: boolean },
): WoAvailableActions {
  const manage = p.manageTypes.includes(wo.type);
  const work = p.workAll || (p.workAssigned && ctx.isAssignee);
  return {
    update: manage && isWoEditable(wo.status),
    assign: manage && (wo.status === "draft" || wo.status === "assigned" || wo.status === "in_progress"),
    start: work && wo.status === "assigned",
    saveSubmission: work && wo.status === "in_progress",
    submit: work && wo.status === "in_progress",
    return: manage && wo.status === "submitted",
    cancel: manage && isOpenWoStatus(wo.status),
    dispatch: manage && (wo.status === "assigned" || wo.status === "in_progress"),
    validate: Boolean(ctx.canValidate) && wo.status === "submitted",
  };
}
