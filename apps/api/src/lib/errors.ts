import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { formatErrorForLog } from "@omvi/core";

interface PgLikeError {
  code?: string;
  constraint?: string;
  detail?: string;
}

/** Drizzle membungkus error pg di `cause`. */
export function pgError(e: unknown): PgLikeError | null {
  let cur: unknown = e;
  for (let i = 0; i < 3 && cur && typeof cur === "object"; i++) {
    const c = cur as PgLikeError & { cause?: unknown };
    if (typeof c.code === "string" && /^[0-9A-Z]{5}$/.test(c.code)) return c;
    cur = c.cause;
  }
  return null;
}

/** Pesan ramah untuk constraint yang sering kena. */
// Nama constraint persis seperti yang dibuat drizzle-kit (lihat packages/db/migrations).
const CONSTRAINT_MESSAGES: Record<string, string> = {
  subscriptions_odp_port_live: "Port ODP ini sudah dipakai pelanggan lain",
  subscriptions_onu_slot_live: "Nomor ONU ini sudah dipakai di PON tersebut",
  subscriptions_pppoe_live: "Username PPPoE sudah dipakai",
  customers_code_unique: "ID pelanggan sudah dipakai (termasuk pelanggan yang sudah berhenti)",
  subscriptions_odp_port_id_odp_ports_id_fk: "Port ODP masih tercatat di layanan pelanggan (termasuk yang sudah berhenti) atau tidak ditemukan",
  subscriptions_package_id_packages_id_fk: "Paket masih dipakai layanan pelanggan atau tidak ditemukan",
  subscriptions_customer_id_customers_id_fk: "Pelanggan masih punya layanan atau tidak ditemukan",
  customers_closing_by_staff_id_staff_id_fk: "Pegawai closing tidak ditemukan",
  odps_rk_port_unique: "Port RK ini sudah mencatu ODP lain",
  odps_code_unique: "Kode ODP sudah ada (port RK ini sudah mencatu ODP lain)",
  rks_code_unique: "RK dengan nomor ini sudah ada di area tersebut",
  rks_areaId_rkNo_unique: "RK dengan nomor ini sudah ada di area tersebut",
  rks_rk_no_range: "Nomor RK hanya 1 atau 2 (splitter 1:2)",
  areas_name_unique: "Nama area sudah dipakai",
  areas_shortCode_unique: "Singkatan area sudah dipakai",
  areas_ponPortId_unique: "PON port ini sudah dipakai area lain (1 PON = 1 area)",
  acs_devices_subscription_unique: "Layanan ini sudah tertaut ke perangkat ACS lain",
  olts_name_unique: "Nama OLT sudah dipakai",
  pppoe_rotations_open_per_subscription: "Layanan ini masih punya rotasi password PPPoE yang belum selesai",
  payment_gateway_charges_provider_external_unique: "Referensi tagihan online ini sudah ada",
  payment_gateway_credentials_provider_env_unique: "Kunci provider untuk lingkungan ini sudah ada",
  network_devices_name_unique: "Nama router sudah dipakai",
  pon_ports_oltId_code_unique: "PON port ini sudah terdaftar",
  pon_ports_oltId_shelf_slot_port_unique: "PON port ini sudah terdaftar",
  packages_name_unique: "Nama paket sudah dipakai",
  message_templates_key_unique: "Kunci template sudah dipakai",
  wa_targets_key_unique: "Kunci grup tujuan sudah dipakai",
  onu_devices_gponSn_unique: "SN ONT sudah terdaftar",
  onu_devices_assetCode_unique: "Kode aset ONT sudah dipakai",
  user_email_unique: "Email sudah dipakai akun lain",
  staff_userId_unique: "Akun login ini sudah terhubung ke pegawai lain",
  // Inventaris & aset ONT
  items_sku_unique: "SKU sudah dipakai barang lain",
  items_name_brand_unique: "Barang dengan nama & merek ini sudah ada",
  stock_movements_item_id_items_id_fk: "Barang sudah punya mutasi stok; nonaktifkan saja bila tidak dipakai lagi",
  stock_movements_staff_id_staff_id_fk: "Pegawai tidak ditemukan",
  stock_movements_customer_id_customers_id_fk: "Pelanggan tidak ditemukan",
  stock_movements_supplier_id_suppliers_id_fk: "Supplier tidak ditemukan",
  stock_movements_qty_sign: "Jumlah harus lebih dari 0 (penyesuaian boleh minus, tetapi tidak 0)",
  suppliers_name_unique: "Nama supplier sudah dipakai",
  purchase_requests_supplier_id_suppliers_id_fk: "Supplier tidak ditemukan",
  purchase_request_lines_received_range: "Jumlah diterima melebihi jumlah pesanan",
  ont_models_name_unique: "Nama model ONT sudah dipakai",
  ont_models_prefix_unique: "Prefix kode aset sudah dipakai model lain",
  onu_devices_model_id_ont_models_id_fk: "Model ONT masih dipakai perangkat ONT atau tidak ditemukan",
  onu_devices_qc_staff_id_staff_id_fk: "Pegawai QC tidak ditemukan",
  cash_accounts_name_unique: "Nama akun kas sudah dipakai",
  cash_categories_name_unique: "Nama kategori sudah dipakai",
  cash_transactions_reversalOfId_unique: "Transaksi ini sudah dikoreksi",
  cash_transactions_account_id_cash_accounts_id_fk: "Akun kas sudah punya transaksi; nonaktifkan saja",
  payments_cash_account_id_cash_accounts_id_fk: "Akun kas sudah dipakai di pembayaran; nonaktifkan saja",
  cash_transactions_staff_id_staff_id_fk: "Pegawai tidak ditemukan",
  cash_transactions_customer_id_customers_id_fk: "Pelanggan tidak ditemukan",
  commissions_staff_id_staff_id_fk: "Pegawai tidak ditemukan",
  commissions_customer_id_customers_id_fk: "Pelanggan tidak ditemukan",
  commissions_work_order_id_work_orders_id_fk: "Work order tidak ditemukan",
  cash_transactions_amount_positive: "Nominal harus lebih dari 0",
  payments_code_unique: "Nomor kuitansi bentrok, coba simpan lagi",
  hotspot_profiles_router_name_unique: "Nama profil hotspot ini sudah dipakai di router tersebut",
  hotspot_profiles_price_range: "Harga voucher tidak valid",
  voucher_batches_code_unique: "Kode batch bentrok, coba buat lagi",
  hotspot_sales_idempotencyKey_unique: "Penjualan ini sudah tercatat (Idempotency-Key sama)",
  vouchers_code_hash_unique: "Kode voucher bentrok dengan voucher lain, coba buat lagi",
  hotspot_profiles_router_id_network_devices_id_fk: "Router tidak ditemukan",
  payments_idempotencyKey_unique: "Pembayaran ini sudah tercatat (Idempotency-Key sama)",
  payments_subscription_id_subscriptions_id_fk: "Layanan masih punya riwayat pembayaran atau tidak ditemukan",
  payments_customer_id_customers_id_fk: "Pelanggan masih punya riwayat pembayaran atau tidak ditemukan",
};

