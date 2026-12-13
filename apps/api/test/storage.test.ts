/** Uji adapter penyimpanan disk lokal di folder temp (bukan storage/ asli). */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalStorage, isValidStorageKey, newStorageKey, StorageKeyError, type StorageAdapter } from "../src/lib/storage";

let root: string;
let storage: StorageAdapter;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "omvi-storage-unit-"));
  storage = createLocalStorage(root);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const readAll = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());

describe("kunci penyimpanan", () => {
  it("folder per bulan (WIB) + UUID acak + ekstensi", () => {
    const key = newStorageKey("jpg", new Date("2026-12-31T18:00:00Z"));
    expect(key).toMatch(/^2027-01\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/);
    expect(isValidStorageKey(key)).toBe(true);
    expect(newStorageKey("pdf")).not.toBe(newStorageKey("pdf"));
  });

  it("kunci di luar pola ditolak", () => {
    const uuid = "0b0e7c9a-1111-4222-8333-444455556666";
    for (const bad of [
      "",
      `../${uuid}.jpg`,
      `2026-12/../../${uuid}.jpg`,
      `2026-12\\..\\${uuid}.jpg`,
      `/2026-12/${uuid}.jpg`,
      `C:/2026-12/${uuid}.jpg`,
      `2026-13/${uuid}.jpg`,
      `2026-12/${uuid}.html`,
      `2026-12/${uuid.toUpperCase()}.jpg`,
      `2026-12/${uuid}.jpg/..`,
      "2026-12/foto.jpg",
    ]) {
      expect(isValidStorageKey(bad), bad).toBe(false);
    }
  });
});

describe("adapter disk lokal", () => {
  const data = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

  it("put menulis atomik tanpa sisa file sementara, stream membaca kembali", async () => {
    const stored = await storage.put(data, { ext: "jpg", contentType: "image/jpeg" });
    expect(stored.size).toBe(data.length);
    expect(isValidStorageKey(stored.key)).toBe(true);
    expect(new Uint8Array(await readFile(join(root, ...stored.key.split("/"))))).toEqual(data);

    const month = stored.key.split("/")[0]!;
    const files = await readdir(join(root, month));
    expect(files.filter((f) => f.endsWith(".tmp"))).toEqual([]);

    const s = await storage.stream(stored.key);
    expect(s?.size).toBe(data.length);
    expect(await readAll(s!.body)).toEqual(data);
  });

  it("file yang tidak ada: stream null, delete tidak error", async () => {
    const missing = newStorageKey("png");
    expect(await storage.stream(missing)).toBeNull();
    await expect(storage.delete(missing)).resolves.toBeUndefined();
  });

  it("delete menghapus file", async () => {
    const stored = await storage.put(data, { ext: "jpg", contentType: "image/jpeg" });
    await storage.delete(stored.key);
    expect(await storage.stream(stored.key)).toBeNull();
  });

  it("path traversal ditolak sebelum menyentuh disk", async () => {
    // File "rahasia" di luar root tidak boleh terbaca lewat kunci apa pun
    const outside = join(root, "..", `omvi-luar-${Date.now()}.jpg`);
    await writeFile(outside, "rahasia");
    try {
      for (const key of ["../" + outside.split(/[\\/]/).pop(), outside, "2026-12/../../x.jpg"]) {
        await expect(storage.stream(key)).rejects.toBeInstanceOf(StorageKeyError);
        await expect(storage.delete(key)).rejects.toBeInstanceOf(StorageKeyError);
      }
    } finally {
      await rm(outside, { force: true });
    }
  });
});
