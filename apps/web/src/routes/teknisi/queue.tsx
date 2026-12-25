/** Antrean kirim & draf di HP: apa yang belum terkirim, kenapa, dan aksi coba lagi / buang. */
import { Link } from "@tanstack/react-router";
import { FileEdit, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState, LoadingState } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { cn, formatDateTime } from "../../lib/utils";
import { useOnline, useOutboxItems } from "../../pwa/hooks";
import { clearWoLocalData, draftStore, type DraftRecord } from "../../pwa/local-store";
import { pendingLabel } from "../../pwa/outbox";
import { flushOutbox, outbox } from "../../pwa/runtime";
import { OutboxList } from "./outbox-list";
import { BIG_OUTLINE, BIG_PRIMARY, Notice, PwaError, PwaTitle, Section } from "./ui";

/** Draf di IndexedDB: null = belum terbaca, "error" = penyimpanan HP tidak bisa dibaca. */
function useDrafts(reloadKey: number) {
  const [drafts, setDrafts] = useState<DraftRecord[] | null | "error">(null);
  const load = useCallback(() => {
    void draftStore
      .all()
      .then((d) => setDrafts(d.toSorted((a, b) => b.updatedAt - a.updatedAt)))
      .catch(() => setDrafts("error"));
  }, []);
  useEffect(load, [load, reloadKey]);
  return { drafts, setDrafts, reload: load };
}

export function QueuePage() {
  const { confirm } = useConfirm();
  const { items, summary, loaded, refresh } = useOutboxItems();
  const online = useOnline();
  const { drafts, setDrafts, reload } = useDrafts(items.length);
  const [busy, setBusy] = useState(false);

  async function sendNow() {
    setBusy(true);
    try {
      await outbox.retryAllNow();
      const r = await flushOutbox();
      if (r?.stopped === "auth") toast.error("Sesi habis. Masuk lagi untuk mengirim.");
      else if (r && r.sent > 0) toast.success(`${r.sent} kiriman terkirim`);
    } finally {
      setBusy(false);
    }
  }

  async function removeDraft(d: DraftRecord) {
    if (!(await confirm({ title: `Hapus draf ${d.woCode} dari HP?`, message: "Isian yang belum dikirim akan hilang.", confirmLabel: "Hapus draf", destructive: true }))) return;
    await clearWoLocalData(d.woId, []);
    setDrafts((list) => (Array.isArray(list) ? list.filter((x) => x.woId !== d.woId) : list));
  }

  const label = pendingLabel(summary);
  // Antrean dan draf dibaca dari IndexedDB: jangan menyatakan "semua terkirim" sebelum keduanya terbaca
  const ready = loaded && drafts !== null;
  const draftList = Array.isArray(drafts) ? drafts : [];

  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-5">
      <PwaTitle description="Kiriman yang menunggu sinyal dan draf yang tersimpan di HP ini.">Antrean</PwaTitle>

      {!ready ? (
        <LoadingState label="Memeriksa antrean di HP…" rows={2} />
      ) : drafts === "error" ? (
        <PwaError
          title="Draf di HP tidak bisa dibaca"
          onRetry={() => {
            void refresh();
            reload();
          }}
        >
          Penyimpanan HP sedang tidak bisa dibuka. Tutup aplikasi lain lalu coba lagi.
        </PwaError>
      ) : items.length === 0 && draftList.length === 0 ? (
        <EmptyState title="Semua sudah terkirim">Tidak ada kiriman tertunda maupun draf di HP ini.</EmptyState>
      ) : null}

      {ready && items.length > 0 && (
        <Section title={`Menunggu dikirim${label ? `: ${label}` : ""}`}>
          {!online && (
            <Notice tone="offline" className="mb-3">
              Tidak ada sinyal. Kiriman dicoba otomatis saat sinyal kembali.
            </Notice>
          )}
          <button type="button" onClick={() => void sendNow()} disabled={busy || !online} aria-busy={busy || undefined} className={cn(BIG_PRIMARY, "mb-3 w-full")}>
            <Send className="size-5" aria-hidden /> Kirim sekarang
          </button>
          <OutboxList items={items} />
        </Section>
      )}

      {ready && draftList.length > 0 && (
        <Section title="Draf di HP">
          <ul className="space-y-2">
            {draftList.map((d) => (
              <li key={d.woId} className="space-y-3 rounded-control border border-outline p-3">
                <div className="flex items-center gap-3">
                  <FileEdit className="size-5 shrink-0 text-ink-muted" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-base font-medium [overflow-wrap:anywhere] text-ink">{d.woCode}</p>
                    <p className="text-sm text-ink-muted">Diubah {formatDateTime(new Date(d.updatedAt).toISOString())}</p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Link to="/teknisi/wo/$woId/isi" params={{ woId: d.woId }} className={cn(BIG_OUTLINE, "flex-1")}>
                    Lanjutkan mengisi
                  </Link>
                  <button
                    type="button"
                    onClick={() => void removeDraft(d)}
                    aria-label={`Hapus draf ${d.woCode}`}
                    className="inline-flex size-12 shrink-0 items-center justify-center rounded-pill text-danger ring-1 ring-outline transition-colors hover:bg-danger-tint hover:text-danger-strong active:bg-danger-tint"
                  >
                    <Trash2 className="size-5" aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
