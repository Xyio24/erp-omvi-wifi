/** Antrean kirim & draf di HP: apa yang belum terkirim, kenapa, dan aksi coba lagi / buang. */
import { Link } from "@tanstack/react-router";
import { CloudUpload, FileEdit, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { formatDateTime } from "../../lib/utils";
import { useOnline, useOutboxItems } from "../../pwa/hooks";
import { clearWoLocalData, draftStore, type DraftRecord } from "../../pwa/local-store";
import { pendingLabel } from "../../pwa/outbox";
import { flushOutbox, outbox } from "../../pwa/runtime";
import { OutboxList } from "./outbox-list";
import { BIG_OUTLINE, BIG_PRIMARY, Notice, Section } from "./ui";

export function QueuePage() {
  const { confirm } = useConfirm();
  const { items, summary } = useOutboxItems();
  const online = useOnline();
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void draftStore.all().then((d) => setDrafts(d.toSorted((a, b) => b.updatedAt - a.updatedAt)));
  }, [items.length]);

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
    setDrafts((list) => list.filter((x) => x.woId !== d.woId));
  }

  const label = pendingLabel(summary);
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Antrean</h1>
        <p className="text-sm text-slate-500">Kiriman yang menunggu sinyal dan draf yang tersimpan di HP ini.</p>
      </div>

      {items.length === 0 && drafts.length === 0 ? (
        <EmptyState icon={<CloudUpload className="size-8" />} title="Semua sudah terkirim">
          Tidak ada kiriman tertunda maupun draf di HP ini.
        </EmptyState>
      ) : null}

      {items.length > 0 && (
        <Section title={`Menunggu dikirim${label ? ` · ${label}` : ""}`}>
          {!online && <Notice tone="offline" className="mb-3">Tidak ada sinyal. Kiriman dicoba otomatis saat sinyal kembali.</Notice>}
          <button type="button" onClick={() => void sendNow()} disabled={busy || !online} className={`${BIG_PRIMARY} mb-3 w-full`}>
            <Send className="size-5" aria-hidden /> Kirim sekarang
          </button>
          <OutboxList items={items} />
        </Section>
      )}

      {drafts.length > 0 && (
        <Section title="Draf di HP">
          <ul className="space-y-2">
            {drafts.map((d) => (
              <li key={d.woId} className="flex items-center gap-2 rounded-xl border border-slate-200 p-3">
                <FileEdit className="size-5 shrink-0 text-slate-400" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-sm font-medium text-slate-900">{d.woCode}</p>
                  <p className="text-xs text-slate-500">Diubah {formatDateTime(new Date(d.updatedAt).toISOString())}</p>
                </div>
                <Link to="/teknisi/wo/$woId/isi" params={{ woId: d.woId }} className={`${BIG_OUTLINE} min-h-11 px-3 text-sm`}>
                  Lanjutkan
                </Link>
                <button type="button" onClick={() => void removeDraft(d)} aria-label={`Hapus draf ${d.woCode}`} className="rounded-xl border border-red-200 p-3 text-red-600">
                  <Trash2 className="size-5" />
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
