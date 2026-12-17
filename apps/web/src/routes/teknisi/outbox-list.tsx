/** Daftar kiriman tertunda (antrean) dengan penjelasan bentrok/ditolak dan aksi coba lagi / buang. */
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Clock, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { OP_LABELS, type OutboxItem } from "../../pwa/outbox";
import { flushOutbox, outbox } from "../../pwa/runtime";
import { photoStore } from "../../pwa/local-store";
import { conflictExplanation } from "../../pwa/wo-view";
import { formatDateTime } from "../../lib/utils";

function whenText(item: OutboxItem): string {
  if (item.status !== "pending") return "";
  if (item.attempts === 0) return "Menunggu sinyal";
  const wait = item.nextAttemptAt - Date.now();
  return wait > 1000 ? `Coba lagi ±${Math.ceil(wait / 1000)} dtk · gagal ${item.attempts}×` : `Mencoba lagi · gagal ${item.attempts}×`;
}

export function OutboxList({ items, showWo = true }: { items: readonly OutboxItem[]; showWo?: boolean }) {
  const { confirm } = useConfirm();
  async function retry(item: OutboxItem) {
    await outbox.retry(item.id);
    void flushOutbox();
  }
  async function discard(item: OutboxItem) {
    if (!(await confirm({ title: "Buang kiriman ini dari antrean?", message: "Draf isian tetap tersimpan di HP.", confirmLabel: "Buang kiriman", destructive: true }))) return;
    await outbox.discard(item.id);
    if (item.op.type === "upload") await photoStore.delete(item.op.localId).catch(() => undefined);
    toast.success("Dibuang dari antrean");
  }

  return (
    <ul className="space-y-2">
      {items.map((item) => (
        <li key={item.id} className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-900">{OP_LABELS[item.op.type]}</span>
            {item.status === "pending" && (
              <Badge tone="amber">
                <Clock className="size-3" aria-hidden /> {whenText(item)}
              </Badge>
            )}
            {item.status === "conflict" && (
              <Badge tone="red">
                <AlertTriangle className="size-3" aria-hidden /> Bentrok
              </Badge>
            )}
            {item.status === "failed" && <Badge tone="red">Ditolak</Badge>}
            {showWo && (
              <Link to="/teknisi/wo/$woId" params={{ woId: item.woId }} className="ml-auto font-mono text-xs text-brand-700 underline">
                {item.woCode}
              </Link>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">Dibuat {formatDateTime(new Date(item.createdAt).toISOString())}</p>
          {(item.status === "conflict" || item.status === "failed") && (
            <p className="mt-2 rounded-lg bg-red-50 p-2 text-sm text-red-800">{conflictExplanation(item.op.type, item.status, item.lastError)}</p>
          )}
          {item.status === "pending" && item.lastError && <p className="mt-1 text-xs text-slate-500">Terakhir: {item.lastError}</p>}
          <div className="mt-2 flex gap-2">
            {item.status !== "pending" && (
              <button type="button" onClick={() => void retry(item)} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 text-sm font-medium">
                <RotateCcw className="size-4" aria-hidden /> Coba lagi
              </button>
            )}
            <button type="button" onClick={() => void discard(item)} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-red-200 text-sm font-medium text-red-700">
              <Trash2 className="size-4" aria-hidden /> Buang
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
