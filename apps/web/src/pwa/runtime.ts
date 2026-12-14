/**
 * Runtime antrean kirim teknisi: satu Outbox bersama (halaman & service worker), pemicu pengiriman ulang,
 * pemberitahuan perubahan antar tab, dan pendaftaran Background Sync. Tidak mengimpor React.
 */
import { collectLocalRefs, Outbox, type FlushResult, type OutboxItem } from "./outbox";
import { clearWoLocalData, idbOutboxStore } from "./local-store";
import { sendItem } from "./sender";

export const OUTBOX_SYNC_TAG = "omvi-outbox";
const CHANNEL = "omvi-outbox";
const LOCK = "omvi-outbox-flush";
/** Bagian singkat (enqueue, penandaan "sedang dikirim"): eksklusif lintas tab & service worker. */
const QUEUE_LOCK = "omvi-outbox-queue";

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) return navigator.locks.request(QUEUE_LOCK, fn);
  return fn();
}

type Listener = () => void;
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;

function emitLocal() {
  listeners.forEach((l) => l());
}

function getChannel(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === "undefined") return channel;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = emitLocal;
  return channel;
}

/** Berlangganan perubahan antrean (juga dari tab lain / service worker). */
export function subscribeOutbox(l: Listener): () => void {
  listeners.add(l);
  getChannel();
  return () => listeners.delete(l);
}

export const outbox = new Outbox(idbOutboxStore, sendItem, {
  exclusive,
  onChange: () => {
    emitLocal();
    getChannel()?.postMessage("change");
  },
  onDone: async (item: OutboxItem) => {
    if (item.op.type === "submit") await clearWoLocalData(item.woId, collectLocalRefs(item.op.submission));
    // Foto yang sudah terunggah tidak perlu disimpan lagi bila hasil WO tidak sedang dikirim
  },
});

/** Kirim yang tertunda. Satu putaran sekaligus lintas tab/service worker (Web Locks bila tersedia). */
export async function flushOutbox(): Promise<FlushResult | null> {
  const run = () => outbox.flush();
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => (lock ? run() : null));
  }
  return run();
}

/** Minta Background Sync (Chrome Android): antrean tetap terkirim walau aplikasi ditutup. */
export async function requestBackgroundSync(): Promise<boolean> {
  try {
    const reg = await navigator.serviceWorker?.ready;
    const sync = (reg as (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }) | undefined)?.sync;
    if (!sync) return false;
    await sync.register(OUTBOX_SYNC_TAG);
    return true;
  } catch {
    return false;
  }
}
