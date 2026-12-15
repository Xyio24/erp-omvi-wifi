/** Tipe respons /api/payment-gateway (tulisan tangan; bentuknya mengikuti apps/api/src/routes/payment-gateway.ts). */
import type { ChargeStatus, GatewayChannel, GatewayEnvironment, GatewayPublicSettings, PaymentGatewaySettings, ReviewReason } from "@omvi/core";

export type GatewayProviderKey = "simulator" | "midtrans" | "xendit";

export interface OnlineCharge {
  id: string;
  provider: GatewayProviderKey;
  environment: GatewayEnvironment;
  externalId: string;
  subscriptionId: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  pppoeUsername: string;
  periods: number;
  baseAmount: number;
  adminFee: number;
  amount: number;
  providerFee: number;
  channel: GatewayChannel;
  bankCode: string | null;
  status: ChargeStatus;
  reviewReason: ReviewReason | null;
  qrString: string | null;
  vaNumber: string | null;
  billerCode: string | null;
  payUrl: string | null;
  expiresAt: string;
  paidAt: string | null;
  paymentId: string | null;
  paymentCode: string | null;
  requestSource: "staff" | "portal" | "system";
  failureReason: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
}

export interface OnlineChargeList {
  items: OnlineCharge[];
  total: number;
  page: number;
  pageSize: number;
  byStatus: { status: ChargeStatus; count: number; amount: number }[];
}

export interface UnknownEvent {
  id: string;
  provider: GatewayProviderKey;
  eventId: string;
  externalId: string | null;
  summary: Record<string, unknown>;
  detail: string | null;
  receivedAt: string;
}

export interface ReviewQueue {
  charges: OnlineCharge[];
  unknownEvents: UnknownEvent[];
}

export interface GatewaySummary {
  review: number;
  unknownEvents: number;
  pending: number;
}

export interface CredentialStatus {
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  updatedAt: string | null;
}

export interface GatewayConfig {
  settings: PaymentGatewaySettings;
  public: GatewayPublicSettings;
  /** Kunci "<provider>:<environment>". Hanya penanda sudah diisi, tidak pernah isinya. */
  credentials: Record<string, CredentialStatus>;
  webhookPaths: Record<string, string>;
}

export interface ReconciliationFinding {
  issue: string;
  chargeId: string | null;
  externalId: string | null;
  paymentId: string | null;
  paymentCode: string | null;
  detail: string;
}

export interface ReconciliationRun {
  id: string;
  businessDate: string;
  trigger: "schedule" | "manual";
  status: "running" | "success" | "failed";
  startedAt: string;
  finishedAt: string | null;
  summary: Record<string, number>;
  error: string | null;
  findingCount?: number;
  findings?: ReconciliationFinding[];
}

export interface CheckoutResponse {
  checkout: { checkoutId: string; reused: boolean };
  charge: OnlineCharge;
}
