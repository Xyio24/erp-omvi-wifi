/**
 * Aturan inventaris (pengganti workbook "STOCK BARANG"): mutasi stok, saldo & stok menipis,
 * serta RAB pengadaan (draft -> diajukan -> disetujui -> dipesan -> diterima | dibatalkan).
 *
 * Saldo barang tidak disimpan: dihitung dari mutasi (view stock_balances), dengan tanda:
 *   masuk (+), kembali (+), keluar (-), penyesuaian (apa adanya, boleh negatif).
 */
import type { LocalDate } from "./dates";
import { formatRupiah } from "./money";

// ---------------------------------------------------------------------------
// Mutasi stok
// ---------------------------------------------------------------------------

export const STOCK_MOVEMENT_TYPES = ["in", "out", "return", "adjust"] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  in: "Masuk",
  out: "Keluar",
  return: "Kembali",
  adjust: "Penyesuaian",
};

/** Batas jumlah per mutasi (mencegah salah ketik, mis. 10000000 meter). */
export const MAX_MOVEMENT_QTY = 1_000_000;

/** Pengaruh mutasi ke saldo: masuk/kembali menambah, keluar mengurangi, penyesuaian apa adanya. */
export function signedQty(type: StockMovementType, qty: number): number {
  return type === "out" ? -qty : qty;
}

/** Saldo dari daftar mutasi (rumus yang sama dengan view stock_balances). */
export function stockBalance(movements: readonly { type: StockMovementType; qty: number }[]): number {
  return roundQty(movements.reduce((sum, m) => sum + signedQty(m.type, m.qty), 0));
}

/** Bulatkan ke 3 desimal supaya 0.1 + 0.2 tidak menjadi 0.30000000000000004. */
export function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Validasi jumlah mutasi. Masuk/keluar/kembali harus > 0; penyesuaian boleh negatif tetapi tidak 0
 * dan wajib beralasan. Barang berserial (dihitung per unit) harus bilangan bulat.
 */
export function validateMovement(input: {
  type: StockMovementType;
  qty: number;
  serialized?: boolean;
  reason?: string | null;
}): void {
  const { type, qty } = input;
  if (!Number.isFinite(qty)) throw new Error("Jumlah tidak valid");
  if (Math.abs(qty) > MAX_MOVEMENT_QTY) throw new Error(`Jumlah maksimal ${MAX_MOVEMENT_QTY.toLocaleString("id-ID")} per mutasi`);
  if (type === "adjust") {
    if (qty === 0) throw new Error("Jumlah penyesuaian tidak boleh 0");
    if (!input.reason?.trim()) throw new Error("Alasan penyesuaian wajib diisi");
  } else if (qty <= 0) {
    throw new Error("Jumlah harus lebih dari 0");
  }
  if (input.serialized && !Number.isInteger(qty)) throw new Error("Barang berserial dihitung per unit (bilangan bulat)");
}

/**
 * Pastikan saldo cukup untuk pengurangan. Hanya penyesuaian (oleh admin) yang boleh membuat saldo
 * di bawah nol, misalnya mencatat selisih stock opname.
 */
export function assertSufficientStock(item: { name: string; unit?: string | null }, balance: number, needed: number): void {
  if (needed <= 0) return;
  if (roundQty(balance - needed) < 0) {
    const unit = item.unit ? ` ${item.unit}` : "";
    throw new Error(`Stok ${item.name} tidak cukup: tersedia ${formatQty(balance)}${unit}, diminta ${formatQty(needed)}${unit}`);
  }
}

/**
 * Barang kembali tidak boleh melebihi yang masih dibawa (keluar dikurangi sudah kembali) pada
 * cakupan yang sama (teknisi, work order, atau pelanggan). Penambahan stok tanpa asal-usul hanya
 * boleh lewat penyesuaian yang beralasan.
 */
export function assertReturnWithinOutstanding(
  item: { name: string; unit?: string | null },
  outstanding: number,
  returning: number,
  scopeLabel: string,
): void {
  if (returning <= 0) return;
  if (roundQty(outstanding - returning) < 0) {
    const unit = item.unit ? ` ${item.unit}` : "";
    throw new Error(
      `Pengembalian ${item.name} melebihi yang dibawa ${scopeLabel}: sisa ${formatQty(Math.max(outstanding, 0))}${unit}, dikembalikan ${formatQty(returning)}${unit}`,
    );
  }
}

