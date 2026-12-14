/**
 * Pengirim antrean lewat fetch (dipakai halaman & service worker). Tidak memakai XHR/DOM.
 * Setiap permintaan membawa Idempotency-Key item antrean: pengiriman ulang tidak membuat duplikat.
 */
import { classifyHttp, type OutboxItem, type OutboxOp, type SendResult, type Sender } from "./outbox";
import { photoStore } from "./local-store";

const REQUEST_TIMEOUT_MS = 90_000;

interface ApiBody {
  error?: string;
  message?: string;
  issues?: { path: string; message: string }[];
  id?: string;
  status?: string;
}

async function call(path: string, init: RequestInit, key: string): Promise<{ status: number; body: ApiBody | null; networkError?: string }> {
  try {
    const res = await fetch(`/api${path}`, {
      ...init,
      credentials: "include",
      headers: { ...(init.headers as Record<string, string> | undefined), "Idempotency-Key": key },
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
    });
    const body = (await res.json().catch(() => null)) as ApiBody | null;
    return { status: res.status, body };
  } catch (e) {
    return { status: 0, body: null, networkError: e instanceof Error ? e.message : "Tidak ada koneksi" };
  }
}

function errorText(r: { status: number; body: ApiBody | null; networkError?: string }): string {
  if (r.networkError) return "Tidak ada sinyal";
  const b = r.body;
  const detail = b?.issues?.length ? `: ${b.issues.map((i) => i.message).join("; ")}` : "";
  return `${b?.error ?? b?.message ?? `Gagal (HTTP ${r.status})`}${detail}`;
}

/** Status WO saat ini (untuk memastikan aksi yang bentrok sebenarnya sudah berhasil sebelumnya). */
async function woStatus(woId: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/work-orders/${woId}`, { credentials: "include" });
    if (!res.ok) return null;
    return ((await res.json()) as ApiBody).status ?? null;
  } catch {
    return null;
  }
}

function json(body: unknown): RequestInit {
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export const sendItem: Sender = async (item: OutboxItem, op: OutboxOp): Promise<SendResult> => {
  const base = `/work-orders/${item.woId}`;
  let r: Awaited<ReturnType<typeof call>>;
  switch (op.type) {
    case "start":
      r = await call(`${base}/start`, { method: "POST" }, item.idempotencyKey);
      break;
    case "save":
      r = await call(`${base}/submission`, { method: "PATCH", ...json({ submission: op.submission }) }, item.idempotencyKey);
      break;
    case "submit":
      r = await call(`${base}/submit`, { method: "POST", ...json({ submission: op.submission }) }, item.idempotencyKey);
      break;
    case "upload": {
      const photo = await photoStore.get(op.localId);
      if (!photo) return { kind: "invalid", error: "Foto tidak ditemukan lagi di perangkat ini" };
      const fd = new FormData();
      fd.append("ownerType", "work_order");
      fd.append("ownerId", item.woId);
      fd.append("kind", op.kind);
      fd.append("file", photo.blob, op.fileName);
      r = await call("/attachments", { method: "POST", body: fd }, item.idempotencyKey);
      break;
    }
  }

  if (r.status >= 200 && r.status < 300) {
    return op.type === "upload" ? (r.body?.id ? { kind: "ok", attachmentId: r.body.id } : { kind: "invalid", error: "Respons unggahan tidak dikenali" }) : { kind: "ok" };
  }

  const kind = classifyHttp(r.status, r.body?.error ?? r.body?.message ?? "");
  if (kind === "conflict" && (op.type === "start" || op.type === "submit")) {
    // Permintaan sebelumnya mungkin sebenarnya sudah diterima (kunci idempoten sudah kedaluwarsa)
    const status = await woStatus(item.woId);
    if (status === "in_progress" && op.type === "start") return { kind: "ok" };
    if (status === "submitted" && op.type === "submit") return { kind: "ok" };
  }
  return { kind, error: errorText(r) } as SendResult;
};
