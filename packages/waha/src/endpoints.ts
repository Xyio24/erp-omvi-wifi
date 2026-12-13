/**
 * Semua path endpoint WAHA di satu tempat. Bila versi WAHA mengubah path atau parameter,
 * cukup sesuaikan file ini (klien, worker, dan WAHA palsu untuk tes ikut berubah).
 *
 * Referensi: https://waha.devlike.pro/docs/how-to/send-messages/ , /sessions/ , /groups/
 */
export const WAHA_ENDPOINTS = {
  /** POST { session, chatId, text, linkPreview } -> objek pesan yang terkirim. */
  sendText: () => "/api/sendText",
  /** GET -> { name, status, me: { id, pushName }, engine: { engine } }. */
  session: (session: string) => `/api/sessions/${encodeURIComponent(session)}`,
  /** GET -> daftar grup (bentuk respons bergantung engine: array atau objek per ID). */
  groups: (session: string) => `/api/${encodeURIComponent(session)}/groups`,
} as const;

/** Header API key WAHA (env WAHA_API_KEY). */
export const WAHA_API_KEY_HEADER = "x-api-key";
