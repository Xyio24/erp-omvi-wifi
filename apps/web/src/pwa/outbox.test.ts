import { describe, expect, it, vi } from "vitest";
import {
  backoffMs,
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  classifyHttp,
  collectLocalRefs,
  effectiveStatus,
  isLocalRef,
  localRef,
  Outbox,
  pendingLabel,
  resolveLocalRefs,
  SENDING_STALE_MS,
  summarizeOutbox,
  type OutboxItem,
  type OutboxOp,
  type OutboxStore,
  type SendResult,
} from "./outbox";

// Foto, ID, dan data di bawah ini fiktif.
const WO_A = "11111111-1111-4111-8111-111111111111";
const WO_B = "22222222-2222-4222-8222-222222222222";

class MemoryStore implements OutboxStore {
  items = new Map<string, OutboxItem>();
  uploaded = new Map<string, string>();
  async list() {
    return [...this.items.values()].sort((a, b) => a.seq - b.seq);
  }
  async put(item: OutboxItem) {
    this.items.set(item.id, structuredClone(item));
  }
  async delete(id: string) {
    this.items.delete(id);
  }
  async getUploaded(localId: string) {
    return this.uploaded.get(localId);
  }
  async setUploaded(localId: string, attachmentId: string) {
    this.uploaded.set(localId, attachmentId);
  }
}

interface Call {
  woId: string;
  op: OutboxOp;
  key: string;
}

function setup(responder: (item: OutboxItem, op: OutboxOp, n: number) => SendResult | Promise<SendResult> = () => ({ kind: "ok" })) {
  const store = new MemoryStore();
  const calls: Call[] = [];
  const clock = { t: 1_000_000 };
  let id = 0;
  const done: OutboxItem[] = [];
  let changes = 0;
  const outbox = new Outbox(
    store,
    async (item, op) => {
      calls.push({ woId: item.woId, op, key: item.idempotencyKey });
      return responder(item, op, calls.length);
    },
    { now: () => clock.t, newId: () => `id-${++id}`, onDone: (i) => void done.push(i), onChange: () => void changes++ },
  );
  return { store, outbox, calls, clock, done, changes: () => changes };
}

const enq = (o: Outbox, woId: string, op: OutboxOp) => o.enqueue({ woId, woCode: woId === WO_A ? "WO-A" : "WO-B", op });
const submission = { final: { photoHouseIds: [localRef("p1")] } };

describe("antrean: urutan & idempotensi", () => {
  it("mengirim berurutan sesuai antrean (foto sebelum hasil)", async () => {
    const { outbox, calls } = setup((_i, op) => (op.type === "upload" ? { kind: "ok", attachmentId: "att-1" } : { kind: "ok" }));
    await enq(outbox, WO_A, { type: "start" });
    await enq(outbox, WO_A, { type: "upload", kind: "house", localId: "p1", fileName: "a.jpg" });
    await enq(outbox, WO_A, { type: "submit", submission });
    const r = await outbox.flush();
    expect(r).toEqual({ sent: 3, remaining: 0, stopped: null });
    expect(calls.map((c) => c.op.type)).toEqual(["start", "upload", "submit"]);
  });

  it("mengganti rujukan foto lokal dengan ID lampiran hasil unggah saat kirim", async () => {
    const { outbox, calls } = setup((_i, op) => (op.type === "upload" ? { kind: "ok", attachmentId: "att-1" } : { kind: "ok" }));
    await enq(outbox, WO_A, { type: "upload", kind: "house", localId: "p1", fileName: "a.jpg" });
    await enq(outbox, WO_A, { type: "submit", submission });
    await outbox.flush();
    const sent = calls.find((c) => c.op.type === "submit")!.op as Extract<OutboxOp, { type: "submit" }>;
    expect(sent.submission).toEqual({ final: { photoHouseIds: ["att-1"] } });
  });

  it("Idempotency-Key tetap sama di setiap percobaan ulang dan unik per item", async () => {
    let n = 0;
    const { outbox, calls, clock } = setup(() => (++n < 3 ? { kind: "retry", error: "Tidak ada sinyal" } : { kind: "ok" }));
    const a = await enq(outbox, WO_A, { type: "start" });
    const b = await enq(outbox, WO_B, { type: "start" });
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
    await outbox.flush(); // a gagal (retry), b gagal (retry)
    clock.t += backoffMs(1);
    await outbox.flush(); // a ok? (n=3) ...
    clock.t += backoffMs(2);
    await outbox.flush();
    const keysA = calls.filter((c) => c.woId === WO_A).map((c) => c.key);
    expect(keysA.length).toBeGreaterThan(1);
    expect(new Set(keysA)).toEqual(new Set([a.idempotencyKey]));
  });

  it("WO berbeda tidak saling menunggu: kegagalan WO A tidak menahan WO B", async () => {
    const { outbox, calls } = setup((item) => (item.woId === WO_A ? { kind: "retry", error: "putus" } : { kind: "ok" }));
    await enq(outbox, WO_A, { type: "start" });
    await enq(outbox, WO_A, { type: "save", submission: {} });
    await enq(outbox, WO_B, { type: "start" });
    const r = await outbox.flush();
    // A: hanya item pertama dicoba (item berikutnya WO sama ditahan), B terkirim
    expect(calls.filter((c) => c.woId === WO_A)).toHaveLength(1);
    expect(calls.filter((c) => c.woId === WO_B)).toHaveLength(1);
    expect(r.sent).toBe(1);
    expect(r.remaining).toBe(2);
  });
});

