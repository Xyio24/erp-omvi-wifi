/**
 * Hak akses data pelanggan (keputusan owner 14 Des 2026). Dipakai bersama oleh API (middleware &
 * penyaringan payload) dan web (navigasi & tombol), supaya kedua sisi tidak bisa berbeda.
 *
 * - Baca daftar, profil, dan identitas di layer peta: admin, kasir, noc, teknisi, sales
 *   (owner & super_admin selalu boleh). Sales tidak pernah boleh menulis.
 * - Tulis data pelanggan/layanan: admin (owner & super_admin selalu boleh).
 * - NIK dan isi foto KTP: admin, kasir (owner & super_admin selalu boleh); teknisi, noc, sales tidak.
 * - Password PPPoE: dibuat sistem, hanya owner/super_admin/noc yang boleh membukanya (tercatat di audit).
 * - Tunda isolir: admin & kasir.
 */

/** Role pegawai (sama dengan enum staff_role di database). */
export type StaffRoleKey = "owner" | "super_admin" | "admin" | "kasir" | "noc" | "teknisi" | "sales";

/** Role yang selalu lolos setiap pemeriksaan role. */
export const ALWAYS_ALLOWED_ROLES: readonly StaffRoleKey[] = ["owner", "super_admin"];

/** Role (di luar owner/super_admin) yang boleh MEMBACA data pelanggan, termasuk identitas di peta. */
export const CUSTOMER_READ_ROLES: readonly StaffRoleKey[] = ["admin", "kasir", "noc", "teknisi", "sales"];
/** Role yang boleh mengubah data pelanggan & layanan. */
export const CUSTOMER_WRITE_ROLES: readonly StaffRoleKey[] = ["admin"];
/** Role yang boleh melihat NIK (dan, lewat aturan lampiran, isi foto KTP). */
export const NIK_VIEW_ROLES: readonly StaffRoleKey[] = ["admin", "kasir"];
/** Role yang boleh membuka password PPPoE (tiap pembukaan dicatat di audit). */
export const PPPOE_REVEAL_ROLES: readonly StaffRoleKey[] = ["noc"];
/** Role yang boleh membuat ulang password PPPoE. */
export const PPPOE_REGENERATE_ROLES: readonly StaffRoleKey[] = ["admin"];
/** Role yang boleh menunda / membatalkan tunda isolir. */
export const ISOLATION_DEFER_ROLES: readonly StaffRoleKey[] = ["admin", "kasir"];
/** Role yang melihat data keuangan & riwayat internal di profil pelanggan (sales tidak). */
export const CUSTOMER_FINANCE_VIEW_ROLES: readonly StaffRoleKey[] = ["admin", "kasir", "noc", "teknisi"];

function hasAny(userRoles: readonly string[], allowed: readonly string[]): boolean {
  return userRoles.some((r) => (ALWAYS_ALLOWED_ROLES as readonly string[]).includes(r) || allowed.includes(r));
}

export const canReadCustomers = (roles: readonly string[]) => hasAny(roles, CUSTOMER_READ_ROLES);
export const canWriteCustomers = (roles: readonly string[]) => hasAny(roles, CUSTOMER_WRITE_ROLES);
export const canViewNik = (roles: readonly string[]) => hasAny(roles, NIK_VIEW_ROLES);
export const canRevealPppoePassword = (roles: readonly string[]) => hasAny(roles, PPPOE_REVEAL_ROLES);
export const canRegeneratePppoePassword = (roles: readonly string[]) => hasAny(roles, PPPOE_REGENERATE_ROLES);
export const canDeferIsolation = (roles: readonly string[]) => hasAny(roles, ISOLATION_DEFER_ROLES);
export const canViewCustomerFinance = (roles: readonly string[]) => hasAny(roles, CUSTOMER_FINANCE_VIEW_ROLES);
