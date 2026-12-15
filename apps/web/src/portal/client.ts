/**
 * Klien API portal pelanggan (/api/portal/*). Sesi ada di cookie HttpOnly (tidak terbaca JavaScript);
 * semua permintaan same-origin dan membawa cookie itu. Tanpa pustaka tambahan (paket kecil).
 */
import { NETWORK_ERROR_TEXT, type PaymentInstructions, type PublicBill } from "../public/client";

/** Dikirim bila API menjawab 404 "Tidak ditemukan" (portal dinonaktifkan): halaman portal tampil sebagai 404. */
export const PORTAL_DISABLED_EVENT = "omvi:portal-disabled";

export class PortalApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: { method?: "GET" | "POST" | "DELETE"; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/portal${path}`, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }).catch(() => {
    throw new PortalApiError(NETWORK_ERROR_TEXT, 0);
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; issues?: { message: string }[] };
    if (res.status === 404 && d.error === "Tidak ditemukan") window.dispatchEvent(new Event(PORTAL_DISABLED_EVENT));
    throw new PortalApiError(d.issues?.[0]?.message ?? d.error ?? "Terjadi gangguan. Coba lagi nanti.", res.status);
  }
  return data as T;
}

export interface PortalConfig {
  company: { name: string };
  otpAvailable: boolean;
  whatsappUrl: string | null;
}

export interface PortalService {
  id: string;
  status: string;
  statusLabel: string;
  isFasum: boolean;
  packageName: string;
  speedMbps: number | null;
  dueDate: string | null;
  dueText: string | null;
  bill: PublicBill;
}

export interface GatewayPublic {
  enabled: boolean;
  channels: string[];
  banks: { code: string; name: string }[];
}

export interface PortalHome {
  customer: { code: string; name: string };
  company: { name: string; phone: string | null };
  services: PortalService[];
  payment: PaymentInstructions;
  gateway: GatewayPublic;
  features: { ticket: boolean; wifi: boolean };
  whatsappUrl: string | null;
  today: string;
}

export interface PortalPayment {
  id: string;
  code: string;
  amount: number;
  method: string;
  methodLabel: string;
  paidAt: string;
  periods: number;
  periodStart: string | null;
  periodEnd: string | null;
  packageName: string | null;
}

export interface PortalReceipt {
  code: string;
  amount: number;
  methodLabel: string;
  paidAt: string;
  periods: number;
  periodStart: string | null;
  periodEnd: string | null;
  proofDate: string | null;
  customerCode: string;
  customerName: string;
  packageName: string | null;
  speedMbps: number | null;
  company: { name: string; phone: string | null };
}

export interface PortalTicket {
  id: string;
  code: string;
  category: string;
  categoryLabel: string;
  subject: string;
  status: string;
  statusLabel: string;
  active: boolean;
  subscriptionId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface PortalTicketEvent {
  id: number;
  at: string;
  kind: "created" | "comment" | "status";
  by: "customer" | "staff" | "system";
  text: string;
}

export interface PortalTicketDetail extends PortalTicket {
  description: string | null;
  timeline: PortalTicketEvent[];
}

export interface PortalWifiRun {
  id: string;
  subscriptionId: string | null;
  requestedAt: string;
  finishedAt: string | null;
  ssid: string | null;
  passwordChanged: boolean;
  state: "pending" | "applied" | "recorded" | "failed";
  label: string;
}

export interface PortalProfile {
  code: string;
  name: string;
  address: string | null;
  phoneMasked: string | null;
  services: { id: string; packageName: string; speedMbps: number | null; statusLabel: string }[];
  whatsappUrl: string | null;
}

export interface GatewayCheckout {
  checkoutId: string;
  provider: string;
  channel: "qris" | "va";
  amount: number;
  expiresAt: string;
  qrString?: string;
  vaNumber?: string;
  bankCode?: string;
  payUrl?: string;
}

export const portalApi = {
  config: () => call<PortalConfig>("/config"),
  requestOtp: (customerCode: string) => call<{ ok: true; message: string }>("/otp/request", { method: "POST", body: { customerCode } }),
  verifyOtp: (customerCode: string, code: string) => call<{ ok: true }>("/otp/verify", { method: "POST", body: { customerCode, code } }),
  consumeLink: (token: string) => call<{ ok: true }>("/link/consume", { method: "POST", body: { token } }),
  logout: () => call<{ ok: true }>("/logout", { method: "POST" }),
  logoutAll: () => call<{ ok: true; revoked: number }>("/logout-all", { method: "POST" }),
  home: () => call<PortalHome>("/home"),
  profile: () => call<PortalProfile>("/profile"),
  payments: () => call<{ items: PortalPayment[] }>("/payments"),
  receipt: (id: string) => call<PortalReceipt>(`/payments/${id}/receipt`),
  checkout: (body: { subscriptionId: string; periods: number; channel: "qris" | "va"; bankCode?: string }) =>
    call<GatewayCheckout>("/checkout", { method: "POST", body }),
  tickets: () => call<{ items: PortalTicket[] }>("/tickets"),
  ticket: (id: string) => call<PortalTicketDetail>(`/tickets/${id}`),
  report: (body: { subscriptionId: string; category: string; description: string }) =>
    call<{ deduped: boolean; ticketId: string }>("/tickets", { method: "POST", body }),
  comment: (id: string, body: string) => call<{ ok: true }>(`/tickets/${id}/comments`, { method: "POST", body: { body } }),
  wifiRuns: () => call<{ items: PortalWifiRun[] }>("/wifi"),
  changeWifi: (body: { subscriptionId: string; ssid?: string; password?: string }) => call<PortalWifiRun>("/wifi", { method: "POST", body }),
};
