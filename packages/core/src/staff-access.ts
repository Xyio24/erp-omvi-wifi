/**
 * Siapa boleh mengubah akun pegawai berperan owner / super admin (murni; dipakai API dan tampilan web).
 *
 * Keputusan owner #133: data akun owner (nama, telepon, catatan, role, status, password) hanya bisa diubah
 * owner sendiri; akun super admin hanya oleh owner atau super admin. Admin tidak boleh mengubah apa pun pada
 * akun-akun itu (mencegah eskalasi hak akses lewat reset password atau penguncian owner).
 */

/** Akun yang dilindungi (null = tidak ada yang menghalangi). */
export type StaffAccountBlock = "owner" | "super_admin" | null;

export function staffAccountEditBlock(actorRoles: readonly string[], targetRoles: readonly string[]): StaffAccountBlock {
  if (actorRoles.includes("owner")) return null;
  if (targetRoles.includes("owner")) return "owner";
  if (targetRoles.includes("super_admin") && !actorRoles.includes("super_admin")) return "super_admin";
  return null;
}

export function canEditStaffAccount(actorRoles: readonly string[], targetRoles: readonly string[]): boolean {
  return staffAccountEditBlock(actorRoles, targetRoles) === null;
}

export const STAFF_ACCOUNT_BLOCK_MESSAGES: Record<Exclude<StaffAccountBlock, null>, string> = {
  owner: "Data akun owner hanya bisa diubah oleh owner sendiri",
  super_admin: "Data akun super admin hanya bisa diubah oleh owner atau super admin",
};
