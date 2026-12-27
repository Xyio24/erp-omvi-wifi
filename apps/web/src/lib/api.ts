export interface ApiIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: ApiIssue[] = [],
    /** Kode galat stabil dari server (mis. "lock_closed" pada menu Impor Data); undefined bila server tidak mengirimnya. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Pesan lengkap untuk toast: error utama + detail validasi. */
  get detail(): string {
    if (!this.issues.length) return this.message;
    return `${this.message}: ${this.issues.map((i) => (i.path ? `${i.path} – ${i.message}` : i.message)).join("; ")}`;
  }
}

/** 403: pengguna login tetapi rolenya tidak boleh membuka data ini (mis. membuka URL halaman yang tidak ada di menunya). */
export const isForbidden = (e: unknown) => e instanceof ApiError && e.status === 403;

export const isUnauthorized = (e: unknown) => e instanceof ApiError && e.status === 401;

/**
 * Kebijakan ulang bawaan query: galat 4xx (tidak punya akses, tidak ditemukan, input salah) tidak akan
 * berubah bila diulang, jadi langsung ditampilkan; hanya gangguan jaringan/5xx yang dicoba ulang (2 kali).
 */
export function shouldRetryQuery(failureCount: number, e: Error): boolean {
  if (e instanceof ApiError && e.status >= 400 && e.status < 500) return false;
  return failureCount < 2;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export async function api<T>(
  path: string,
  init: { method?: Method; body?: unknown; signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<T> {
  // FormData (unggah berkas): biarkan browser mengisi Content-Type multipart beserta boundary-nya
  const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
  const headers = { ...(init.body === undefined || isForm ? {} : { "content-type": "application/json" }), ...init.headers };
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    credentials: "include",
    headers: Object.keys(headers).length ? headers : undefined,
    body: init.body === undefined ? undefined : isForm ? (init.body as FormData) : JSON.stringify(init.body),
    signal: init.signal,
  });
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string; issues?: ApiIssue[]; code?: unknown };
    throw new ApiError(d.error ?? d.message ?? `Gagal (HTTP ${res.status})`, res.status, d.issues, typeof d.code === "string" ? d.code : undefined);
  }
  return data as T;
}

/** Pesan untuk kegagalan jaringan: fetch melempar TypeError berbahasa Inggris ("Failed to fetch") yang tak boleh sampai ke layar. */
export const NETWORK_ERROR_MESSAGE = "Tidak dapat menghubungi server. Periksa koneksi internet lalu coba lagi.";

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.detail;
  if (e instanceof TypeError) return NETWORK_ERROR_MESSAGE;
  if (e instanceof Error) return e.message;
  return "Terjadi kesalahan";
}
