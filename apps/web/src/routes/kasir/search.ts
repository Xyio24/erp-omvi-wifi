/**
 * Parameter URL halaman kasir. Dipisah dari halaman (yang dimuat terpisah/lazy) supaya router
 * tidak ikut memuat komponen kasir.
 */
import { isLocalDate } from "@omvi/core";
import type { PaymentMethod } from "../../lib/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : undefined);
const date = (v: unknown) => (typeof v === "string" && isLocalDate(v) ? v : undefined);

/** /kasir?customer=<uuid>&subscription=<uuid> (tombol "Bayar" dari profil pelanggan). */
export interface CashierSearch {
  customer?: string;
  subscription?: string;
}

export function parseCashierSearch(s: Record<string, unknown>): CashierSearch {
  return { customer: uuid(s.customer), subscription: uuid(s.subscription) };
}

/** /kasir/riwayat: filter riwayat pembayaran. */
export interface PaymentHistorySearch {
  from?: string;
  to?: string;
  method?: PaymentMethod;
  cashier?: string;
  account?: string;
  status?: "valid" | "void";
  q?: string;
  page?: number;
}

const METHODS: readonly PaymentMethod[] = ["cash", "transfer", "gateway"];

export function parsePaymentHistorySearch(s: Record<string, unknown>): PaymentHistorySearch {
  const page = Number(s.page);
  const q = typeof s.q === "string" && s.q.trim() ? s.q.trim().slice(0, 80) : undefined;
  return {
    from: date(s.from),
    to: date(s.to),
    method: METHODS.find((m) => m === s.method),
    cashier: uuid(s.cashier),
    account: uuid(s.account),
    status: s.status === "valid" || s.status === "void" ? s.status : undefined,
    q,
    page: Number.isInteger(page) && page > 1 ? page : undefined,
  };
}

/** /kasir/setoran?date=YYYY-MM-DD */
export function parseRecapSearch(s: Record<string, unknown>): { date?: string } {
  return { date: date(s.date) };
}

export type ReceiptLayout = "a5" | "58mm";

/** /kuitansi/:id?layout=a5|58mm&print=1 */
export function parseReceiptSearch(s: Record<string, unknown>): { layout?: ReceiptLayout; print?: boolean } {
  return {
    layout: s.layout === "a5" || s.layout === "58mm" ? s.layout : undefined,
    print: s.print === "1" || s.print === 1 || s.print === true ? true : undefined,
  };
}