describe("antrean: backoff & percobaan ulang", () => {
  it("backoff eksponensial dengan batas atas", () => {
    expect(backoffMs(0)).toBe(0);
    expect(backoffMs(1)).toBe(BACKOFF_BASE_MS);
    expect(backoffMs(2)).toBe(BACKOFF_BASE_MS * 2);
    expect(backoffMs(3)).toBe(BACKOFF_BASE_MS * 4);
    expect(backoffMs(50)).toBe(BACKOFF_MAX_MS);
  });

  it("gangguan sementara dijadwalkan ulang dan belum dicoba sebelum waktunya", async () => {
    const { outbox, calls, clock, store } = setup(() => ({ kind: "retry", error: "Tidak ada sinyal" }));
    await enq(outbox, WO_A, { type: "start" });
    await outbox.flush();
    expect(calls).toHaveLength(1);
    const [item] = await store.list();
    expect(item).toMatchObject({ status: "pending", attempts: 1, lastError: "Tidak ada sinyal", nextAttemptAt: clock.t + backoffMs(1) });
    await outbox.flush(); // belum waktunya
    expect(calls).toHaveLength(1);
    clock.t += backoffMs(1);
    await outbox.flush();
    expect(calls).toHaveLength(2);
    expect((await store.list())[0]!.nextAttemptAt).toBe(clock.t + backoffMs(2));
  });

  it("exception dari pengirim diperlakukan sebagai gangguan sementara", async () => {
    const { outbox, store } = setup(() => {
      throw new Error("boom");
    });
    await enq(outbox, WO_A, { type: "start" });
    await outbox.flush();
    expect((await store.list())[0]).toMatchObject({ status: "pending", attempts: 1, lastError: "boom" });
  });

  it("retryAllNow memajukan semua yang menunggu backoff", async () => {
    const { outbox, calls, store } = setup((_i, _o, n) => (n === 1 ? { kind: "retry", error: "x" } : { kind: "ok" }));
    await enq(outbox, WO_A, { type: "start" });
    await outbox.flush();
    await outbox.retryAllNow();
    expect((await store.list())[0]!.nextAttemptAt).toBeLessThanOrEqual(Date.now() + 1_000_000_000);
    await outbox.flush();
    expect(calls).toHaveLength(2);
  });

  it("flush bersamaan hanya menjalankan satu putaran", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { outbox, calls } = setup(async () => {
      await gate;
      return { kind: "ok" };
    });
    await enq(outbox, WO_A, { type: "start" });
    const p1 = outbox.flush();
    const p2 = outbox.flush();
    expect(p2).toBe(p1);
    release();
    await p1;
    expect(calls).toHaveLength(1);
  });
});

