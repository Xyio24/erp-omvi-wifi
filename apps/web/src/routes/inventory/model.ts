/**
 * Peta status dan logika murni halaman Inventaris (diuji di model.test.ts).
 * Peta lokal diketik dengan StatusMeta dari lib/status.ts (lib dibekukan selama 7b; permintaan pindah dicatat untuk
 * integrator). Jenis mutasi (masuk/keluar/kembali/penyesuaian) BUKAN status: ditulis sebagai kata plus tanda +/− di
 * ink, sama seperti uang masuk/keluar (rencana 2.3).
 */
import { ONU_STATUS_LABELS, PURCHASE_REQUEST_STATUS_LABELS, type OnuStatus, type PurchaseRequestStatus, type StockLevel, type StockMovementType } from "@omvi/core";
import type { StatusMeta } from "../../lib/status";

/** Stok: Aman / Menipis / Habis (tabel konsep rencana 2.3). */
export const STOCK_LEVEL: Record<StockLevel, StatusMeta> = {
  ok: { label: "Aman", family: "success" },
  low: { label: "Menipis", family: "warning" },
  empty: { label: "Habis", family: "danger" },
};

/** Barang nonaktif: tag netral, bukan sekadar baris abu-abu (rencana 7.6). */
export const ITEM_INACTIVE: StatusMeta = { label: "Nonaktif", family: "neutral" };

/**
 * Aset ONT. Stok = siap dipakai (sukses); terpasang = dipakai pelanggan, keadaan normal (netral); tarikan menunggu
 * QC (peringatan); rusak dan hilang = kerugian (bahaya). Ungu tidak lagi dipakai untuk "hilang".
 */
export const ONU_ASSET_STATUS: Record<OnuStatus, StatusMeta> = {
  stock: { label: ONU_STATUS_LABELS.stock, family: "success" },
  installed: { label: ONU_STATUS_LABELS.installed, family: "neutral" },
  returned: { label: ONU_STATUS_LABELS.returned, family: "warning" },
  faulty: { label: ONU_STATUS_LABELS.faulty, family: "danger" },
  lost: { label: ONU_STATUS_LABELS.lost, family: "danger" },
};

/**
 * RAB. Diajukan = menunggu tindakan penyetuju (peringatan); disetujui dan diterima = selesai baik (sukses); dipesan =
 * menunggu barang datang (netral berjam); draf dan batal netral. Biru tidak lagi dipakai sebagai status.
 */
export const PURCHASE_STATUS: Record<PurchaseRequestStatus, StatusMeta> = {
  draft: { label: PURCHASE_REQUEST_STATUS_LABELS.draft, family: "neutral" },
  submitted: { label: PURCHASE_REQUEST_STATUS_LABELS.submitted, family: "warning" },
  approved: { label: PURCHASE_REQUEST_STATUS_LABELS.approved, family: "success" },
  ordered: { label: PURCHASE_REQUEST_STATUS_LABELS.ordered, family: "neutral", glyph: "clock" },
  received: { label: PURCHASE_REQUEST_STATUS_LABELS.received, family: "success" },
  cancelled: { label: PURCHASE_REQUEST_STATUS_LABELS.cancelled, family: "neutral" },
};

/** Pengaruh mutasi ke saldo: keluar mengurangi, sisanya menambah (penyesuaian boleh negatif lewat jumlahnya). */
export function signedMovementQty(type: StockMovementType, qty: number): number {
  return type === "out" ? -qty : qty;
}

/** "+5" / "−3" (tanda minus tipografis, bukan tanda hubung). */
export function signPrefix(n: number): string {
  return n < 0 ? "−" : "+";
}

/** Kalimat pemberitahuan RAB yang menunggu persetujuan untuk pengguna yang tidak boleh menyetujui. */
export function approvalNotice(approval: { canApprove: boolean; denyReason?: string | null }): string | null {
  if (approval.canApprove) return null;
  return approval.denyReason?.trim() || "Hanya owner atau super admin yang boleh menyetujui RAB ini.";
}
