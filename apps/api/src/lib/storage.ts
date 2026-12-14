/**
 * Penyimpanan file upload (foto lapangan, KTP, bukti transfer).
 *
 * Antarmuka StorageAdapter sengaja kecil (put / stream / delete) supaya nanti bisa diganti
 * backend S3-compatible (MinIO, Cloudflare R2, ...) tanpa mengubah route: kunci penyimpanan
 * sudah berbentuk object key ("2026-12/<uuid>.jpg").
 *
 * Aturan keamanan:
 * - Kunci SELALU dibuat server (folder per bulan + UUID acak). Nama file dari klien tidak
 *   pernah dipakai sebagai path.
 * - Setiap kunci divalidasi dengan pola ketat & dicek tetap di dalam folder root (anti path traversal).
 * - Penulisan atomik: tulis ke file sementara di folder yang sama, fsync, lalu rename.
 */
import { todayLocal, UPLOAD_FILE_TYPES, type UploadFileExt } from "@omvi/core";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, unlink, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";

export interface StoredFile {
  /** Kunci penyimpanan, mis. "2026-12/0b0e…-….jpg". Simpan di attachments.storage_key. */
  key: string;
  size: number;
}

export interface FileStream {
  body: ReadableStream<Uint8Array>;
  size: number;
}

export interface StorageAdapter {
  readonly driver: "local";
  /** Simpan isi file dengan nama acak. contentType dipakai backend S3 (disk lokal mengabaikannya). */
  put(data: Uint8Array, meta: { ext: UploadFileExt; contentType: string }): Promise<StoredFile>;
  /** Stream isi file; null bila file tidak ada. */
  stream(key: string): Promise<FileStream | null>;
  /** Hapus file; tidak error bila file sudah tidak ada. */
  delete(key: string): Promise<void>;
}

const EXTENSIONS = [...new Set(Object.values(UPLOAD_FILE_TYPES).map((t) => t.ext))].join("|");
const KEY_PATTERN = new RegExp(`^\\d{4}-(0[1-9]|1[0-2])/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(${EXTENSIONS})$`);

export function isValidStorageKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

/** Kunci baru: folder bulan (WIB) + UUID acak + ekstensi hasil deteksi magic bytes. */
export function newStorageKey(ext: UploadFileExt, now: Date = new Date()): string {
  return `${todayLocal(now).slice(0, 7)}/${randomUUID()}.${ext}`;
}

export class StorageKeyError extends Error {
  constructor() {
    super("Kunci penyimpanan tidak valid");
    this.name = "StorageKeyError";
  }
}

const isNotFound = (e: unknown) => {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** Adapter disk lokal. rootDir dibuat otomatis saat file pertama disimpan. */
export function createLocalStorage(rootDir: string): StorageAdapter {
  const root = resolve(rootDir);

  function pathOf(key: string): string {
    if (!isValidStorageKey(key)) throw new StorageKeyError();
    const full = resolve(root, ...key.split("/"));
    const rel = relative(root, full);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new StorageKeyError();
    return full;
  }

  return {
    driver: "local",

    async put(data, { ext }) {
      const key = newStorageKey(ext);
      const target = pathOf(key);
      const dir = dirname(target);
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `.${randomUUID()}.tmp`);
      try {
        const fh = await open(tmp, "wx", 0o640);
        try {
          await fh.writeFile(data);
          await fh.sync();
        } finally {
          await fh.close();
        }
        await rename(tmp, target);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
      return { key, size: data.byteLength };
    },

    async stream(key) {
      const path = pathOf(key);
      let fh: FileHandle;
      try {
        fh = await open(path, "r");
      } catch (e) {
        if (isNotFound(e)) return null;
        throw e;
      }
      try {
        const info = await fh.stat();
        if (!info.isFile()) {
          await fh.close();
          return null;
        }
        // Handle ditutup otomatis saat stream selesai / dibatalkan
        const body = Readable.toWeb(fh.createReadStream()) as unknown as ReadableStream<Uint8Array>;
        return { body, size: info.size };
      } catch (e) {
        await fh.close();
        throw e;
      }
    },

    async delete(key) {
      try {
        await unlink(pathOf(key));
      } catch (e) {
        if (!isNotFound(e)) throw e;
      }
    },
  };
}
