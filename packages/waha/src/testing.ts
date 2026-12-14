/**
 * WAHA palsu untuk tes: server HTTP lokal di 127.0.0.1 (port acak) yang meniru endpoint di
 * endpoints.ts. Tidak pernah menghubungi WhatsApp sungguhan.
 *
 *   const waha = await startFakeWaha();
 *   const client = createWahaClient({ baseUrl: waha.url, apiKey: waha.apiKey, session: waha.session, timeoutMs: 2000 });
 *   ...
 *   await waha.close();
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WAHA_API_KEY_HEADER, WAHA_ENDPOINTS } from "./endpoints";

export interface FakeWahaSend {
  session: string;
  chatId: string;
  text: string;
  /** ID pesan yang dikembalikan, format "true_<chatId>_<kunci>". */
  id: string;
  /** Kunci pesan (bagian akhir id). */
  key: string;
}

export interface FakeWahaRequest {
  method: string;
  path: string;
  apiKey: string | undefined;
}

export interface FakeWaha {
  readonly url: string;
  readonly apiKey: string;
  readonly session: string;
  /** Pesan yang berhasil "terkirim". */
  readonly sent: FakeWahaSend[];
  /** Semua permintaan yang masuk. */
  readonly requests: FakeWahaRequest[];
  /** Status sesi yang dilaporkan (default WORKING). */
  sessionStatus: string;
  /** Respons daftar grup apa adanya. */
  groups: unknown;
  /** Status HTTP untuk percobaan kirim berikutnya, satu per percobaan (mis. 500, 500). */
  failSends(...statuses: number[]): void;
  /** Percobaan kirim berikutnya tidak pernah dijawab (uji timeout). */
  hangNextSend(): void;
  /** Kosongkan catatan & kembalikan perilaku default. */
  reset(): void;
  close(): Promise<void>;
}

export const FAKE_WAHA_GROUPS = [
  { id: "120363000000000001@g.us", subject: "Grup Teknisi Uji" },
  { id: "120363000000000002@g.us", subject: "Grup NOC Uji" },
];

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export async function startFakeWaha(opts: { apiKey?: string; session?: string } = {}): Promise<FakeWaha> {
  const apiKey = opts.apiKey ?? "kunci-waha-palsu";
  const session = opts.session ?? "default";
  const sent: FakeWahaSend[] = [];
  const requests: FakeWahaRequest[] = [];
  let failQueue: number[] = [];
  let hang = false;
  let counter = 0;

  const state = {
    sessionStatus: "WORKING",
    groups: FAKE_WAHA_GROUPS as unknown,
  };

  const server = createServer(async (req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    const key = req.headers[WAHA_API_KEY_HEADER];
    requests.push({ method: req.method ?? "GET", path, apiKey: typeof key === "string" ? key : undefined });
    const body = await readBody(req);
    if (key !== apiKey) return json(res, 401, { statusCode: 401, message: "Unauthorized" });

    if (req.method === "POST" && path === WAHA_ENDPOINTS.sendText()) {
      if (hang) {
        hang = false;
        return; // sengaja tidak dijawab
      }
      const status = failQueue.shift();
      if (status !== undefined) return json(res, status, { statusCode: status, message: `Gagal uji (${status})` });
      let input: { session?: string; chatId?: string; text?: string };
      try {
        input = JSON.parse(body) as typeof input;
      } catch {
        return json(res, 400, { statusCode: 400, message: "JSON tidak valid" });
      }
      if (!input.chatId || !input.text) return json(res, 400, { statusCode: 400, message: "chatId dan text wajib diisi" });
      counter += 1;
      const msgKey = `3EB0${counter.toString(16).toUpperCase().padStart(16, "0")}`;
      const id = `true_${input.chatId}_${msgKey}`;
      sent.push({ session: input.session ?? "", chatId: input.chatId, text: input.text, id, key: msgKey });
      return json(res, 201, { id, from: "6281200000000@c.us", to: input.chatId, body: input.text, fromMe: true, ack: 1 });
    }
    if (req.method === "GET" && path === WAHA_ENDPOINTS.session(session)) {
      return json(res, 200, {
        name: session,
        status: state.sessionStatus,
        me: state.sessionStatus === "WORKING" ? { id: "6281200000000@c.us", pushName: "OMVI Uji" } : null,
        engine: { engine: "NOWEB" },
      });
    }
    if (req.method === "GET" && path === WAHA_ENDPOINTS.groups(session)) return json(res, 200, state.groups);
    return json(res, 404, { statusCode: 404, message: "Not Found" });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    apiKey,
    session,
    sent,
    requests,
    get sessionStatus() {
      return state.sessionStatus;
    },
    set sessionStatus(v: string) {
      state.sessionStatus = v;
    },
    get groups() {
      return state.groups;
    },
    set groups(v: unknown) {
      state.groups = v;
    },
    failSends(...statuses: number[]) {
      failQueue.push(...statuses);
    },
    hangNextSend() {
      hang = true;
    },
    reset() {
      sent.length = 0;
      requests.length = 0;
      failQueue = [];
      hang = false;
      state.sessionStatus = "WORKING";
      state.groups = FAKE_WAHA_GROUPS;
    },
    close() {
      return new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
