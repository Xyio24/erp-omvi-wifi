/**
 * Galeri lampiran satu pemilik (RK, ODP, pelanggan, pembayaran, work order, lead):
 * grid thumbnail, lightbox sederhana, link Google Drive hasil migrasi (dibuka di tab baru,
 * tidak pernah diambil server), upload & hapus sesuai role.
 */
import {
  attachmentKindLabel,
  canAccessAttachments,
  canDeleteAttachments,
  isGoogleDriveUrl,
  type AttachmentOwnerType,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ExternalLink, FileText, ImageOff, Images, Lock, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { api, errorMessage } from "../../lib/api";
import { attachmentsKey, attachmentsQuery, formatBytes, type Attachment } from "../../lib/attachments";
import { meQuery, useApiMutation } from "../../lib/queries";
import { cn } from "../../lib/utils";
import { Button, Spinner } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";
import { PhotoUpload } from "./photo-upload";

const formatWhen = (iso: string) =>
  new Date(iso).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function describeAttachment(a: Attachment): string {
  return [formatWhen(a.createdAt), a.uploadedByName ?? (a.source === "external" ? "migrasi" : null), a.sizeBytes ? formatBytes(a.sizeBytes) : null]
    .filter(Boolean)
    .join(" · ");
}

// ---------------------------------------------------------------------------
// Tile
// ---------------------------------------------------------------------------
const tileInner = "flex size-full flex-col items-center justify-center gap-1 p-2 text-center";

function Tile({ a, onOpen, onDelete }: { a: Attachment; onOpen: () => void; onDelete?: () => void }) {
  const [broken, setBroken] = useState(false);
  const label = attachmentKindLabel(a.kind);
  let body: ReactNode;

  if (a.restricted) {
    // Data pribadi (mis. KTP): hanya admin yang bisa membuka isinya
    body = (
      <div className={cn(tileInner, "bg-slate-50 text-slate-500")} title="Berisi data pribadi, hanya admin yang bisa membuka">
        <Lock className="size-5" />
        <span className="text-xs font-medium">Hanya admin</span>
      </div>
    );
  } else if (a.source === "external") {
    body = a.externalUrl ? (
      <a
        href={a.externalUrl}
        target="_blank"
        rel="noopener noreferrer"
        title="Buka di tab baru"
        className={cn(tileInner, "bg-slate-50 text-slate-600 transition-colors hover:bg-brand-50 hover:text-brand-800")}
      >
        <ExternalLink className="size-5" />
        <span className="text-xs font-medium">{isGoogleDriveUrl(a.externalUrl) ? "Google Drive" : "Link eksternal"}</span>
      </a>
    ) : (
      <div className={cn(tileInner, "bg-slate-50 text-slate-400")}>
        <ImageOff className="size-5" />
        <span className="text-xs">Link tidak valid</span>
      </div>
    );
  } else if (a.isImage && a.fileUrl && !broken) {
    body = (
      <button type="button" onClick={onOpen} className="size-full" aria-label={`Lihat foto ${label}`}>
        <img
          src={a.fileUrl}
          alt={label}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          className="size-full object-cover transition-transform group-hover:scale-[1.02]"
        />
      </button>
    );
  } else {
    // PDF, atau foto yang tidak bisa ditampilkan browser (mis. HEIC di Chrome): buka di tab baru
    const pdf = a.mimeType === "application/pdf";
    body = (
      <a
        href={a.fileUrl ?? undefined}
        target="_blank"
        rel="noopener"
        className={cn(tileInner, "bg-slate-50 text-slate-600 transition-colors hover:bg-brand-50 hover:text-brand-800")}
      >
        {pdf ? <FileText className="size-5" /> : <ImageOff className="size-5" />}
        <span className="text-xs font-medium">{pdf ? "PDF" : "Buka file"}</span>
      </a>
    );
  }

  return (
    <li className="group relative aspect-square overflow-hidden rounded-lg border border-slate-200 bg-white" title={describeAttachment(a)}>
      {body}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-slate-900/75 to-transparent px-1.5 pb-1 pt-5 text-[11px] font-medium text-white">
        {label}
      </span>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          className="absolute right-1 top-1 rounded-md bg-white/90 p-1 text-slate-500 shadow-sm transition-colors hover:text-red-600"
          aria-label={`Hapus lampiran ${label}`}
          title="Hapus"
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Lightbox (native <dialog> supaya tampil di atas dialog lain)
// ---------------------------------------------------------------------------
function Lightbox({
  items,
  index,
  onIndex,
  onClose,
  onDelete,
}: {
  items: Attachment[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onDelete?: (a: Attachment) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const touchX = useRef<number | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const a = items[index];

  // Sengaja tanpa cleanup close(): elemen yang dilepas dari DOM otomatis keluar dari top layer,
  // dan close() di cleanup (StrictMode) memicu event close terlambat yang menutup lightbox.
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  if (!a?.fileUrl) return null;
  const many = items.length > 1;
  const prev = () => onIndex((index - 1 + items.length) % items.length);
  const next = () => onIndex((index + 1) % items.length);

  const onTouchEnd = (e: TouchEvent) => {
    const start = touchX.current;
    touchX.current = null;
    const end = e.changedTouches[0]?.clientX;
    if (start === null || end === undefined || !many) return;
    if (end - start > 50) prev();
    else if (start - end > 50) next();
  };

  const iconBtn = "rounded-md p-2 text-white/80 transition-colors hover:bg-white/10 hover:text-white";

  return (
    <dialog
      ref={ref}
      aria-label="Pratinjau foto"
      // Event dialog ini jangan sampai menutup dialog induk (React meneruskan event ke komponen induk)
      onClose={(e) => {
        e.stopPropagation();
        if (!ref.current?.open) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" && many) prev();
        if (e.key === "ArrowRight" && many) next();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-slate-950/95 p-0 text-white backdrop:bg-slate-950/70"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{attachmentKindLabel(a.kind)}</p>
            <p className="truncate text-xs text-white/60">{describeAttachment(a)}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <a href={a.fileUrl} target="_blank" rel="noopener" className={iconBtn} title="Buka ukuran penuh di tab baru" aria-label="Buka ukuran penuh">
              <ExternalLink className="size-5" />
            </a>
            {onDelete && (
              <button type="button" className={cn(iconBtn, "hover:text-red-300")} onClick={() => onDelete(a)} title="Hapus foto" aria-label="Hapus foto">
                <Trash2 className="size-5" />
              </button>
            )}
            <button type="button" className={iconBtn} onClick={onClose} title="Tutup" aria-label="Tutup">
              <X className="size-5" />
            </button>
          </div>
        </div>

        <div
          className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-2"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          onTouchStart={(e) => {
            touchX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={onTouchEnd}
        >
          {failed === a.id ? (
            <div className="flex flex-col items-center gap-2 text-sm text-white/70">
              <ImageOff className="size-8" />
              Foto tidak bisa ditampilkan di browser ini.
              <a href={a.fileUrl} target="_blank" rel="noopener" className="text-brand-200 underline">
                Buka / unduh file
              </a>
            </div>
          ) : (
            <img
              key={a.id}
              src={a.fileUrl}
              alt={attachmentKindLabel(a.kind)}
              onError={() => setFailed(a.id)}
              className="max-h-full max-w-full select-none object-contain"
            />
          )}
          {many && (
            <>
              <button
                type="button"
                onClick={prev}
                className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/40 p-2 text-white hover:bg-black/60"
                aria-label="Foto sebelumnya"
              >
                <ChevronLeft className="size-6" />
              </button>
              <button
                type="button"
                onClick={next}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/40 p-2 text-white hover:bg-black/60"
                aria-label="Foto berikutnya"
              >
                <ChevronRight className="size-6" />
              </button>
            </>
          )}
        </div>
        {many && (
          <p className="pb-3 text-center text-xs text-white/60">
            {index + 1} / {items.length}
          </p>
        )}
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------------------
// Galeri
// ---------------------------------------------------------------------------
export function AttachmentGallery({
  ownerType,
  ownerId,
  editable = false,
  emptyText = "Belum ada foto.",
  className,
}: {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  /** Tampilkan upload (role yang diizinkan) & hapus (admin). */
  editable?: boolean;
  emptyText?: string;
  className?: string;
}) {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  const canView = canAccessAttachments(roles, ownerType);
  const canUpload = editable && canView;
  const canDelete = editable && canDeleteAttachments(roles);
  const list = useQuery({ ...attachmentsQuery(ownerType, ownerId), enabled: canView });
  const [viewingId, setViewingId] = useState<string | null>(null);
  const { confirm } = useConfirm();

  const remove = useApiMutation({
    fn: (a: Attachment) => api(`/attachments/${a.id}`, { method: "DELETE" }),
    invalidate: [attachmentsKey(ownerType, ownerId)],
    success: "Lampiran dihapus",
  });

  if (me.isPending) return <Spinner />;
  if (!canView) return <p className={cn("text-sm text-slate-500", className)}>Anda tidak punya akses untuk melihat foto ini.</p>;

  const items = list.data ?? [];
  const images = items.filter((a) => a.isImage && a.fileUrl);
  const viewingIndex = images.findIndex((a) => a.id === viewingId);

  async function confirmDelete(a: Attachment) {
    const what = a.source === "external" ? "link foto ini" : "lampiran ini";
    if (!(await confirm({ title: `Hapus ${what}?`, message: "File yang dihapus tidak bisa dikembalikan.", confirmLabel: "Ya, hapus", destructive: true }))) return;
    // Di lightbox: pindah ke foto berikutnya (atau tutup bila tinggal satu)
    const idx = images.findIndex((x) => x.id === a.id);
    const after = images.length > 1 && idx >= 0 ? images[(idx + 1) % images.length]!.id : null;
    remove.mutate(a, {
      onSuccess: () => setViewingId((cur) => (cur === a.id ? after : cur)),
    });
  }

  return (
    <div className={cn("space-y-4", className)}>
      {list.isPending ? (
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Spinner className="size-4" /> Memuat foto…
        </div>
      ) : list.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-red-700">
          Gagal memuat foto: {errorMessage(list.error)}
          <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
            Coba lagi
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-slate-500">
          <Images className="size-4" /> {emptyText}
        </p>
      ) : (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {items.map((a) => (
            <Tile key={a.id} a={a} onOpen={() => setViewingId(a.id)} onDelete={canDelete ? () => confirmDelete(a) : undefined} />
          ))}
        </ul>
      )}

      {canUpload && <PhotoUpload ownerType={ownerType} ownerId={ownerId} />}

      {viewingIndex >= 0 && (
        <Lightbox
          items={images}
          index={viewingIndex}
          onIndex={(i) => setViewingId(images[i]?.id ?? null)}
          onClose={() => setViewingId(null)}
          onDelete={canDelete ? confirmDelete : undefined}
        />
      )}
    </div>
  );
}
