/** Tipe respons API Keuangan (/api/finance). Dipisah dari lib/types.ts supaya modul ini mandiri. */
import type {
  AdvanceStatus,
  CashAccountType,
  CashDirection,
  CashTxLock,
  CategoryDirection,
  CommissionStatus,
  CommissionType,
  RepaymentMethod,
} from "@omvi/core";

export interface CashAccount {
  id: string;
  name: string;
  type: CashAccountType;
  accountNumber: string | null;
  holderName: string | null;
  openingBalance: number;
  active: boolean;
  balance: number;
  txCount: number;
}

export interface CashCategory {
  id: string;
  name: string;
  direction: CategoryDirection;
  system: boolean;
  systemKey: string | null;
  excludeFromPnl: boolean;
  active: boolean;
  txCount: number;
  /** false = hanya diisi otomatis oleh modul lain (tidak muncul di form entri manual). */
  manualEntry: boolean;
}

export interface LedgerRow {
  id: string;
  accountId: string;
  accountName: string;
  direction: CashDirection;
  amount: number;
  txDate: string;
  categoryId: string | null;
  categoryName: string | null;
  categorySystemKey: string | null;
  description: string;
  counterparty: string | null;
  picLabel: string | null;
  transferGroupId: string | null;
  refType: string | null;
  refId: string | null;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  staffId: string | null;
  staffName: string | null;
  needsReview: boolean;
  reversalOfId: string | null;
  reversedById: string | null;
  transferPeerAccountName: string | null;
  attachmentCount: number;
  createdAt: string;
  createdByName: string | null;
  runningBalance: number;
  lock: CashTxLock;
}

export interface LedgerList {
  rows: LedgerRow[];
  total: number;
  totalIn: number;
  totalOut: number;
  page: number;
  pageSize: number;
  openingBalance: number;
  closingBalance: number;
}

export interface LedgerDetail extends LedgerRow {
  link: { type: string; label: string; customerId?: string | null } | null;
  original: LedgerRow | null;
  reversal: LedgerRow | null;
}

export interface LedgerFilters {
  accountId?: string;
  from?: string;
  to?: string;
  categoryId?: string;
  direction?: CashDirection;
  needsReview?: "0" | "1";
  q?: string;
  sort?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export interface FinanceSummary {
  period: { from: string; to: string };
  accounts: (CashAccount & { monthIn: number; monthOut: number })[];
  totals: { balance: number; monthIn: number; monthOut: number };
  needsReviewCount: number;
  commissionsDue: { count: number; total: number } | null;
  advancesOpen: { count: number; total: number } | null;
}

export interface TransferRow {
  transferGroupId: string;
  outId: string;
  txDate: string;
  amount: number;
  description: string;
  counterparty: string | null;
  fromAccountId: string;
  fromAccountName: string;
  toAccountId: string | null;
  toAccountName: string | null;
  reversalOfId: string | null;
  reversedById: string | null;
  createdAt: string;
}

export interface TransferList {
  rows: TransferRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CommissionRow {
  id: string;
  type: CommissionType;
  status: CommissionStatus;
  amount: number;
  deductedAmount: number;
  staffId: string | null;
  staffName: string | null;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  workOrderId: string | null;
  workOrderCode: string | null;
  payoutId: string | null;
  paidDate: string | null;
  paidTransactionId: string | null;
  paidAccountName: string | null;
  notes: string | null;
  cancelReason: string | null;
  createdAt: string;
}

export interface CommissionList {
  rows: CommissionRow[];
  total: number;
  totalAmount: number;
  page: number;
  pageSize: number;
}

export interface CommissionDue {
  staffId: string | null;
  staffName: string | null;
  customerId: string | null;
  customerName: string | null;
  count: number;
  total: number;
  advanceOutstanding: number;
}

export interface CommissionPayResult {
  payoutId: string;
  total: number;
  deducted: number;
  paid: number;
}

export interface AdvanceRow {
  id: string;
  staffId: string;
  staffName: string;
  amount: number;
  advanceDate: string;
  description: string;
  status: AdvanceStatus;
  accountName: string | null;
  repaid: number;
  outstanding: number;
  createdAt: string;
}

export interface AdvanceList {
  rows: AdvanceRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdvanceOutstanding {
  staffId: string;
  staffName: string;
  count: number;
  amount: number;
  outstanding: number;
}

export interface AdvanceRepayment {
  id: string;
  amount: number;
  repaymentDate: string;
  method: RepaymentMethod;
  cashTransactionId: string | null;
  accountName: string | null;
  commissionId: string | null;
  commissionType: CommissionType | null;
  payoutId: string | null;
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface AdvanceDetail extends AdvanceRow {
  cancelReason: string | null;
  cashTransactionId: string | null;
  repayments: AdvanceRepayment[];
}

// Laporan
export interface ReportPeriod {
  from: string;
  to: string;
}

export interface CashFlowReport {
  period: ReportPeriod;
  byCategory: { categoryId: string | null; categoryName: string; systemKey: string | null; in: number; out: number; net: number }[];
  byAccount: { accountId: string; name: string; type: CashAccountType; active: boolean; opening: number; in: number; out: number; closing: number }[];
  totals: { opening: number; in: number; out: number; closing: number };
}

export interface PnlLine {
  categoryId: string | null;
  name: string;
  systemKey: string | null;
  amount: number;
  deduction?: number;
}

export interface ProfitLossReport {
  period: ReportPeriod;
  customerPayments: number;
  income: PnlLine[];
  expenses: PnlLine[];
  totalIncome: number;
  totalExpense: number;
  netProfit: number;
}

export interface StatementReport {
  period: ReportPeriod;
  account: { id: string; name: string; type: CashAccountType; accountNumber: string | null; holderName: string | null };
  openingBalance: number;
  totalIn: number;
  totalOut: number;
  closingBalance: number;
  truncated: boolean;
  rows: LedgerRow[];
}

export interface CashierDepositReport {
  period: ReportPeriod;
  rows: { staffId: string | null; name: string; payments: number; collected: number; posted: number; deposited: number; outstanding: number }[];
  totals: { collected: number; posted: number; deposited: number; outstanding: number };
}
