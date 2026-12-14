/** Halaman tujuan setelah login (murni). */

export interface LandingInput {
  roles: readonly string[];
  /** Layar sempit / layar sentuh (HP). */
  isPhone: boolean;
  /** Tujuan eksplisit dari ?redirect=. */
  redirectTo?: string | null;
}

const ADMIN_ROLES = ["owner", "super_admin", "admin", "kasir", "noc", "sales"];

/** Teknisi murni (tanpa peran kantor) di HP masuk ke PWA /teknisi; selain itu dashboard atau tujuan eksplisit. */
export function landingPath({ roles, isPhone, redirectTo }: LandingInput): string {
  if (redirectTo && redirectTo.startsWith("/") && !redirectTo.startsWith("//")) return redirectTo;
  const technicianOnly = roles.includes("teknisi") && !roles.some((r) => ADMIN_ROLES.includes(r));
  return technicianOnly && isPhone ? "/teknisi" : "/";
}
