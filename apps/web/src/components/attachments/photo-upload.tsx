/**
 * Upload foto/lampiran: tombol Kamera di HP (capture="environment") & pilih file, foto
 * diperkecil di browser (maks. 1600 px, JPEG 0.8), progress per file, tombol coba lagi.
 * File diunggah satu per satu supaya ringan untuk koneksi seluler.
 */
import { ATTACHMENT_KINDS, attachmentKindsFor, type AttachmentKind, type AttachmentOwnerType } from "@omvi/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, CircleCheck, FileText, RotateCcw, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ApiError, errorMessage } from "../../lib/api";
import {
  attachmentsKey,
  formatBytes,
  prepareForUpload,
  uploadAttachment,
  uploadLimitsQuery,
  type Attachment,
} from "../../lib/attachments";
import { cn } from "../../lib/utils";
import { Button, Field, Select } from "../ui";

type Status = "preparing" | "queued" | "uploading" | "done" | "error";

interface UploadItem {
  id: number;
  name: string;
  kind: AttachmentKind;
  status: Status;
  progress: number;
  error?: string;
  /** false untuk error yang tidak akan berubah bila diulang (mis. file terlalu besar). */
  retryable?: boolean;
  blob?: Blob;
  uploadName?: string;
  previewUrl?: string;
}

/** Pilih file: server tetap memeriksa jenis file dari isinya. */
const FILE_ACCEPT = "image/*,.heic,.heif,application/pdf";

