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
import { Button, focusWhenLost, Spinner, StatusGlyph } from "../ui";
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
      <div className={cn(tileInner, "bg-surface-raised text-ink-muted")} title="Berisi data pribadi, hanya admin yang bisa membuka">
        <Lock className="size-5" aria-hidden />
        <span className="text-xs font-medium">Hanya admin</span>
      </div>
    );
  } else if (a.source === "external") {
    const drive = Boolean(a.externalUrl && isGoogleDriveUrl(a.externalUrl));
    body = a.externalUrl ? (
      <a
        href={a.externalUrl}
        target="_blank"
        rel="noopener noreferrer"
        title="Buka di tab baru"
        // Nama memuat jenis lampiran: beberapa ubin Drive di satu galeri tidak boleh bernama sama (WCAG 2.4.4)
        aria-label={drive ? `Buka ${label} di Google Drive (tab baru)` : `Buka ${label} (tautan luar, tab baru)`}
        className={cn(tileInner, "bg-surface-raised text-ink-soft transition-colors hover:bg-primary-subtle hover:text-primary-ink active:bg-surface-sunken")}
      >
        <ExternalLink className="size-5" aria-hidden />
        <span className="text-xs font-medium">{drive ? "Google Drive" : "Link eksternal"}</span>
      </a>
    ) : (
      <div className={cn(tileInner, "bg-surface-raised text-ink-muted")}>
        <ImageOff className="size-5" aria-hidden />
        <span className="text-xs">Link tidak valid</span>
      </div>
    );
  } else if (a.isImage && a.fileUrl && !broken) {
    body = (
      <button type="button" onClick={onOpen} className="size-full" aria-label={`Lihat foto ${label}`}>
        <img
          src={a.fileUrl}
          alt={label}
          width={160}
          height={160}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          className="size-full object-cover"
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
        aria-label={pdf ? `Buka ${label} (PDF, tab baru)` : `Buka file ${label} (tab baru)`}
        className={cn(tileInner, "bg-surface-raised text-ink-soft transition-colors hover:bg-primary-subtle hover:text-primary-ink active:bg-surface-sunken")}
      >
        {pdf ? <FileText className="size-5" aria-hidden /> : <ImageOff className="size-5" aria-hidden />}
        <span className="text-xs font-medium">{pdf ? "PDF" : "Buka file"}</span>
      </a>
    );
  }

  return (
    <li className="relative aspect-square overflow-hidden rounded-control border border-outline bg-surface" title={describeAttachment(a)}>
      {body}
      {/* Keterangan di strip padat ink 85% (bukan gradien): teks putih 12px minimal 11,24:1 di atas foto apa pun */}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-ink/85 px-2 py-1 text-xs font-medium text-on-primary">
        {label}
      </span>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          className="absolute top-0 right-0 flex size-11 items-center justify-center rounded-bl-control rounded-tr-control text-ink-soft transition-colors hover:text-danger-strong active:text-danger-deep"
          aria-label={`Hapus lampiran ${label}`}
          title="Hapus"
        >
          {/* Area sentuh 44px; tanda yang terlihat tetap kecil di atas pelat putih padat */}
          <span className="flex size-8 items-center justify-center rounded-chip bg-surface shadow-raised">
            <Trash2 className="size-4" aria-hidden />
          </span>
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

  // Penampil foto gelap (foto lebih terbaca di latar gelap); semua tombol 44px
  const iconBtn =
    "flex size-11 items-center justify-center rounded-chip text-on-primary/85 transition-colors hover:bg-on-primary/10 hover:text-on-primary active:bg-on-primary/20";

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
      className="m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-ink/95 p-0 text-on-primary backdrop:bg-ink/70"
    >
      <div className="flex h-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-between gap-3 px-4 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{attachmentKindLabel(a.kind)}</p>
            <p className="truncate text-xs text-on-primary/70">{describeAttachment(a)}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <a href={a.fileUrl} target="_blank" rel="noopener" className={iconBtn} title="Buka ukuran penuh di tab baru" aria-label="Buka ukuran penuh">
              <ExternalLink className="size-5" aria-hidden />
            </a>
            {onDelete && (
              <button type="button" className={iconBtn} onClick={() => onDelete(a)} title="Hapus foto" aria-label="Hapus foto">
                <Trash2 className="size-5" aria-hidden />
              </button>
            )}
            {/* Tutup lewat close() bawaan, sama dengan Escape: browser mengembalikan fokus ke ubin pembuka, lalu
                event close memanggil onClose. Melepas dialog langsung membuat fokus jatuh ke <body>. */}
            <button type="button" className={iconBtn} onClick={() => ref.current?.close()} title="Tutup" aria-label="Tutup">
              <X className="size-5" aria-hidden />
            </button>
          </div>
        </div>

        <div
          className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-2"
          onClick={(e) => {
            if (e.target === e.currentTarget) ref.current?.close();
          }}
          onTouchStart={(e) => {
            touchX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={onTouchEnd}
        >
          {failed === a.id ? (
            <div className="flex flex-col items-center gap-2 text-sm text-on-primary/85">
              <ImageOff className="size-8" aria-hidden />
              Foto tidak bisa ditampilkan di browser ini.
              <a href={a.fileUrl} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center font-semibold text-on-primary underline underline-offset-2">
                Buka atau unduh file
              </a>
            </div>
          ) : (
            <img
              key={a.id}
              src={a.fileUrl}
              alt={attachmentKindLabel(a.kind)}
              onError={() => setFailed(a.id)}
              // width/height hanya petunjuk rasio (R-40: setiap gambar bernilai dimensi); w-auto membuat ukuran akhirnya
              // tetap rasio asli foto, dibatasi wadah layar penuh, sehingga area klik di luar foto (menutup) tetap ada
              width={1600}
              height={1200}
              className="h-auto max-h-full w-auto max-w-full select-none object-contain"
            />
          )}
          {many && (
            <>
              <button
                type="button"
                onClick={prev}
                className="absolute top-1/2 left-2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-ink/60 text-on-primary hover:bg-ink/80 active:bg-ink"
                aria-label="Foto sebelumnya"
              >
                <ChevronLeft className="size-6" aria-hidden />
              </button>
              <button
                type="button"
                onClick={next}
                className="absolute top-1/2 right-2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-ink/60 text-on-primary hover:bg-ink/80 active:bg-ink"
                aria-label="Foto berikutnya"
              >
                <ChevronRight className="size-6" aria-hidden />
              </button>
            </>
          )}
        </div>
        {many && (
          <p className="pb-3 text-center text-xs text-on-primary/70">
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
  const wrapRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLUListElement>(null);
  /** Kontrol pertama ubin ke-i (foto, tautan, atau hapus). */
  const tileControl = (i: number) => (i >= 0 ? gridRef.current?.children[i]?.querySelector<HTMLElement>("a[href], button") : null);

  const remove = useApiMutation({
    fn: (a: Attachment) => api(`/attachments/${a.id}`, { method: "DELETE" }),
    invalidate: [attachmentsKey(ownerType, ownerId)],
    success: "Lampiran dihapus",
  });

  if (me.isPending) return <Spinner />;
  if (!canView) return <p className={cn("text-sm text-ink-muted", className)}>Anda tidak punya akses untuk melihat foto ini.</p>;

  const items = list.data ?? [];
  const images = items.filter((a) => a.isImage && a.fileUrl);
  const viewingIndex = images.findIndex((a) => a.id === viewingId);

  async function confirmDelete(a: Attachment) {
    const what = a.source === "external" ? "link foto ini" : "lampiran ini";
    const confirmLabel = a.source === "external" ? "Hapus link" : "Hapus lampiran";
    if (!(await confirm({ title: `Hapus ${what}?`, message: "File yang dihapus tidak bisa dikembalikan.", confirmLabel, destructive: true }))) return;
    // Di lightbox: pindah ke foto berikutnya (atau tutup bila tinggal satu)
    const idx = images.findIndex((x) => x.id === a.id);
    const after = images.length > 1 && idx >= 0 ? images[(idx + 1) % images.length]!.id : null;
    const pos = items.findIndex((x) => x.id === a.id);
    remove.mutate(a, {
      onSuccess: () => {
        setViewingId((cur) => (cur === a.id ? after : cur));
        // Ubin dan tombol hapusnya hilang: fokus ke ubin yang kini di posisi itu, ubin sebelumnya, atau tombol unggah
        focusWhenLost(
          () => tileControl(pos),
          () => tileControl(pos - 1),
          () => wrapRef.current?.querySelector<HTMLElement>("button"),
        );
      },
    });
  }

  return (
    <div ref={wrapRef} className={cn("space-y-4", className)}>
      {list.isPending ? (
        <div role="status" className="flex items-center gap-2 text-sm text-ink-muted">
          <Spinner className="size-4" decorative /> Memuat foto…
        </div>
      ) : list.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control bg-danger-tint px-3 py-2 text-sm text-danger-strong">
          <StatusGlyph shape="square" /> Gagal memuat foto: {errorMessage(list.error)}
          <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
            Coba lagi
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-ink-muted">
          <Images className="size-4" aria-hidden /> {emptyText}
        </p>
      ) : (
        <ul ref={gridRef} className="grid grid-cols-3 gap-2 sm:grid-cols-4">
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
