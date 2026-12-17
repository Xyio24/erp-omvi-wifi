import { GatewayError, type FetchLike } from "./types";

export const REQUEST_TIMEOUT_MS = 15_000;

/** fetch bawaan yang dibaca saat dipanggil (tes boleh mengganti globalThis.fetch). */
export const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

/**
 * Panggil API provider dan kembalikan JSON. Kegagalan menjadi GatewayError dengan pesan aman:
 * kunci API dibuang dari teks, isi dipotong, dan tidak ada header yang ikut.
 */
export async function callJson(
  fetchImpl: FetchLike,
  url: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: unknown },
  secrets: readonly (string | null)[],
): Promise<{ status: number; json: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: init.method,
      headers: { accept: "application/json", ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      // Alamat API provider tetap (kode), dan header Authorization membawa kunci server: jangan ikuti pengalihan
      redirect: "error",
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    throw new GatewayError(name === "TimeoutError" || name === "AbortError" ? "Provider tidak menjawab (waktu habis)" : "Tidak dapat menghubungi provider", 0);
  }
  let json: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) json = parsed as Record<string, unknown>;
  } catch {
    // badan kosong / bukan JSON: ditangani lewat status HTTP di bawah
  }
  if (!res.ok) {
    throw new GatewayError(`Provider menolak permintaan (HTTP ${res.status})${providerMessage(json, secrets)}`, res.status);
  }
  return { status: res.status, json };
}

/** Pesan galat provider yang aman ditampilkan: " — <pesan>" atau kosong. */
export function providerMessage(json: Record<string, unknown>, secrets: readonly (string | null)[]): string {
  const raw = [json.message, json.status_message, json.error_message, json.error_code].find((v) => typeof v === "string" && v.trim() !== "");
  if (typeof raw !== "string") return "";
  let text = raw.trim().slice(0, 200);
  for (const s of secrets) if (s && s.length >= 4) text = text.split(s).join("***");
  return ` — ${text}`;
}
