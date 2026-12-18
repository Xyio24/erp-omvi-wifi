/** Pencarian di daftar Pegawai & Akses. Murni (diuji). */
import { ROLE_LABELS, type StaffMember } from "../lib/types";

/** Cocokkan pencarian ke nama, email, nomor WhatsApp, atau nama role. */
export function staffMatches(s: Pick<StaffMember, "name" | "email" | "phone" | "roles">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [s.name, s.email ?? "", s.phone ?? "", ...s.roles.map((r) => ROLE_LABELS[r])].join(" ").toLowerCase();
  return hay.includes(q);
}
