import type { WahaConfig } from "./client";

export const DEFAULT_WAHA_TIMEOUT_MS = 20_000;

export type WahaConfigResult = { configured: true; config: WahaConfig } | { configured: false; reason: string };

/**
 * Konfigurasi WAHA dari environment: WAHA_URL, WAHA_API_KEY, WAHA_SESSION (default "default"),
 * WAHA_TIMEOUT_MS (opsional). Tanpa URL atau API key, WAHA dianggap belum dikonfigurasi dan
 * pesan otomatis ditahan.
 */
export function wahaConfigFromEnv(env: Record<string, string | undefined> = process.env): WahaConfigResult {
  const url = env.WAHA_URL?.trim();
  const apiKey = env.WAHA_API_KEY?.trim();
  if (!url && !apiKey) return { configured: false, reason: "WAHA_URL dan WAHA_API_KEY belum diisi" };
  if (!url) return { configured: false, reason: "WAHA_URL belum diisi" };
  if (!apiKey) return { configured: false, reason: "WAHA_API_KEY belum diisi" };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { configured: false, reason: "WAHA_URL bukan URL yang valid" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { configured: false, reason: "WAHA_URL harus diawali http:// atau https://" };
  if (parsed.username || parsed.password) return { configured: false, reason: "WAHA_URL tidak boleh memuat username/password" };

  const timeout = Number(env.WAHA_TIMEOUT_MS);
  return {
    configured: true,
    config: {
      baseUrl: parsed.origin + parsed.pathname.replace(/\/+$/, ""),
      apiKey,
      session: env.WAHA_SESSION?.trim() || "default",
      timeoutMs: Number.isFinite(timeout) && timeout >= 1000 && timeout <= 120_000 ? timeout : DEFAULT_WAHA_TIMEOUT_MS,
    },
  };
}
