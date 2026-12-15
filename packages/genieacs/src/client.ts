/**
 * Klien HTTP NBI GenieACS (REST). Alamat dan kredensial hanya dari konfigurasi server (pengaturan "genieacs"
 * yang hanya bisa diubah owner/super admin), tidak pernah dari input pengguna lain; redirect ditolak dan
 * setiap panggilan punya batas waktu.
 *
 * Pengaman jenis tugas:
 *   - diizinkan: getParameterValues, refreshObject (baca), setParameterValues (hanya parameter WiFi di daftar
 *     putih), reboot;
 *   - diblokir secara bawaan: factoryReset dan download (firmware). Hanya terbuka bila dibuka eksplisit lewat
 *     opsi `unblock`; ERP tidak pernah membukanya.
 *   - klien `readOnly` menolak SEMUA tugas tulis sebelum ada permintaan jaringan (dry-run).
 */
import { GenieAcsError } from "./errors";
import { DEVICE_PROJECTION, WRITABLE_PARAMETER_PATTERNS, isWritableParameter, type ParameterValue } from "./maps";
import type { RawDevice } from "./device";

export type BlockedTaskName = "factoryReset" | "download";

export interface GenieAcsConfig {
  /** Alamat NBI, mis. http://127.0.0.1:7557 (tanpa path). */
  baseUrl: string;
  username?: string | null;
  password?: string | null;
  /** Batas waktu per permintaan HTTP (ms). */
  timeoutMs: number;
  /** Tolak semua tugas tulis (reboot, setParameterValues). Bawaan false. */
  readOnly?: boolean;
  /** Buka blokir jenis tugas berbahaya. Bawaan kosong; ERP tidak memakainya. */
  unblock?: readonly BlockedTaskName[];
  /** Daftar putih jalur parameter tulis (bawaan: SSID & password WiFi). */
  writablePaths?: readonly RegExp[];
}

export interface ListDevicesOptions {
  /** Filter MongoDB, mis. {"_deviceId._SerialNumber": "ZTEG00000001"}. */
  query?: Record<string, unknown>;
  /** Jalur parameter yang diambil (bawaan: DEVICE_PROJECTION). */
  projection?: readonly string[];
  limit?: number;
  skip?: number;
  sort?: Record<string, 1 | -1>;
}

export interface TaskOptions {
  /** Minta NBI langsung menghubungi ONT (connection request) dan menunggu hasilnya. Bawaan true. */
  connectionRequest?: boolean;
  /** Berapa lama NBI menunggu ONT menjawab (ms). Bawaan 10 detik. */
  waitMs?: number;
}

export interface TaskResult {
  /** done = ONT menjalankan tugas sekarang; queued = ONT tidak terjangkau, tugas menunggu di antrean ACS. */
  status: "done" | "queued";
  /** ID tugas di antrean ACS (ada bila queued). */
  taskId: string | null;
}

export interface GenieAcsFault {
  id: string;
  device: string | null;
  channel: string | null;
  code: string | null;
  message: string | null;
  timestamp: string | null;
}

export interface GenieAcsClient {
  listDevices(options?: ListDevicesOptions): Promise<RawDevice[]>;
  getDevice(acsId: string, projection?: readonly string[]): Promise<RawDevice | null>;
  getParameterValues(acsId: string, names: readonly string[], options?: TaskOptions): Promise<TaskResult>;
  refreshObject(acsId: string, objectName: string, options?: TaskOptions): Promise<TaskResult>;
  setParameterValues(acsId: string, values: readonly ParameterValue[], options?: TaskOptions): Promise<TaskResult>;
  reboot(acsId: string, options?: TaskOptions): Promise<TaskResult>;
  /** Selalu diblokir kecuali `unblock` memuat "factoryReset". */
  factoryReset(acsId: string, options?: TaskOptions): Promise<TaskResult>;
  /** Selalu diblokir kecuali `unblock` memuat "download". */
  download(acsId: string, file: { fileType: string; fileName: string }, options?: TaskOptions): Promise<TaskResult>;
  /** Batalkan tugas yang masih mengantre di ACS. */
  deleteTask(taskId: string): Promise<void>;
  listFaults(options?: { limit?: number; query?: Record<string, unknown> }): Promise<GenieAcsFault[]>;
  listPresets(): Promise<{ id: string; channel: string | null; weight: number | null; precondition: string | null }[]>;
}