function isTouchDevice(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

/** Hanya gangguan sementara (jaringan, server, sesi) yang layak dicoba lagi; 400/403/404/413/415 tidak. */
function isRetryable(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  return err.status === 0 || err.status === 401 || err.status === 408 || err.status === 429 || err.status >= 500;
}

function statusText(it: UploadItem): string {
  switch (it.status) {
    case "preparing":
      return "Memperkecil foto…";
    case "queued":
      return "Menunggu giliran…";
    case "uploading":
      return `Mengunggah ${Math.round(it.progress * 100)}%`;
    case "done":
      return "Terunggah";
    case "error":
      return "Gagal";
  }
}

export function PhotoUpload({
  ownerType,
  ownerId,
  kinds,
  defaultKind,
  onUploaded,
  className,
}: {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  /** Jenis yang bisa dipilih; default semua jenis untuk ownerType ini. */
  kinds?: readonly AttachmentKind[];
  defaultKind?: AttachmentKind;
  onUploaded?: (a: Attachment) => void;
  className?: string;
}) {
  const allowed = kinds ?? attachmentKindsFor(ownerType);
  const [kind, setKind] = useState<AttachmentKind>(defaultKind ?? allowed[0] ?? "other");
  const [items, setItems] = useState<UploadItem[]>([]);
  const [touch] = useState(isTouchDevice);
  const limits = useQuery(uploadLimitsQuery);
  const qc = useQueryClient();
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const controllers = useRef(new Map<number, AbortController>());
  /** Object URL pratinjau per item (dilepas saat item dihapus / komponen ditutup). */
  const previews = useRef(new Map<number, string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const update = (id: number, patch: Partial<UploadItem>) =>
    setItems((list) => list.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  function remove(id: number) {
    controllers.current.get(id)?.abort();
    const url = previews.current.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      previews.current.delete(id);
    }
    setItems((list) => list.filter((x) => x.id !== id));
  }

  // Bersihkan saat komponen ditutup: batalkan upload, lepas object URL, hentikan timer
  useEffect(() => {
    const ctrls = controllers.current;
    const urls = previews.current;
    const pending = timers.current;
    return () => {
      ctrls.forEach((c) => c.abort());
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls.clear();
      pending.forEach((t) => clearTimeout(t));
    };
  }, []);

  async function addFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // supaya file yang sama bisa dipilih lagi
    const maxBytes = limits.data?.maxBytes;
    for (const file of files) {
      const id = nextId.current++;
      setItems((list) => [...list, { id, name: file.name || "foto", kind, status: "preparing", progress: 0 }]);
      try {
        const prepared = await prepareForUpload(file);
        let previewUrl: string | undefined;
        if (prepared.blob.type.startsWith("image/")) {
          previewUrl = URL.createObjectURL(prepared.blob);
          previews.current.set(id, previewUrl);
        }
        if (maxBytes && prepared.blob.size > maxBytes) {
          update(id, {
            status: "error",
            retryable: false,
            previewUrl,
            error: `Ukuran ${formatBytes(prepared.blob.size)} melebihi batas ${limits.data?.maxMb} MB`,
          });
        } else {
          update(id, { status: "queued", blob: prepared.blob, uploadName: prepared.name, previewUrl });
        }
      } catch (err) {
        update(id, { status: "error", retryable: false, error: errorMessage(err) });
      }
    }
  }

  // Antrean: unggah satu file setiap kali, sisanya menunggu
  useEffect(() => {
    if (items.some((it) => it.status === "uploading")) return;
    const next = items.find((it) => it.status === "queued");
    if (!next?.blob) return;

    const ctrl = new AbortController();
    controllers.current.set(next.id, ctrl);
    update(next.id, { status: "uploading", progress: 0, error: undefined });
    uploadAttachment(
      { ownerType, ownerId, kind: next.kind, file: next.blob, fileName: next.uploadName ?? next.name },
      { signal: ctrl.signal, onProgress: (p) => update(next.id, { progress: p }) },
    )
      .then(
        (a) => {
          // Sudah tersimpan di server: apa pun yang terjadi setelah ini tidak boleh menandai gagal
          // (tombol "Coba lagi" akan membuat duplikat)
          update(next.id, { status: "done", progress: 1 });
          void qc.invalidateQueries({ queryKey: attachmentsKey(ownerType, ownerId) });
          const t = setTimeout(() => {
            timers.current.delete(t);
            remove(next.id);
          }, 2500);
          timers.current.add(t);
          onUploaded?.(a);
        },
        (err: unknown) => {
          if (ctrl.signal.aborted) return;
          update(next.id, { status: "error", retryable: isRetryable(err), error: errorMessage(err) });
        },
      )
      .finally(() => controllers.current.delete(next.id));
    // Sengaja hanya bergantung pada antrean (items); props pemilik tidak berubah selama dialog terbuka
  }, [items]);

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-end gap-2">
        {allowed.length > 1 && (
          <Field label="Jenis foto" className="min-w-44 flex-1 sm:flex-none">
            {(id) => (
              <Select id={id} value={kind} onChange={(e) => setKind(e.target.value as AttachmentKind)}>
                {allowed.map((k) => (
                  <option key={k} value={k}>
                    {ATTACHMENT_KINDS[k]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {touch && (
          <Button variant="outline" onClick={() => cameraRef.current?.click()}>
            <Camera className="size-4" /> Kamera
          </Button>
        )}
        <Button variant="outline" onClick={() => fileRef.current?.click()}>
          <Upload className="size-4" /> {touch ? "Galeri / file" : "Pilih file"}
        </Button>
      </div>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={addFiles} />
      <input ref={fileRef} type="file" accept={FILE_ACCEPT} multiple className="hidden" onChange={addFiles} />
      <p className="text-xs text-ink-muted">
        JPG, PNG, WebP, HEIC, atau PDF, maks. {limits.data?.maxMb ?? 10} MB per file. Foto diperkecil otomatis sebelum diunggah.
      </p>

      {items.length > 0 && (
        <ul className="space-y-2">
          {items.map((it) => (
            <li key={it.id} className="flex items-center gap-3 rounded-control border border-outline bg-surface p-2">
              <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-chip bg-surface-sunken">
                {it.previewUrl ? (
                  <img
                    src={it.previewUrl}
                    alt=""
                    width={48}
                    height={48}
                    className="size-full object-cover"
                    onError={(e) => {
                      // mis. HEIC di Chrome: pratinjau tidak bisa ditampilkan
                      e.currentTarget.style.display = "none";
                    }}
                  />
                ) : (
                  <FileText className="size-5 text-ink-muted" aria-hidden />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{it.name}</p>
                <p className={cn("text-xs", it.status === "error" ? "text-danger" : "text-ink-muted")}>
                  {ATTACHMENT_KINDS[it.kind]} · {it.status === "error" ? it.error : statusText(it)}
                </p>
                {(it.status === "uploading" || it.status === "done") && (
                  <div
                    className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-sunken"
                    role="progressbar"
                    aria-label={`Unggah ${it.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(it.progress * 100)}
                  >
                    <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.round(it.progress * 100)}%` }} />
                  </div>
                )}
              </div>
              {it.status === "error" && it.retryable && (
                <Button size="sm" variant="outline" onClick={() => update(it.id, { status: "queued", progress: 0, error: undefined })}>
                  <RotateCcw className="size-3.5" aria-hidden /> Coba lagi
                </Button>
              )}
              {it.status === "done" ? (
                <CircleCheck className="size-5 shrink-0 text-success" aria-label="Terunggah" />
              ) : (
                <button
                  type="button"
                  className="flex size-11 shrink-0 items-center justify-center rounded-chip text-ink-soft transition-colors hover:bg-surface-sunken hover:text-ink active:bg-outline"
                  onClick={() => remove(it.id)}
                  aria-label={it.status === "uploading" ? "Batalkan upload" : "Hapus dari daftar"}
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
