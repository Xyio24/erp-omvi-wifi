/** Klien API halaman publik: tanpa cookie/sesi, tanpa pustaka tambahan. */
export interface PublicBill {
  packageName: string;
  amountDue: number;
  price: number;
  dueDate: string | null;
  daysOverdue: number;
  daysLeft: number;
  isolated: boolean;
  state: "paid" | "due_soon" | "overdue" | "fasum" | "unknown";
}

export interface PaymentInstructions {
  bankAccounts: { bank: string; number: string; holder: string }[];
  ewallets: { name: string; number: string; holder: string }[];
  note: string;
}

export interface PublicBillingData {
  company: { name: string; phone: string | null };
  payment: PaymentInstructions;
  whatsappUrl: string | null;
  /** Tautan "Bayar online" (portal pelanggan) bila portal & payment gateway aktif; null = hanya cara bayar manual. */
  onlinePayUrl: string | null;
  customer: { name: string; code: string } | null;
  services: PublicBill[];
  today: string;
  recognized?: boolean;
}

export class PublicApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Pesan untuk kegagalan jaringan (fetch melempar TypeError berbahasa Inggris). */
export const NETWORK_ERROR_TEXT = "Tidak dapat terhubung ke server. Periksa koneksi internet Anda lalu coba lagi.";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/public${path}`, { credentials: "omit", ...init }).catch(() => {
    throw new PublicApiError(NETWORK_ERROR_TEXT, 0);
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; issues?: { message: string }[] };
    throw new PublicApiError(d.issues?.[0]?.message ?? d.error ?? "Terjadi gangguan. Coba lagi nanti.", res.status);
  }
  return data as T;
}

export const fetchIsolir = () => call<PublicBillingData>("/isolir");

export const fetchBill = (customerCode: string, phoneLast4: string) =>
  call<PublicBillingData>("/cek-tagihan", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ customerCode, phoneLast4 }),
  });
