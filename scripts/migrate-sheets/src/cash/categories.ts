/**
 * Kategori mutasi buku kas lama (tab CASH & TRANSFER) dari kata kunci di keterangan. Fungsi murni.
 * Aturan dicek berurutan; yang pertama cocok dipakai. Tidak ada yang cocok -> "other" + perlu ditinjau.
 */
import { SYSTEM_CASH_CATEGORIES } from "@omvi/core";

export type CashCategoryKey = "payment" | "psb_fee" | "ae_fee" | "cashback" | "kasbon" | "purchase" | "transfer" | "operational" | "other";
export type Direction = "in" | "out";

/**
 * Nama kategori di tabel cash_categories: kategori sistem modul Keuangan (SYSTEM_CASH_CATEGORIES di
 * @omvi/core, dibuat migrasi 0006 & seed) supaya baris hasil migrasi masuk ke kategori yang sama.
 */
export const CATEGORY_NAMES: Record<CashCategoryKey, string> = {
  payment: SYSTEM_CASH_CATEGORIES.customer_payment.name,
  psb_fee: SYSTEM_CASH_CATEGORIES.psb_fee.name,
  ae_fee: SYSTEM_CASH_CATEGORIES.ae_fee.name,
  cashback: SYSTEM_CASH_CATEGORIES.cashback.name,
  kasbon: SYSTEM_CASH_CATEGORIES.advance.name,
  purchase: SYSTEM_CASH_CATEGORIES.purchase.name,
  transfer: SYSTEM_CASH_CATEGORIES.transfer.name,
  operational: SYSTEM_CASH_CATEGORIES.operational.name,
  other: "Lainnya",
};

/** Arah kategori bila harus dibuat (seed belum dijalankan). */
export const CATEGORY_DIRECTIONS: Record<CashCategoryKey, Direction | "both"> = {
  payment: "in",
  psb_fee: "out",
  ae_fee: "out",
  cashback: "out",
  kasbon: "both",
  purchase: "out",
  transfer: "both",
  operational: "out",
  other: "both",
};

/** Kategori yang keterangannya berisi nama pelanggan (dicocokkan ke tabel pelanggan). */
export const CUSTOMER_CATEGORIES: ReadonlySet<CashCategoryKey> = new Set(["payment", "cashback"]);
/** Kategori yang keterangannya berisi nama pegawai/mitra (dicocokkan ke tabel pegawai). */
export const STAFF_CATEGORIES: ReadonlySet<CashCategoryKey> = new Set(["psb_fee", "ae_fee", "kasbon"]);

interface Rule {
  key: CashCategoryKey;
  /** Arah yang berlaku; kosong = keduanya. */
  direction?: Direction;
  pattern: RegExp;
  label: string;
}

const RULES: Rule[] = [
  { key: "kasbon", pattern: /\b(kasbon|pinjam|pinjaman|hutang|utang|piutang)\b/, label: "kasbon/pinjam" },
  { key: "cashback", pattern: /\bcash\s*back\b/, label: "cashback" },
  { key: "ae_fee", direction: "out", pattern: /\b(fee|komisi|bonus)\s*(ae|sales|marketing)\b|\b(ae|sales|marketing)\s*(fee|komisi)\b/, label: "fee AE/sales" },
  {
    key: "psb_fee",
    direction: "out",
    pattern: /\b(fee|payment|bayar|upah|jasa|komisi)\b.*\b(psb|pasang|pemasangan|instalasi)\b|\b(psb|pemasangan|instalasi)\b.*\b(fee|upah)\b/,
    label: "fee teknisi PSB",
  },
  { key: "payment", direction: "in", pattern: /\b(payment|pembayaran|bayar|byr|tagihan|iuran|langganan|lunas|psb)\b/, label: "pembayaran pelanggan" },
  {
    key: "purchase",
    direction: "out",
    pattern: /\b(beli|pembelian|belanja|material|kabel|odp|ont|modem|splitter|patch\s*cord|patchcord|pigtail|sleeve|adapter|konektor|connector|fast\s*conn\w*|tiang|klem|paku|barang|alat)\b/,
    label: "pembelian material",
  },
  {
    key: "operational",
    direction: "out",
    pattern: /\b(bensin|bbm|bb|solar|uang\s*makan|um|makan|parkir|pulsa|kuota|listrik|sewa|ongkir|ongkos|jasa|freelance|servis|service|operasional|infra)\b/,
    label: "operasional",
  },
  { key: "transfer", pattern: /\b(transfer|tf|pindah\s*(dana|saldo|kas)|setor(an)?|tarik\s*tunai|mutasi)\b/, label: "transfer antar akun" },
  { key: "other", pattern: /\blain[\s-]*lain(nya)?\b|\blainnya\b/, label: "lain-lain" },
];

export interface CategoryResult {
  key: CashCategoryKey;
  /** false bila tidak ada aturan yang cocok (kategori "Lainnya", perlu ditinjau). */
  matched: boolean;
  /** Aturan yang cocok (untuk laporan). */
  rule: string;
}

export function categorizeCash(description: string, direction: Direction): CategoryResult {
  const s = description.toLowerCase().replace(/\s+/g, " ");
  for (const rule of RULES) {
    if (rule.direction && rule.direction !== direction) continue;
    if (rule.pattern.test(s)) return { key: rule.key, matched: true, rule: rule.label };
  }
  return { key: "other", matched: false, rule: "tidak dikenali" };
}