/** 12.5 -> "12,5" (format angka Indonesia, maksimal 3 desimal). */
export function formatQty(n: number): string {
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(roundQty(n));
}

export type StockLevel = "empty" | "low" | "ok";

/** Status saldo: habis (<= 0), menipis (<= stok minimum), atau aman. */
export function stockLevel(balance: number, minStock: number): StockLevel {
  if (balance <= 0) return "empty";
  if (minStock > 0 && balance <= minStock) return "low";
  return "ok";
}

/** Barang perlu perhatian: habis (saldo <= 0) atau menipis (<= stok minimum). Sama dengan stockLevel() != "ok". */
export function isLowStock(balance: number, minStock: number): boolean {
  return stockLevel(balance, minStock) !== "ok";
}

export interface MaterialLine {
  itemId: string;
  qty: number;
}

/** Gabungkan baris material dengan barang yang sama (urutan kemunculan pertama dipertahankan). */
export function mergeMaterialLines(lines: readonly MaterialLine[]): MaterialLine[] {
  const byItem = new Map<string, number>();
  for (const l of lines) byItem.set(l.itemId, roundQty((byItem.get(l.itemId) ?? 0) + l.qty));
  return [...byItem.entries()].map(([itemId, qty]) => ({ itemId, qty }));
}

// ---------------------------------------------------------------------------
// RAB / pembelian
// ---------------------------------------------------------------------------

export const PURCHASE_REQUEST_STATUSES = ["draft", "submitted", "approved", "ordered", "received", "cancelled"] as const;
export type PurchaseRequestStatus = (typeof PURCHASE_REQUEST_STATUSES)[number];

export const PURCHASE_REQUEST_STATUS_LABELS: Record<PurchaseRequestStatus, string> = {
  draft: "Draft",
  submitted: "Diajukan",
  approved: "Disetujui",
  ordered: "Dipesan",
  received: "Diterima",
  cancelled: "Dibatalkan",
};

/**
 *   draft ──► submitted ──► approved ──► ordered ──► received (final)
 *     ▲          │              │           │
 *     └──────────┘ (dikembalikan untuk revisi)
 *   semua status belum final ──► cancelled (final)
 *
 * "received" dicapai lewat penerimaan barang (boleh bertahap), bukan lewat ubah status biasa.
 */
const PURCHASE_TRANSITIONS: Record<PurchaseRequestStatus, readonly PurchaseRequestStatus[]> = {
  draft: ["submitted", "cancelled"],
  submitted: ["approved", "draft", "cancelled"],
  approved: ["ordered", "cancelled"],
  ordered: ["cancelled"],
  received: [],
  cancelled: [],
};

export function allowedPurchaseTransitions(from: PurchaseRequestStatus): PurchaseRequestStatus[] {
  return [...PURCHASE_TRANSITIONS[from]];
}

export function assertPurchaseTransition(from: PurchaseRequestStatus, to: PurchaseRequestStatus): void {
  if (!PURCHASE_TRANSITIONS[from].includes(to)) {
    throw new Error(
      `Status RAB tidak bisa diubah dari ${PURCHASE_REQUEST_STATUS_LABELS[from]} ke ${PURCHASE_REQUEST_STATUS_LABELS[to]}`,
    );
  }
}

/** Isi RAB (judul, supplier, baris) hanya bisa diubah selama masih draft. */
export function isPurchaseRequestEditable(status: PurchaseRequestStatus): boolean {
  return status === "draft";
}

/** Barang hanya bisa diterima setelah dipesan. */
export function canReceivePurchase(status: PurchaseRequestStatus): boolean {
  return status === "ordered";
}

/** "2026-12-14", 7 -> "RAB-2612-007". */
export function formatPurchaseRequestCode(date: LocalDate, sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error(`Nomor urut RAB tidak valid: ${sequence}`);
  return `RAB-${purchaseCounterPeriod(date)}-${String(sequence).padStart(3, "0")}`;
}

/** Periode penomoran RAB (YYMM) dari tanggal lokal. */
export function purchaseCounterPeriod(date: LocalDate): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(date);
  if (!m) throw new Error(`Tanggal tidak valid: ${date}`);
  return `${m[1]!.slice(2)}${m[2]}`;
}