const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const DEFAULT_WAIT_MS = 10_000;
/** Batas ukuran jawaban NBI yang diterima (daftar perangkat bisa besar). */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

function errorCode(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur && typeof cur === "object"; i++) {
    const c = cur as { code?: unknown; cause?: unknown; errors?: unknown[] };
    if (typeof c.code === "string") return c.code;
    cur = Array.isArray(c.errors) && c.errors.length ? c.errors[0] : c.cause;
  }
  return undefined;
}

function transportError(e: unknown, timeoutMs: number): GenieAcsError {
  const name = e && typeof e === "object" ? (e as { name?: unknown }).name : undefined;
  if (name === "TimeoutError" || name === "AbortError") {
    return new GenieAcsError("timeout", `GenieACS tidak merespons dalam ${Math.round(timeoutMs / 100) / 10} detik`, undefined, { cause: e });
  }
  const code = errorCode(e);
  if (code && NOT_SENT_CODES.has(code)) return new GenieAcsError("unreachable", `GenieACS tidak bisa dihubungi (${code})`, undefined, { cause: e });
  return new GenieAcsError("interrupted", `Koneksi ke GenieACS terputus (${code ?? (e as Error)?.message ?? "tidak diketahui"})`, undefined, { cause: e });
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
  if (status === 401 || status === 403) return `Kredensial NBI GenieACS ditolak (HTTP ${status}); periksa username/password di Pengaturan`;
  const detail = bodyText.replace(/\s+/g, " ").trim().slice(0, 200);
  return `GenieACS menolak permintaan (HTTP ${status})${detail ? `: ${detail}` : ""}`;
}