export function errorHandler(err: Error, c: Context) {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message || "Permintaan ditolak" }, err.status);
  }
  if (err instanceof ZodError) {
    return c.json({ error: "Data tidak valid", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }, 400);
  }
  const pg = pgError(err);
  if (pg?.code) {
    const friendly = pg.constraint ? CONSTRAINT_MESSAGES[pg.constraint] : undefined;
    switch (pg.code) {
      case "23505":
        return c.json({ error: friendly ?? "Data sudah ada (duplikat)", constraint: pg.constraint }, 409);
      case "23001": // ON DELETE RESTRICT (bukan NO ACTION) memakai kode restrict_violation
      case "23503":
      case "23001": // restrict_violation (FK ON DELETE RESTRICT)
        return c.json({ error: friendly ?? "Data masih dipakai atau referensi tidak ditemukan", constraint: pg.constraint }, 409);
      case "23514":
        return c.json({ error: friendly ?? "Nilai di luar batas yang diizinkan", constraint: pg.constraint }, 400);
      case "22P02":
        return c.json({ error: "Format ID/nilai tidak valid" }, 400);
    }
  }
  const requestId = (c.get("requestId") as string | undefined) ?? null;
  console.error(formatErrorForLog(`[500] ${requestId ? `[req ${requestId}]` : "[req -]"} ${c.req.method} ${c.req.path}`, err));
  // ID ikut dikirim supaya pengguna bisa melaporkannya dan log servernya mudah dicari
  return c.json({ error: "Terjadi kesalahan pada server", requestId }, 500);
}

/** Pesan singkat untuk sebuah error (dipakai pencatatan riwayat, mis. validasi work order yang gagal). */
export function describeError(err: unknown): string {
  if (err instanceof HTTPException) return err.message || "Permintaan ditolak";
  const pg = pgError(err);
  if (pg?.code) {
    const friendly = pg.constraint ? CONSTRAINT_MESSAGES[pg.constraint] : undefined;
    if (friendly) return friendly;
    if (pg.code === "23505") return "Data sudah ada (duplikat)";
    if (pg.code === "23503" || pg.code === "23001") return "Data masih dipakai atau referensi tidak ditemukan";
    if (pg.code === "23514") return "Nilai di luar batas yang diizinkan";
  }
  return "Terjadi kesalahan pada server";
}