export interface PurchaseLineLike {
  qty: number;
  unitPrice: number;
}

/** Total RAB (Rupiah, dibulatkan). */
export function purchaseRequestTotal(lines: readonly PurchaseLineLike[]): number {
  return Math.round(lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0));
}

export interface ReceivableLine {
  id: string;
  itemName: string;
  qty: number;
  receivedQty: number;
  itemId: string | null;
}

export interface ReceiptPlan {
  /** Baris yang bertambah jumlah diterimanya. */
  lines: { id: string; itemId: string | null; qty: number; receivedQty: number }[];
  /** Semua baris sudah diterima penuh. */
  complete: boolean;
}

/**
 * Rencana penerimaan barang (boleh sebagian). Jumlah per baris tidak boleh melebihi sisa yang
 * belum diterima. Baris yang terhubung ke master barang menghasilkan mutasi masuk.
 */
export function planPurchaseReceipt(lines: readonly ReceivableLine[], receipts: readonly { lineId: string; qty: number }[]): ReceiptPlan {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const added = new Map<string, number>();
  for (const r of receipts) {
    const line = byId.get(r.lineId);
    if (!line) throw new Error("Baris RAB tidak ditemukan");
    if (!Number.isFinite(r.qty) || r.qty < 0) throw new Error(`Jumlah diterima untuk ${line.itemName} tidak valid`);
    added.set(r.lineId, roundQty((added.get(r.lineId) ?? 0) + r.qty));
  }
  const out: ReceiptPlan["lines"] = [];
  for (const [id, qty] of added) {
    if (qty === 0) continue;
    const line = byId.get(id)!;
    const remaining = roundQty(line.qty - line.receivedQty);
    if (qty > remaining) {
      throw new Error(`Jumlah diterima untuk ${line.itemName} melebihi sisa pesanan (${formatQty(Math.max(remaining, 0))})`);
    }
    out.push({ id, itemId: line.itemId, qty, receivedQty: roundQty(line.receivedQty + qty) });
  }
  if (!out.length) throw new Error("Isi jumlah barang yang diterima");
  const after = new Map(out.map((l) => [l.id, l.receivedQty]));
  const complete = lines.every((l) => roundQty(after.get(l.id) ?? l.receivedQty) >= l.qty);
  return { lines: out, complete };
}

// ---------------------------------------------------------------------------
// Persetujuan RAB (keputusan owner #64)
// ---------------------------------------------------------------------------

/** Pengaturan "inventory": batas total RAB (rupiah) yang boleh disetujui admin. 0 = admin tidak boleh menyetujui. */
export interface InventorySettings {
  approvalLimit: number;
}
export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = { approvalLimit: 0 };
/** Batas atas isian (rupiah) supaya salah ketik tidak menjadi tak terbatas. */
export const MAX_APPROVAL_LIMIT = 100_000_000_000;

export interface PurchaseApprovalDecision {
  allowed: boolean;
  /** Pesan Indonesia bila ditolak. */
  message?: string;
}

/**
 * Siapa boleh menyetujui RAB: owner/super admin selalu; admin hanya bila total RAB <= batas yang
 * ditentukan owner (batas 0 = admin tidak boleh menyetujui). Role lain tidak pernah. `total` harus
 * dihitung server dari baris RAB (purchaseRequestTotal), bukan dari input klien.
 */
export function purchaseApprovalDecision(roles: readonly string[], total: number, approvalLimit: number): PurchaseApprovalDecision {
  if (roles.some((r) => r === "owner" || r === "super_admin")) return { allowed: true };
  if (!roles.includes("admin")) return { allowed: false, message: "Hanya owner/super admin yang boleh menyetujui RAB" };
  if (approvalLimit <= 0) {
    return { allowed: false, message: "Hanya owner/super admin yang boleh menyetujui RAB (batas persetujuan admin belum diatur di Pengaturan)" };
  }
  if (total > approvalLimit) {
    return {
      allowed: false,
      message: `Total RAB ${formatRupiah(total)} melebihi batas persetujuan admin (${formatRupiah(approvalLimit)}); persetujuan oleh owner/super admin`,
    };
  }
  return { allowed: true };
}
