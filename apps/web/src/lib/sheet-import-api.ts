/**
 * Klien API menu Impor Data (kontrak lengkap di @omvi/core: SHEET_IMPORT_API_BASE, ImportState, RunView).
 * Web tidak membaca berkas .xlsx sendiri: berkas dikirim apa adanya ke server, yang membacanya di proses terpisah.
 * Tidak ada cache persisten untuk hasil: query hanya di memori dan dibuang saat halaman ditutup (kunci "sheet-import").
 */
import { queryOptions } from "@tanstack/react-query";
import { SHEET_IMPORT_API_BASE, type ApplyRequest, type ImportState, type LockRequest, type LockState, type RunView, type SimulateRequest, type UploadResponse } from "@omvi/core";
import { api } from "./api";

/** `api()` menambahkan awalan "/api" sendiri. */
const BASE = SHEET_IMPORT_API_BASE.replace(/^\/api/, "");

/** Awalan kunci query: dibuang seluruhnya (removeQueries) saat halaman ditutup dan saat keluar akun. */
export const SHEET_IMPORT_QUERY_KEY = ["sheet-import"] as const;

export const importStateQuery = queryOptions({
  queryKey: [...SHEET_IMPORT_QUERY_KEY, "state"],
  queryFn: ({ signal }) => api<ImportState>(`${BASE}/state`, { signal }),
  // Berkas dan hasil hidup di memori server: tampilan selalu diminta ulang, dan dibuang cepat saat halaman ditutup
  staleTime: 0,
  gcTime: 30_000,
  retry: false,
});

export const uploadImportFile = (file: File): Promise<UploadResponse> => {
  const form = new FormData();
  form.append("file", file, file.name);
  return api<UploadResponse>(`${BASE}/files`, { method: "POST", body: form });
};

export const deleteImportFile = (id: string): Promise<ImportState> => api<ImportState>(`${BASE}/files/${encodeURIComponent(id)}`, { method: "DELETE" });
export const deleteImportSession = (): Promise<ImportState> => api<ImportState>(`${BASE}/session`, { method: "DELETE" });
export const extendImportSession = (): Promise<ImportState> => api<ImportState>(`${BASE}/session/extend`, { method: "POST", body: {} });
export const simulateImport = (body: SimulateRequest): Promise<RunView> => api<RunView>(`${BASE}/simulate`, { method: "POST", body });
export const applyImport = (body: ApplyRequest): Promise<RunView> => api<RunView>(`${BASE}/apply`, { method: "POST", body });
export const setImportLock = (applyEnabled: boolean): Promise<LockState> => api<LockState>(`${BASE}/lock`, { method: "PUT", body: { applyEnabled } satisfies LockRequest });

/** Alamat unduhan laporan markdown (tautan `<a download>` biasa: server menjawab sebagai lampiran). */
export const importReportHref = (runId: string): string => `${SHEET_IMPORT_API_BASE}/runs/${encodeURIComponent(runId)}/report`;