const asString = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function createGenieAcsClient(config: GenieAcsConfig, options: { fetch?: typeof fetch } = {}): GenieAcsClient {
  const fetchImpl = options.fetch ?? fetch;
  const base = config.baseUrl.replace(/\/+$/, "");
  const unblocked = new Set<string>(config.unblock ?? []);
  const writable = config.writablePaths ?? WRITABLE_PARAMETER_PATTERNS;
  const auth = config.username ? `Basic ${Buffer.from(`${config.username}:${config.password ?? ""}`).toString("base64")}` : null;

  async function call(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
    let res: Response;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: {
          accept: "application/json",
          ...(auth ? { authorization: auth } : {}),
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
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MAX_RESPONSE_BYTES) throw new GenieAcsError("invalid_response", "Jawaban GenieACS terlalu besar");
      text = await res.text();
    } catch (e) {
      if (e instanceof GenieAcsError) throw e;
      // Badan gagal dibaca: status HTTP tetap menentukan hasilnya
    }
    if (!res.ok) throw new GenieAcsError("http", httpErrorMessage(res.status, text), res.status);
    const data = parseJson(text);
    return { status: res.status, data };
  }

  function requireWritable(): void {
    if (config.readOnly) throw new GenieAcsError("read_only", "Klien GenieACS hanya-baca: tugas tulis tidak dikirim");
  }

  function queryString(params: Record<string, string | number | undefined>): string {
    const parts = Object.entries(params)
      .filter((e): e is [string, string | number] => e[1] !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    return parts.length ? `?${parts.join("&")}` : "";
  }

  async function task(acsId: string, body: Record<string, unknown>, opts: TaskOptions = {}): Promise<TaskResult> {
    if (!acsId) throw new GenieAcsError("blocked", "ID perangkat ACS kosong");
    const wait = opts.waitMs ?? DEFAULT_WAIT_MS;
    const qs = opts.connectionRequest === false ? "" : `?timeout=${Math.max(1, Math.round(wait))}&connection_request`;
    const { status, data } = await call("POST", `/devices/${encodeURIComponent(acsId)}/tasks${qs}`, body);
    if (status === 202) {
      const id = data && typeof data === "object" ? asString((data as { _id?: unknown })._id) : null;
      return { status: "queued", taskId: id };
    }
    return { status: "done", taskId: null };
  }

  async function listDevices(opts: ListDevicesOptions = {}): Promise<RawDevice[]> {
      const projection = (opts.projection ?? DEVICE_PROJECTION).join(",");
      const qs = queryString({
        query: opts.query ? JSON.stringify(opts.query) : undefined,
        projection,
        limit: opts.limit,
        skip: opts.skip,
        sort: opts.sort ? JSON.stringify(opts.sort) : undefined,
      });
      const { data } = await call("GET", `/devices${qs}`);
      if (!Array.isArray(data)) throw new GenieAcsError("invalid_response", "Respons daftar perangkat GenieACS tidak dikenali");
      return data.filter((d): d is RawDevice => typeof d === "object" && d !== null && !Array.isArray(d));
  }

  return {
    listDevices,

    async getDevice(acsId, projection) {
      const list = await listDevices({ query: { _id: acsId }, projection, limit: 1 });
      return list[0] ?? null;
    },

    async getParameterValues(acsId, names, opts) {
      if (names.length === 0) throw new GenieAcsError("blocked", "Daftar parameter kosong");
      return task(acsId, { name: "getParameterValues", parameterNames: names }, opts);
    },

    async refreshObject(acsId, objectName, opts) {
      return task(acsId, { name: "refreshObject", objectName }, opts);
    },

    async setParameterValues(acsId, values, opts) {
      requireWritable();
      if (values.length === 0) throw new GenieAcsError("blocked", "Tidak ada parameter yang ditulis");
      for (const [name] of values) {
        if (!isWritableParameter(name, writable)) throw new GenieAcsError("blocked", `Parameter ${name} tidak ada di daftar putih tulis (hanya SSID dan password WiFi)`);
      }
      return task(acsId, { name: "setParameterValues", parameterValues: values }, opts);
    },

    async reboot(acsId, opts) {
      requireWritable();
      return task(acsId, { name: "reboot" }, opts);
    },

    async factoryReset(acsId, opts) {
      requireWritable();
      if (!unblocked.has("factoryReset")) throw new GenieAcsError("blocked", "Tugas factoryReset diblokir");
      return task(acsId, { name: "factoryReset" }, opts);
    },

    async download(acsId, file, opts) {
      requireWritable();
      if (!unblocked.has("download")) throw new GenieAcsError("blocked", "Tugas download (firmware) diblokir");
      return task(acsId, { name: "download", ...file }, opts);
    },

    async deleteTask(taskId) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) throw new GenieAcsError("blocked", "ID tugas tidak valid");
      requireWritable();
      await call("DELETE", `/tasks/${encodeURIComponent(taskId)}`);
    },

    async listFaults(opts = {}) {
      const qs = queryString({ query: opts.query ? JSON.stringify(opts.query) : undefined, limit: opts.limit });
      const { data } = await call("GET", `/faults${qs}`);
      if (!Array.isArray(data)) throw new GenieAcsError("invalid_response", "Respons daftar fault GenieACS tidak dikenali");
      return data.map((f) => {
        const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
        return {
          id: asString(o._id) ?? "",
          device: asString(o.device),
          channel: asString(o.channel),
          code: asString(o.code),
          message: asString(o.message),
          timestamp: asString(o.timestamp),
        };
      });
    },

    async listPresets() {
      const { data } = await call("GET", "/presets");
      if (!Array.isArray(data)) throw new GenieAcsError("invalid_response", "Respons daftar preset GenieACS tidak dikenali");
      return data.map((p) => {
        const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
        return { id: asString(o._id) ?? "", channel: asString(o.channel), weight: typeof o.weight === "number" ? o.weight : null, precondition: asString(o.precondition) };
      });
    },
  };
}
