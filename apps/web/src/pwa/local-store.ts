/**
 * Penyimpanan lokal teknisi di IndexedDB: draf per WO, foto lokal, hasil unggah foto, dan implementasi OutboxStore.
 */
import { idbAll, idbClearAll, idbDelete, idbGet, idbPut } from "./idb";
import type { OutboxItem, OutboxStore } from "./outbox";

export interface DraftRecord {
  woId: string;
  woCode: string;
  type: string;
  /** Nilai isian (bentuk Draft di submission-form). Foto lokal berupa "local:<id>". */
  values: Record<string, unknown>;
  step: number;
  /** updatedAt WO di server saat draf dibuat, untuk mendeteksi WO yang berubah. */
  baseUpdatedAt: string | null;
  updatedAt: number;
}

export interface PhotoRecord {
  woId: string;
  kind: string;
  fileName: string;
  blob: Blob;
  createdAt: number;
}

export const draftStore = {
  get: (woId: string) => idbGet<DraftRecord>("drafts", woId),
  put: (d: DraftRecord) => idbPut("drafts", d.woId, d),
  delete: (woId: string) => idbDelete("drafts", woId),
  all: async () => (await idbAll<DraftRecord>("drafts")).map((x) => x.value),
};

export const photoStore = {
  get: (localId: string) => idbGet<PhotoRecord>("photos", localId),
  put: (localId: string, p: PhotoRecord) => idbPut("photos", localId, p),
  delete: (localId: string) => idbDelete("photos", localId),
  /** Semua foto lokal milik satu WO. */
  async forWo(woId: string): Promise<{ localId: string; record: PhotoRecord }[]> {
    return (await idbAll<PhotoRecord>("photos")).filter((x) => x.value.woId === woId).map((x) => ({ localId: x.key, record: x.value }));
  },
  async deleteForWo(woId: string): Promise<void> {
    for (const p of await this.forWo(woId)) await idbDelete("photos", p.localId);
  },
};

const UPLOADED_PREFIX = "uploaded:";

export const idbOutboxStore: OutboxStore = {
  async list() {
    const rows = await idbAll<OutboxItem>("outbox");
    return rows.map((r) => r.value).sort((a, b) => a.seq - b.seq);
  },
  put: (item) => idbPut("outbox", item.id, item),
  delete: (id) => idbDelete("outbox", id),
  getUploaded: (localId) => idbGet<string>("meta", `${UPLOADED_PREFIX}${localId}`),
  setUploaded: (localId, attachmentId) => idbPut("meta", `${UPLOADED_PREFIX}${localId}`, attachmentId),
};

/** Bersihkan data lokal sebuah WO setelah hasilnya terkirim: draf, foto lokal, hasil unggah. */
export async function clearWoLocalData(woId: string, localIds: readonly string[]): Promise<void> {
  await draftStore.delete(woId);
  await photoStore.deleteForWo(woId);
  for (const id of localIds) await idbDelete("meta", `${UPLOADED_PREFIX}${id}`);
}

/** Identitas terakhir yang dikenal (untuk membuka PWA saat offline); bukan token sesi. */
export const cachedMe = {
  get: () => idbGet<unknown>("meta", "me"),
  put: (me: unknown) => idbPut("meta", "me", me),
};

export async function hasLocalData(): Promise<{ drafts: number; outbox: number }> {
  const [drafts, outbox] = await Promise.all([draftStore.all(), idbOutboxStore.list()]);
  return { drafts: drafts.length, outbox: outbox.length };
}

/** Hapus SEMUA data lokal (keluar akun, setelah konfirmasi). */
export const wipeLocalData = idbClearAll;
