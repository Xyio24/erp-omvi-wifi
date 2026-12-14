/**
 * Konfigurasi WhatsApp (WAHA) untuk API. Dibaca dari environment setiap kali dipakai, sehingga
 * tes bisa mengarahkan klien ke WAHA palsu lokal. Alamat & API key WAHA hanya dari env server,
 * tidak pernah dari input pengguna (tidak ada SSRF), dan tidak pernah dikirim ke browser.
 */
import { createWahaClient, wahaConfigFromEnv, type WahaClient } from "@omvi/waha";

/** Batas waktu panggilan WAHA dari API (cek status, daftar grup): halaman tidak boleh menggantung. */
const API_WAHA_TIMEOUT_MS = 5000;
/** Kunci HMAC webhook minimal sepanjang ini supaya tidak mudah ditebak. */
export const MIN_WEBHOOK_KEY_LENGTH = 16;

export type WahaAccess = { configured: true; client: WahaClient } | { configured: false; reason: string };

export function wahaAccess(): WahaAccess {
  const cfg = wahaConfigFromEnv(process.env);
  if (!cfg.configured) return { configured: false, reason: cfg.reason };
  return { configured: true, client: createWahaClient({ ...cfg.config, timeoutMs: Math.min(cfg.config.timeoutMs, API_WAHA_TIMEOUT_MS) }) };
}

/** Status konfigurasi WAHA tanpa membuat klien (untuk status awal pesan baru). */
export function wahaConfigured(): { configured: boolean; reason?: string } {
  const cfg = wahaConfigFromEnv(process.env);
  return cfg.configured ? { configured: true } : { configured: false, reason: cfg.reason };
}

/** Kunci HMAC webhook WAHA (env WAHA_WEBHOOK_HMAC_KEY); null bila kosong atau terlalu pendek. */
export function webhookHmacKey(): string | null {
  const key = process.env.WAHA_WEBHOOK_HMAC_KEY?.trim();
  return key && key.length >= MIN_WEBHOOK_KEY_LENGTH ? key : null;
}
