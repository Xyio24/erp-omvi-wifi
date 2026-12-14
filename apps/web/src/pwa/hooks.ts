/** Hook React untuk PWA teknisi: status online, isi antrean kirim, dan pemicu pengiriman otomatis. */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { WO_KEYS } from "../lib/queries";
import { summarizeOutbox, type OutboxItem } from "./outbox";
import { flushOutbox, outbox, requestBackgroundSync, subscribeOutbox } from "./runtime";

function subscribeOnline(cb: () => void) {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}

/** Isi antrean (semua WO, atau satu WO bila woId diberikan). */
export function useOutboxItems(woId?: string) {
  const [all, setAll] = useState<OutboxItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const refresh = useCallback(async () => {
    setAll(await outbox.list());
    setLoaded(true);
  }, []);
  useEffect(() => {
    void refresh();
    return subscribeOutbox(() => void refresh());
  }, [refresh]);
  const items = useMemo(() => (woId ? all.filter((i) => i.woId === woId) : all), [all, woId]);
  const summary = useMemo(() => summarizeOutbox(items), [items]);
  return { items, summary, loaded, refresh };
}

/** Tambah ke antrean lalu langsung coba kirim (online) dan minta Background Sync (offline/tab ditutup). */
export async function enqueueAndFlush(input: Parameters<typeof outbox.enqueue>[0]): Promise<OutboxItem> {
  const item = await outbox.enqueue(input);
  void requestBackgroundSync();
  void flushOutbox();
  return item;
}

const POLL_MS = 15_000;

/**
 * Pasang di layout PWA: mengirim antrean saat dibuka, saat sinyal kembali, saat aplikasi kembali terlihat,
 * dan berkala untuk percobaan ulang (backoff). Menyegarkan data WO setelah ada yang terkirim.
 */
export function useOutboxAutoFlush() {
  const qc = useQueryClient();
  const busy = useRef(false);

  const run = useCallback(async () => {
    if (busy.current || !navigator.onLine) return;
    busy.current = true;
    try {
      const r = await flushOutbox();
      if (r && r.sent > 0) {
        await Promise.all([...WO_KEYS, ["attachments"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
      }
    } finally {
      busy.current = false;
    }
  }, [qc]);

  useEffect(() => {
    void run();
    const onVisible = () => document.visibilityState === "visible" && void run();
    window.addEventListener("online", run);
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => void run(), POLL_MS);
    return () => {
      window.removeEventListener("online", run);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [run]);

  return run;
}