describe("antrean: konflik & penolakan", () => {
  it("konflik (WO dibatalkan) menahan item berikutnya WO itu, draf/WO lain aman", async () => {
    const { outbox, calls, store } = setup((item) => (item.woId === WO_A ? { kind: "conflict", error: "WO dibatalkan" } : { kind: "ok" }));
    await enq(outbox, WO_A, { type: "start" });
    await enq(outbox, WO_A, { type: "submit", submission: {} });
    await enq(outbox, WO_B, { type: "start" });
    await outbox.flush();
    const items = await store.list();
    expect(items.map((i) => [i.woId, i.op.type, i.status])).toEqual([
      [WO_A, "start", "conflict"],
      [WO_A, "submit", "pending"],
    ]);
    expect(calls.map((c) => c.woId)).toEqual([WO_A, WO_B]);
    // Dicoba ulang otomatis tidak terjadi untuk item bentrok
    await outbox.flush();
    expect(calls).toHaveLength(2);
  });

  it("data ditolak (400) menjadi 'failed' dan tidak diulang otomatis; retry manual mengaktifkan lagi", async () => {
    let n = 0;
    const { outbox, calls, store } = setup(() => (++n === 1 ? { kind: "invalid", error: "Data belum lengkap: SN ONT" } : { kind: "ok" }));
    const item = await enq(outbox, WO_A, { type: "submit", submission: {} });
    await outbox.flush();
    expect((await store.list())[0]).toMatchObject({ status: "failed", lastError: "Data belum lengkap: SN ONT" });
    await outbox.flush();
    expect(calls).toHaveLength(1);
    await outbox.retry(item.id);
    const r = await outbox.flush();
    expect(r.sent).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it("401 menghentikan semua pengiriman sampai login ulang, item tetap utuh", async () => {
    const { outbox, calls, store } = setup(() => ({ kind: "auth", error: "Silakan login" }));
    await enq(outbox, WO_A, { type: "start" });
    await enq(outbox, WO_B, { type: "start" });
    const r = await outbox.flush();
    expect(r.stopped).toBe("auth");
    expect(calls).toHaveLength(1);
    expect(await store.list()).toHaveLength(2);
    expect((await store.list())[0]).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("kiriman baru menggantikan save/submit lama (termasuk yang bentrok) milik WO itu", async () => {
    const { outbox, store } = setup(() => ({ kind: "conflict", error: "x" }));
    await enq(outbox, WO_A, { type: "submit", submission: { v: 1 } });
    await outbox.flush();
    expect((await store.list())[0]!.status).toBe("conflict");
    await enq(outbox, WO_A, { type: "submit", submission: { v: 2 } });
    const items = await store.list();
    expect(items).toHaveLength(1);
    expect(items[0]!.op).toEqual({ type: "submit", submission: { v: 2 } });
    expect(items[0]!.status).toBe("pending");
  });

  it("save yang menunggu digantikan snapshot terbaru; start ganda digabung", async () => {
    const { outbox, store } = setup();
    await enq(outbox, WO_A, { type: "start" });
    await enq(outbox, WO_A, { type: "start" });
    await enq(outbox, WO_A, { type: "save", submission: { v: 1 } });
    await enq(outbox, WO_A, { type: "save", submission: { v: 2 } });
    const ops = (await store.list()).map((i) => i.op);
    expect(ops).toEqual([{ type: "start" }, { type: "save", submission: { v: 2 } }]);
  });

  it("item yang sedang dikirim tidak dihapus oleh kiriman baru; yang baru menyusul sesudahnya", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { outbox, store, calls } = setup(async (_i, op) => {
      if (op.type === "submit") await gate;
      return { kind: "ok" };
    });
    await enq(outbox, WO_A, { type: "submit", submission: { v: 1 } });
    const flushing = outbox.flush();
    // beri kesempatan pengirim mulai (item sudah ditandai "sedang dikirim")
    await vi.waitFor(async () => expect((await store.list())[0]?.sendingSince).toBeTruthy());
    const later = await enq(outbox, WO_A, { type: "save", submission: { v: 2 } });
    const items = await store.list();
    expect(items.map((i) => i.op.type)).toEqual(["submit", "save"]);
    expect(later.seq).toBeGreaterThan(items[0]!.seq);
    release();
    await flushing;
    // submit terkirim sekali dan dihapus oleh dirinya sendiri; save baru tetap utuh di antrean
    expect(calls.filter((c) => c.op.type === "submit")).toHaveLength(1);
    expect((await store.list()).map((i) => i.op.type)).toEqual(["save"]);
  });

  it("item 'sedang dikirim' yang macet (proses mati) tidak menahan selamanya dan boleh digantikan", async () => {
    const { outbox, store, clock, calls } = setup();
    const it1 = await enq(outbox, WO_A, { type: "submit", submission: { v: 1 } });
    await store.put({ ...it1, sendingSince: clock.t });
    await outbox.flush();
    expect(calls).toHaveLength(0); // masih dianggap berjalan
    clock.t += SENDING_STALE_MS + 1;
    await enq(outbox, WO_A, { type: "submit", submission: { v: 2 } });
    const items = await store.list();
    expect(items).toHaveLength(1);
    expect(items[0]!.op).toEqual({ type: "submit", submission: { v: 2 } });
  });

  it("enqueue bersamaan (dua tab) menghasilkan seq yang unik meski penyimpanan lambat", async () => {
    const { outbox, store } = setup();
    const slowList = store.list.bind(store);
    store.list = async () => {
      const r = await slowList();
      await new Promise((res) => setTimeout(res, 5));
      return r;
    };
    await Promise.all([
      enq(outbox, WO_A, { type: "upload", kind: "house", localId: "p1", fileName: "a.jpg" }),
      enq(outbox, WO_A, { type: "upload", kind: "house", localId: "p2", fileName: "b.jpg" }),
      enq(outbox, WO_B, { type: "start" }),
    ]);
    store.list = slowList;
    const seqs = (await store.list()).map((i) => i.seq);
    expect(new Set(seqs).size).toBe(3);
  });

  it("onDone dipanggil per item yang terkirim dan onChange hanya saat ada perubahan", async () => {
    const { outbox, done, changes } = setup();
    await enq(outbox, WO_A, { type: "start" });
    const before = changes();
    await outbox.flush();
    expect(done.map((i) => i.op.type)).toEqual(["start"]);
    expect(changes()).toBeGreaterThan(before);
    const settled = changes();
    await outbox.flush(); // antrean kosong: tidak ada perubahan
    expect(changes()).toBe(settled);
  });

  it("discard membuang item dan mengembalikannya", async () => {
    const { outbox, store } = setup();
    const it = await enq(outbox, WO_A, { type: "start" });
    expect((await outbox.discard(it.id))?.id).toBe(it.id);
    expect(await store.list()).toHaveLength(0);
    expect(await outbox.discard("tidak-ada")).toBeUndefined();
  });

  it("foto yang tidak pernah terunggah dibuang dari isi kiriman (server yang menolak bila wajib)", async () => {
    const { outbox, calls } = setup();
    await enq(outbox, WO_A, { type: "submit", submission });
    await outbox.flush();
    expect((calls[0]!.op as Extract<OutboxOp, { type: "submit" }>).submission).toEqual({ final: { photoHouseIds: [] } });
  });
});

describe("klasifikasi respons HTTP", () => {
  it.each([
    [0, "", "retry"],
    [401, "", "auth"],
    [408, "", "retry"],
    [429, "", "retry"],
    [500, "", "retry"],
    [503, "", "retry"],
    [409, "Permintaan dengan kunci ini sedang diproses; coba lagi sebentar", "retry"],
    [409, "Hasil tidak bisa diisi saat work order berstatus \"Dibatalkan\"", "conflict"],
    [403, "", "conflict"],
    [404, "", "conflict"],
    [400, "Data belum lengkap", "invalid"],
    [413, "", "invalid"],
    [415, "", "invalid"],
  ])("status %i %s -> %s", (status, msg, expected) => {
    expect(classifyHttp(status, msg)).toBe(expected);
  });
});

describe("rujukan foto lokal", () => {
  it("mengenali & mengumpulkan rujukan di kedalaman mana pun", () => {
    expect(isLocalRef(localRef("abc"))).toBe(true);
    expect(isLocalRef("abc")).toBe(false);
    const sub = { a: [localRef("1"), "uuid"], b: { c: { d: [localRef("2"), localRef("1")] } } };
    expect(collectLocalRefs(sub).sort()).toEqual(["1", "2"]);
  });

  it("resolveLocalRefs mengganti yang ada dan melaporkan yang hilang", () => {
    const r = resolveLocalRefs({ a: [localRef("1"), localRef("2"), "x"] }, new Map([["1", "att-1"]]));
    expect(r.value).toEqual({ a: ["att-1", "x"] });
    expect(r.dropped).toEqual(["2"]);
  });
});

describe("ringkasan & status efektif", () => {
  const item = (op: OutboxOp, status: OutboxItem["status"] = "pending"): OutboxItem => ({
    id: Math.random().toString(),
    seq: 1,
    woId: WO_A,
    woCode: "WO-A",
    op,
    idempotencyKey: "k",
    status,
    attempts: 0,
    nextAttemptAt: 0,
    lastError: null,
    createdAt: 0,
  });

  it("menghitung & memberi label ('3 menunggu sinyal')", () => {
    const items = [item({ type: "start" }), item({ type: "save", submission: {} }), item({ type: "start" }), item({ type: "submit", submission: {} }, "conflict"), item({ type: "upload", kind: "k", localId: "l", fileName: "f" }, "failed")];
    const s = summarizeOutbox(items);
    expect(s).toEqual({ total: 5, pending: 3, failed: 1, conflict: 1 });
    expect(pendingLabel(s)).toBe("3 menunggu sinyal · 1 bentrok · 1 ditolak");
    expect(pendingLabel(summarizeOutbox([]))).toBeNull();
  });

  it("start tertunda = sedang dikerjakan; submit tertunda = menunggu validasi; bentrok tidak menimpa", () => {
    expect(effectiveStatus("assigned", [item({ type: "start" })])).toBe("in_progress");
    expect(effectiveStatus("assigned", [])).toBe("assigned");
    expect(effectiveStatus("in_progress", [item({ type: "submit", submission: {} })])).toBe("submitted");
    expect(effectiveStatus("assigned", [item({ type: "start" }, "conflict")])).toBe("assigned");
    expect(effectiveStatus("cancelled", [])).toBe("cancelled");
  });
});
