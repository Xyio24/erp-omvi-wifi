/** Ambil foto dari kamera/galeri: perkecil di browser (maks. 1600 px, JPEG 0.8) lalu simpan ke IndexedDB. */
import { jpegName, PHOTO_JPEG_QUALITY, planResize, shouldUseCompressed } from "./image";
import { localRef } from "./outbox";
import { photoStore } from "./local-store";

export interface CompressedPhoto {
  blob: Blob;
  fileName: string;
}

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close(): void } | null> {
  try {
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    }
  } catch {
    // jatuh ke <img>
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => undefined };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Format yang tidak bisa dibaca browser (mis. HEIC di Chrome) dikirim apa adanya; server memeriksa isinya. */
export async function compressPhoto(file: File): Promise<CompressedPhoto> {
  const original: CompressedPhoto = { blob: file, fileName: file.name || "foto" };
  const img = await decode(file);
  if (!img) return original;
  try {
    const plan = planResize(img.width, img.height);
    if (!plan) return original;
    const canvas = document.createElement("canvas");
    canvas.width = plan.width;
    canvas.height = plan.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, plan.width, plan.height);
    ctx.drawImage(img.source, 0, 0, plan.width, plan.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", PHOTO_JPEG_QUALITY));
    if (!blob || !shouldUseCompressed(plan, blob.size, file.size)) return original;
    return { blob, fileName: jpegName(file.name) };
  } finally {
    img.close();
  }
}

function newLocalId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Simpan foto terkompres ke IndexedDB; mengembalikan rujukan "local:<id>" untuk dimasukkan ke draf. */
export async function storeLocalPhoto(woId: string, kind: string, photo: CompressedPhoto): Promise<{ localId: string; ref: string }> {
  const localId = newLocalId();
  await photoStore.put(localId, { woId, kind, fileName: photo.fileName, blob: photo.blob, createdAt: Date.now() });
  return { localId, ref: localRef(localId) };
}

export { newLocalId };
