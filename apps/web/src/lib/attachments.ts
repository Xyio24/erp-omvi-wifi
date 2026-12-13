/**
 * Lampiran (foto lapangan, KTP, bukti transfer): tipe respons API, query, upload dengan
 * progress, dan pengecilan foto di browser sebelum diunggah.
 */
import { scaleToFit, type AttachmentKind, type AttachmentOwnerType } from "@omvi/core";
import { queryOptions } from "@tanstack/react-query";
import { api, ApiError, type ApiIssue } from "./api";

export interface Attachment {
  id: string;
  ownerType: string;
  ownerId: string;
  kind: string;
  /** upload = file di server; external = link (Google Drive hasil migrasi). */
  source: "upload" | "external";
  /** Jenis sensitif (mis. KTP) yang isinya tidak boleh dibuka role ini: tanpa fileUrl/externalUrl. */
  restricted: boolean;
  mimeType: string | null;
  sizeBytes: number | null;
  isImage: boolean;
  /** "/api/attachments/:id/file" untuk file upload. */
  fileUrl: string | null;
  /** Hanya http/https; null bila link tidak aman/tidak valid. */
  externalUrl: string | null;
  uploadedByName: string | null;
  createdAt: string;
}

export interface UploadLimits {
  maxBytes: number;
  maxMb: number;
  mimeTypes: string[];
}

export const attachmentsKey = (ownerType: string, ownerId: string) => ["attachments", "list", ownerType, ownerId] as const;

export const attachmentsQuery = (ownerType: AttachmentOwnerType, ownerId: string) =>
  queryOptions({
    queryKey: attachmentsKey(ownerType, ownerId),
    queryFn: () =>
      api<Attachment[]>(`/attachments?${new URLSearchParams({ ownerType, ownerId }).toString()}`),
  });

export const uploadLimitsQuery = queryOptions({
  queryKey: ["attachments", "limits"],
  queryFn: () => api<UploadLimits>("/attachments/limits"),
  staleTime: Infinity,
});

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

// ---------------------------------------------------------------------------
// Upload (XMLHttpRequest supaya progress upload bisa ditampilkan)
// ---------------------------------------------------------------------------
export interface UploadInput {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  kind: AttachmentKind;
  file: Blob;
  fileName: string;
}

export function uploadAttachment(
  input: UploadInput,
  opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new DOMException("Upload dibatalkan", "AbortError"));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/attachments");
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      const data = xhr.response as (Partial<Attachment> & { error?: string; issues?: ApiIssue[] }) | null;
      if (xhr.status >= 200 && xhr.status < 300 && data?.id) resolve(data as Attachment);
      else reject(new ApiError(data?.error ?? `Gagal mengunggah (HTTP ${xhr.status})`, xhr.status, data?.issues));
    };
    xhr.onerror = () => reject(new ApiError("Koneksi terputus saat mengunggah", 0));
    xhr.ontimeout = () => reject(new ApiError("Upload terlalu lama, coba lagi", 0));
    xhr.onabort = () => reject(new DOMException("Upload dibatalkan", "AbortError"));
    opts.signal?.addEventListener("abort", () => xhr.abort(), { once: true });

    const fd = new FormData();
    fd.append("ownerType", input.ownerType);
    fd.append("ownerId", input.ownerId);
    fd.append("kind", input.kind);
    fd.append("file", input.file, input.fileName);
    xhr.send(fd);
  });
}

// ---------------------------------------------------------------------------
// Perkecil foto sebelum upload
// ---------------------------------------------------------------------------
export const MAX_IMAGE_SIDE = 1600;
export const JPEG_QUALITY = 0.8;

export interface PreparedFile {
  blob: Blob;
  name: string;
  /** true bila foto diperkecil / diubah ke JPEG di browser. */
  converted: boolean;
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  await img.decode();
  return img;
}

const asJpgName = (name: string) => `${name.replace(/\.[^./\\]*$/, "") || "foto"}.jpg`;

/**
 * Foto diperkecil ke sisi terpanjang 1600 px lalu disimpan ulang sebagai JPEG (kualitas 0.8).
 * Metadata EXIF (termasuk lokasi GPS) ikut terbuang. PDF dan format yang tidak bisa dibaca
 * browser (mis. HEIC di Chrome) dikirim apa adanya; server tetap memeriksa jenis file.
 */
export async function prepareForUpload(file: File): Promise<PreparedFile> {
  const original: PreparedFile = { blob: file, name: file.name || "lampiran", converted: false };
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return original;

  const url = URL.createObjectURL(file);
  try {
    let img: HTMLImageElement;
    try {
      img = await loadImage(url);
    } catch {
      return original;
    }
    if (!img.naturalWidth || !img.naturalHeight) return original;
    const { width, height } = scaleToFit(img.naturalWidth, img.naturalHeight, MAX_IMAGE_SIDE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    // Latar putih untuk PNG transparan (JPEG tidak punya alpha)
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", JPEG_QUALITY));
    if (!blob) return original;
    const shrunk = width < img.naturalWidth || height < img.naturalHeight;
    // Foto kecil yang hasil JPEG-nya malah lebih besar: pakai file asli
    if (!shrunk && blob.size >= file.size) return original;
    return { blob, name: asJpgName(file.name), converted: true };
  } finally {
    URL.revokeObjectURL(url);
  }
}
