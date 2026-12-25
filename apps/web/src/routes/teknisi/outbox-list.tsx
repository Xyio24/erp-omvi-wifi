/** Daftar kiriman tertunda (antrean) dengan penjelasan bentrok/ditolak dan aksi coba lagi / buang. */
import { Link } from "@tanstack/react-router";
import { RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { StatusTag } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import type { StatusMeta } from "../../lib/status";
import { cn, formatDateTime } from "../../lib/utils";
import { photoStore } from "../../pwa/local-store";
import { OP_LABELS, type OutboxItem } from "../../pwa/outbox";
import { flushOutbox, outbox } from "../../pwa/runtime";
import { conflictExplanation } from "../../pwa/wo-view";
import { BIG_OUTLINE } from "./ui";

/**
 * Status kiriman antrean PWA (lokal: label dari logika antrean HP, bukan dari server). Menunggu = netral jam
 * (sama dengan "Antre" di kotak keluar WhatsApp), bentrok dan ditolak = bahaya.
 */
const OUTBOX_STATUS: Record<OutboxItem["status"], StatusMeta> = {
  pending: { label: "Menunggu", family: "neutral", glyph: "clock" },
  conflict: { label: "Bentrok", family: "danger" },
  failed: { label: "Ditolak", family: "danger" },
};

function whenText(item: OutboxItem): string {
  if (item.status !== "pending") return OUTBOX_STATUS[item.status].label;
  if (item.attempts === 0) return "Menunggu sinyal";
  const wait = item.nextAttemptAt - Date.now();
  return wait > 1000 ? `Coba lagi ±${Math.ceil(wait / 1000)} dtk, gagal ${item.attempts}×` : `Mencoba lagi, gagal ${item.attempts}×`;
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
        <li key={item.id} className="rounded-control border border-outline bg-surface p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-ink">{OP_LABELS[item.op.type]}</span>
            <StatusTag meta={OUTBOX_STATUS[item.status]} label={whenText(item)} className="max-w-full" />
            {showWo && (
              <Link
                to="/teknisi/wo/$woId"
                params={{ woId: item.woId }}
                className="ml-auto inline-flex min-h-12 items-center font-mono text-sm text-primary-ink underline underline-offset-2 hover:text-primary-active"
              >
                {item.woCode}
              </Link>
            )}
          </div>
          <p className="mt-0.5 text-sm text-ink-muted">Dibuat {formatDateTime(new Date(item.createdAt).toISOString())}</p>
          {(item.status === "conflict" || item.status === "failed") && (
            <p className="mt-2 rounded-control bg-danger-tint p-3 text-base text-ink">{conflictExplanation(item.op.type, item.status, item.lastError)}</p>
          )}
          {item.status === "pending" && item.lastError && <p className="mt-1 text-sm [overflow-wrap:anywhere] text-ink-muted">Terakhir: {item.lastError}</p>}
          <div className="mt-3 flex gap-2">
            {item.status !== "pending" && (
              <button type="button" onClick={() => void retry(item)} className={cn(BIG_OUTLINE, "flex-1 px-3")}>
                <RotateCcw className="size-5" aria-hidden /> Coba lagi
              </button>
            )}
            <button
              type="button"
              onClick={() => void discard(item)}
              className={cn(BIG_OUTLINE, "flex-1 px-3 text-danger not-disabled:hover:bg-danger-tint not-disabled:hover:text-danger-strong")}
            >
              <Trash2 className="size-5" aria-hidden /> Buang
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
