/**
 * Akun kas dari label di sheet lama: "Tunai" -> Kas Tunai, "BRI" / "Rek BRI" / "Rekening BRI" -> Rekening BRI,
 * "DANA" -> DANA (e-wallet). Fungsi murni; akun dibuat di database oleh apply bila belum ada.
 */

export type AccountType = "cash" | "bank" | "ewallet";

export interface AccountRef {
  name: string;
  type: AccountType;
}

/** Akun kas tunai (sama dengan seed). */
export const CASH_ACCOUNT: AccountRef = { name: "Kas Tunai", type: "cash" };

const BANKS = new Set([
  "BRI", "BCA", "BNI", "BSI", "BTN", "BJB", "BPD", "BTPN", "CIMB", "MANDIRI", "PERMATA", "DANAMON", "MEGA", "OCBC", "PANIN", "JAGO", "SEABANK", "MUAMALAT",
]);
const EWALLETS: Record<string, string> = {
  dana: "DANA",
  ovo: "OVO",
  gopay: "GoPay",
  shopeepay: "ShopeePay",
  spay: "ShopeePay",
  linkaja: "LinkAja",
};

/** Akun dari label; null bila label kosong atau tidak dikenali. */
export function accountFromLabel(label: string | null | undefined): AccountRef | null {
  const s = (label ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  if (/^(kas|tunai|cash)\b/.test(s) || /\btunai\b/.test(s)) return CASH_ACCOUNT;
  const rest = s.replace(/^(rek(ening)?|bank|akun|acc(ount)?)\.?\s*/, "").replace(/\s+/g, "");
  const wallet = EWALLETS[rest];
  if (wallet) return { name: wallet, type: "ewallet" };
  const bank = rest.toUpperCase();
  if (BANKS.has(bank)) return { name: `Rekening ${bank}`, type: "bank" };
  return null;
}

/** Metode pembayaran dari jenis akun. */
export function methodOf(account: AccountRef): "cash" | "transfer" {
  return account.type === "cash" ? "cash" : "transfer";
}
