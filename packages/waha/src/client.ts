/**
 * Klien HTTP WAHA. Alamat & API key hanya dari konfigurasi server (env), tidak pernah dari input
 * pengguna, jadi tidak ada SSRF. Redirect ditolak dan setiap panggilan punya batas waktu.
 */
import { WAHA_API_KEY_HEADER, WAHA_ENDPOINTS } from "./endpoints";
import { WahaError } from "./errors";

export interface WahaConfig {
  /** URL dasar WAHA, mis. http://localhost:3001 (env WAHA_URL). */
  baseUrl: string;
  /** env WAHA_API_KEY, dikirim di header X-Api-Key. */
  apiKey: string;
  /** Nama sesi WAHA (env WAHA_SESSION), biasanya "default". */
  session: string;
  /** Batas waktu per permintaan (ms). */
  timeoutMs: number;
}

export interface WahaSessionInfo {
  name: string;
  /** STOPPED | STARTING | SCAN_QR_CODE | WORKING | FAILED | ... */
  status: string;
  me: { id: string | null; pushName: string | null } | null;
  engine: string | null;
}

export interface WahaGroup {
  /** Chat ID grup, mis. "120363000000000001@g.us". */
  id: string;
  name: string;
}

export interface WahaSendResult {
  /** ID pesan dari WAHA apa adanya (mis. "true_628...@c.us_3EB0..."), null bila tidak ada di respons. */
  id: string | null;
}

export interface WahaClient {
  readonly session: string;
  sendText(chatId: string, text: string): Promise<WahaSendResult>;
  getSession(): Promise<WahaSessionInfo>;
  listGroups(): Promise<WahaGroup[]>;
}

/** Kode error koneksi yang berarti permintaan belum pernah sampai ke WAHA. */
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

function errorCode(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur && typeof cur === "object"; i++) {
    const c = cur as { code?: unknown; cause?: unknown; errors?: unknown[] };
    if (typeof c.code === "string") return c.code;
    cur = Array.isArray(c.errors) && c.errors.length ? c.errors[0] : c.cause;
  }
  return undefined;
}

function transportError(e: unknown, timeoutMs: number): WahaError {
  const name = e && typeof e === "object" ? (e as { name?: unknown }).name : undefined;
  if (name === "TimeoutError" || name === "AbortError") {
    return new WahaError("timeout", `WAHA tidak merespons dalam ${Math.round(timeoutMs / 100) / 10} detik`, undefined, { cause: e });
  }
  const code = errorCode(e);
  if (code && NOT_SENT_CODES.has(code)) return new WahaError("unreachable", `WAHA tidak bisa dihubungi (${code})`, undefined, { cause: e });
  return new WahaError("interrupted", `Koneksi ke WAHA terputus (${code ?? (e as Error)?.message ?? "tidak diketahui"})`, undefined, { cause: e });
}

function parseJson(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function httpErrorMessage(status: number, bodyText: string): string {
  if (status === 401 || status === 403) return `API key WAHA ditolak (HTTP ${status}); periksa WAHA_API_KEY`;
  const body = parseJson(bodyText);
  let detail = "";
  if (body && typeof body === "object") {
    const b = body as { message?: unknown; error?: unknown };
    const msg = Array.isArray(b.message) ? b.message.join("; ") : b.message ?? b.error;
    if (typeof msg === "string") detail = msg;
  }
  detail = detail.replace(/\s+/g, " ").trim().slice(0, 200);
  return `WAHA menolak permintaan (HTTP ${status})${detail ? `: ${detail}` : ""}`;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** ID chat dari bentuk string atau objek ber-_serialized (engine WEBJS). */
function chatIdOf(v: unknown): string | null {
  if (typeof v === "string") return v || null;
  if (v && typeof v === "object") return str((v as { _serialized?: unknown })._serialized);
  return null;
}

/** ID pesan dari respons sendText (bentuk berbeda per engine: id, id._serialized, key.id). */
export function extractSentMessageId(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const o = data as Record<string, unknown>;
  const fromId = chatIdOf(o.id) ?? (o.id && typeof o.id === "object" ? str((o.id as { id?: unknown }).id) : null);
  if (fromId) return fromId;
  if (o.key && typeof o.key === "object") {
    const k = str((o.key as { id?: unknown }).id);
    if (k) return k;
  }
  return str(o.ID);
}

function normalizeSession(data: unknown, fallbackName: string): WahaSessionInfo {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new WahaError("invalid_response", "Respons status sesi WAHA tidak dikenali");
  const o = data as Record<string, unknown>;
  const me = o.me && typeof o.me === "object" ? (o.me as Record<string, unknown>) : null;
  const engine = typeof o.engine === "string" ? o.engine : o.engine && typeof o.engine === "object" ? str((o.engine as { engine?: unknown }).engine) : null;
  return {
    name: str(o.name) ?? fallbackName,
    status: str(o.status) ?? "UNKNOWN",
    me: me ? { id: chatIdOf(me.id), pushName: str(me.pushName) } : null,
    engine,
  };
}

/** Daftar grup dari berbagai bentuk respons engine (NOWEB: subject, WEBJS: name, GOWS: JID/Name). */
export function normalizeGroups(data: unknown): WahaGroup[] {
  const items: unknown[] = Array.isArray(data) ? data : data && typeof data === "object" ? Object.values(data) : [];
  const out = new Map<string, WahaGroup>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const g = item as Record<string, unknown>;
    const id = chatIdOf(g.id) ?? chatIdOf(g.JID) ?? chatIdOf(g.jid);
    if (!id || !id.endsWith("@g.us")) continue;
    const meta = g.groupMetadata && typeof g.groupMetadata === "object" ? (g.groupMetadata as Record<string, unknown>) : {};
    const name = str(g.subject) ?? str(g.name) ?? str(g.Name) ?? str(meta.subject) ?? id;
    out.set(id, { id, name });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "id"));
}

export function createWahaClient(config: WahaConfig, options: { fetch?: typeof fetch } = {}): WahaClient {
  const fetchImpl = options.fetch ?? fetch;
  const base = config.baseUrl.replace(/\/+$/, "");

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<{ data: unknown; text: string }> {
    let res: Response;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: {
          accept: "application/json",
          [WAHA_API_KEY_HEADER]: config.apiKey,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs),
        redirect: "error",
      });
    } catch (e) {
      throw transportError(e, config.timeoutMs);
    }
    let text = "";
    try {
      text = await res.text();
    } catch {
      // Badan respons gagal dibaca: status HTTP tetap menentukan hasilnya.
    }
    if (!res.ok) throw new WahaError("http", httpErrorMessage(res.status, text), res.status);
    return { data: parseJson(text), text };
  }

  return {
    session: config.session,

    async sendText(chatId, text) {
      // linkPreview mati: WAHA tidak perlu mengambil URL yang ada di isi pesan.
      const { data } = await call("POST", WAHA_ENDPOINTS.sendText(), { session: config.session, chatId, text, linkPreview: false });
      return { id: extractSentMessageId(data) };
    },

    async getSession() {
      const { data } = await call("GET", WAHA_ENDPOINTS.session(config.session));
      return normalizeSession(data, config.session);
    },

    async listGroups() {
      const { data } = await call("GET", WAHA_ENDPOINTS.groups(config.session));
      if (data === undefined) throw new WahaError("invalid_response", "Respons daftar grup WAHA tidak dikenali");
      return normalizeGroups(data);
    },
  };
}
