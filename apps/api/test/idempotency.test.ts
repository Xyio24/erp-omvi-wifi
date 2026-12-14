/**
 * Uji Idempotency-Key (PWA teknisi): mulai/simpan/kirim WO dan unggah foto yang diulang saat sinyal putus
 * tidak boleh membuat duplikat. Termasuk RBAC, validasi kunci, kunci yang macet, dan field baru di daftar WO.
 * Data fiktif: email idem-*@test.local, WO "WO-IDEM-xxxx", koordinat sekitar Monas.
 */
import { and, attachments, eq, idempotencyKeys, inArray, like, staff, staffRoles, user as userTable, workOrderAssignees, workOrderEvents, workOrders } from "@omvi/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { storage } from "../src/lib/attachments";
import { ORIGIN, makeUser } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

interface Session {
  json(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Response>;
  upload(fields: Record<string, string>, file: Uint8Array<ArrayBuffer>, headers?: Record<string, string>): Promise<Response>;
}

async function session(email: string): Promise<Session> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: "rahasia-uji-123" }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return {
    json: (path, init = {}) =>
      Promise.resolve(
        app.request(path, {
          method: init.method ?? "GET",
          headers: { cookie, origin: ORIGIN, "content-type": "application/json", ...init.headers },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
        }),
      ),
    upload: (fields, file, headers = {}) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      fd.append("file", new File([file], "foto.jpg", { type: "image/jpeg" }));
      return Promise.resolve(app.request("/api/attachments", { method: "POST", headers: { cookie, origin: ORIGIN, ...headers }, body: fd }));
    },
  };
}

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff, 0xd9]);

const EMAILS = {
  tech: "idem-tech@test.local",
  techB: "idem-techb@test.local",
  admin: "idem-admin@test.local",
  sales: "idem-sales@test.local",
};
const PLANNED = { lat: -6.1742, lng: 106.8271 };

let tech: Session;
let techB: Session;
let admin: Session;
let sales: Session;
const wo = { a: "", b: "", c: "", rk: "", other: "" };
const key = (n: string) => `idem-test-${n}-${Math.random().toString(36).slice(2, 10)}`;

async function staffIdOf(email: string): Promise<string> {
  const [row] = await db
    .select({ id: staff.id })
    .from(staff)
    .innerJoin(userTable, eq(userTable.id, staff.userId))
    .where(eq(userTable.email, email));
  return row!.id;
}

async function makeWo(code: string, extra: Partial<typeof workOrders.$inferInsert>, assignTo: string[]): Promise<string> {
  const [row] = await db
    .insert(workOrders)
    .values({ code, type: "open_area", title: `Survei ${code}`, status: "assigned", payload: { proposedName: "Area Contoh" }, ...extra })
    .returning();
  if (assignTo.length) await db.insert(workOrderAssignees).values(assignTo.map((staffId) => ({ workOrderId: row!.id, staffId })));
  return row!.id;
}

beforeAll(async () => {
  await makeUser(EMAILS.tech, ["teknisi"]);
  await makeUser(EMAILS.techB, ["teknisi"]);
  await makeUser(EMAILS.admin, ["admin"]);
  await makeUser(EMAILS.sales, ["sales"]);
  [tech, techB, admin, sales] = await Promise.all([session(EMAILS.tech), session(EMAILS.techB), session(EMAILS.admin), session(EMAILS.sales)]);
  const techStaff = await staffIdOf(EMAILS.tech);
  const techBStaff = await staffIdOf(EMAILS.techB);
  wo.a = await makeWo("WO-IDEM-0001", {}, [techStaff]);
  wo.b = await makeWo("WO-IDEM-0002", {}, [techStaff]);
  wo.c = await makeWo("WO-IDEM-0003", {}, [techStaff]);
  wo.rk = await makeWo("WO-IDEM-0004", { type: "build_rk", payload: { areaId: null, rkNo: 1, plannedLocation: PLANNED } }, [techStaff]);
  wo.other = await makeWo("WO-IDEM-0005", {}, [techBStaff]);
});

afterAll(async () => {
  const keys = await db
    .select({ storageKey: attachments.storageKey })
    .from(attachments)
    .where(inArray(attachments.ownerId, Object.values(wo)));
  for (const k of keys) if (k.storageKey) await storage.delete(k.storageKey).catch(() => undefined);
  await db.delete(attachments).where(inArray(attachments.ownerId, Object.values(wo)));
  await db.delete(workOrders).where(like(workOrders.code, "WO-IDEM-%"));
  const users = await db.select({ id: userTable.id }).from(userTable).where(like(userTable.email, "idem-%@test.local"));
  const userIds = users.map((u) => u.id);
  if (userIds.length) {
    await db.delete(idempotencyKeys).where(inArray(idempotencyKeys.userId, userIds));
    const staffRows = await db.select({ id: staff.id }).from(staff).where(inArray(staff.userId, userIds));
    const staffIds = staffRows.map((s) => s.id);
    if (staffIds.length) {
      await db.delete(staffRoles).where(inArray(staffRoles.staffId, staffIds));
      await db.delete(staff).where(inArray(staff.id, staffIds));
    }
    await db.delete(userTable).where(inArray(userTable.id, userIds));
  }
  await pool.end();
});

const eventCount = async (woId: string) => (await db.select().from(workOrderEvents).where(eq(workOrderEvents.workOrderId, woId))).length;

describe("Idempotency-Key: mulai kerja", () => {
  it("kunci sama: hasil pertama dikembalikan, status & riwayat tidak berubah dua kali", async () => {
    const k = key("start");
    const first = await tech.json(`/api/work-orders/${wo.a}/start`, { method: "POST", headers: { "Idempotency-Key": k } });
    expect(first.status).toBe(200);
    expect(first.headers.get("idempotent-replay")).toBeNull();
    const body1 = await j(first);
    expect(body1.status).toBe("in_progress");
    const events = await eventCount(wo.a);

    const replay = await tech.json(`/api/work-orders/${wo.a}/start`, { method: "POST", headers: { "Idempotency-Key": k } });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect(await j(replay)).toEqual(body1);
    expect(await eventCount(wo.a)).toBe(events);
  });

  it("tanpa kunci perilaku lama tetap: start kedua ditolak 409", async () => {
    const again = await tech.json(`/api/work-orders/${wo.a}/start`, { method: "POST" });
    expect(again.status).toBe(409);
  });

  it("kunci yang sama untuk WO lain ditolak 409 (kunci terikat ke satu permintaan)", async () => {
    const k = key("scope");
    expect((await tech.json(`/api/work-orders/${wo.b}/start`, { method: "POST", headers: { "Idempotency-Key": k } })).status).toBe(200);
    const other = await tech.json(`/api/work-orders/${wo.c}/start`, { method: "POST", headers: { "Idempotency-Key": k } });
    expect(other.status).toBe(409);
    expect((await j(other)).error).toMatch(/dipakai untuk permintaan lain/);
    // WO lain tidak ikut dimulai
    const [c] = await db.select().from(workOrders).where(eq(workOrders.id, wo.c));
    expect(c!.status).toBe("assigned");
  });

  it("kunci dibatasi per pengguna: teknisi lain boleh memakai teks kunci yang sama", async () => {
    const k = key("peruser");
    expect((await tech.json(`/api/work-orders/${wo.c}/start`, { method: "POST", headers: { "Idempotency-Key": k } })).status).toBe(200);
    const b = await techB.json(`/api/work-orders/${wo.other}/start`, { method: "POST", headers: { "Idempotency-Key": k } });
    expect(b.status).toBe(200);
    expect(b.headers.get("idempotent-replay")).toBeNull();
  });

  it("format kunci divalidasi (8–128 karakter aman)", async () => {
    for (const bad of ["pendek", "kunci dengan spasi!", "x".repeat(129)]) {
      const r = await tech.json(`/api/work-orders/${wo.rk}/start`, { method: "POST", headers: { "Idempotency-Key": bad } });
      expect(r.status, bad).toBe(400);
    }
  });
});

describe("Idempotency-Key: simpan & kirim hasil", () => {
  it("PATCH submission diulang dengan kunci dan isi yang sama: tidak diterapkan dua kali", async () => {
    const k = key("save");
    const body = { submission: { summary: "Survei pertama" } };
    const first = await tech.json(`/api/work-orders/${wo.a}/submission`, { method: "PATCH", headers: { "Idempotency-Key": k }, body });
    expect(first.status).toBe(200);
    const replay = await tech.json(`/api/work-orders/${wo.a}/submission`, { method: "PATCH", headers: { "Idempotency-Key": k }, body });
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    const [row] = await db.select().from(workOrders).where(eq(workOrders.id, wo.a));
    expect((row!.submission as { summary: string }).summary).toBe("Survei pertama");
  });

  it("kunci yang sama dengan isi berbeda ditolak 409 dan isi kedua tidak diterapkan", async () => {
    const k = key("save-diff");
    const first = await tech.json(`/api/work-orders/${wo.a}/submission`, { method: "PATCH", headers: { "Idempotency-Key": k }, body: { submission: { summary: "Isi pertama" } } });
    expect(first.status).toBe(200);
    const other = await tech.json(`/api/work-orders/${wo.a}/submission`, { method: "PATCH", headers: { "Idempotency-Key": k }, body: { submission: { summary: "Isi lain" } } });
    expect(other.status).toBe(409);
    expect(other.headers.get("idempotent-replay")).toBeNull();
    expect((await j(other)).error).toMatch(/dipakai untuk permintaan lain/);
    const [row] = await db.select().from(workOrders).where(eq(workOrders.id, wo.a));
    expect((row!.submission as { summary: string }).summary).toBe("Isi pertama");
  });

  it("submit gagal (data belum lengkap) melepas kunci; kunci yang sama bisa dipakai ulang setelah dilengkapi", async () => {
    const k = key("submit");
    const bad = await tech.json(`/api/work-orders/${wo.b}/submit`, { method: "POST", headers: { "Idempotency-Key": k }, body: { submission: {} } });
    expect(bad.status).toBe(400);
    expect((await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k))).length).toBe(0);

    const ok = await tech.json(`/api/work-orders/${wo.b}/submit`, { method: "POST", headers: { "Idempotency-Key": k }, body: { submission: { summary: "Survei selesai" } } });
    expect(ok.status).toBe(200);
    expect((await j(ok)).status).toBe("submitted");
  });

  it("submit diulang (sinyal putus setelah server menerima): hasil pertama dikembalikan, riwayat tidak ganda", async () => {
    const [before] = await db.select().from(workOrders).where(eq(workOrders.id, wo.c));
    expect(before!.status).toBe("in_progress");
    const k = key("resubmit");
    const body = { submission: { summary: "Survei selesai" } };
    const first = await tech.json(`/api/work-orders/${wo.c}/submit`, { method: "POST", headers: { "Idempotency-Key": k }, body });
    expect(first.status).toBe(200);
    const events = await eventCount(wo.c);
    const replay = await tech.json(`/api/work-orders/${wo.c}/submit`, { method: "POST", headers: { "Idempotency-Key": k }, body });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await j(replay)).status).toBe("submitted");
    expect(await eventCount(wo.c)).toBe(events);
    // Tanpa kunci, kirim kedua ditolak (status bukan lagi dikerjakan)
    expect((await tech.json(`/api/work-orders/${wo.c}/submit`, { method: "POST", body })).status).toBe(409);
  });

  it("RBAC tetap berlaku dengan kunci: teknisi lain dan sales ditolak, dan penolakan tidak tersimpan sebagai hasil", async () => {
    const k = key("rbac");
    const other = await techB.json(`/api/work-orders/${wo.rk}/start`, { method: "POST", headers: { "Idempotency-Key": k } });
    expect(other.status).toBe(404);
    const s = await sales.json(`/api/work-orders/${wo.rk}/start`, { method: "POST", headers: { "Idempotency-Key": key("sales") } });
    expect([403, 404]).toContain(s.status);
    const [row] = await db.select().from(workOrders).where(eq(workOrders.id, wo.rk));
    expect(row!.status).toBe("assigned");
    // Kunci yang ditolak dilepas: pemilik sah WO tetap bisa memakai kunci itu sendiri
    expect((await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k))).length).toBe(0);
  });

  it("tanpa login ditolak 401", async () => {
    const r = await app.request(`/api/work-orders/${wo.rk}/start`, { method: "POST", headers: { origin: ORIGIN, "Idempotency-Key": key("anon") } });
    expect(r.status).toBe(401);
  });
});

describe("Idempotency-Key: kunci macet", () => {
  async function plant(k: string, scope: string, ageSeconds: number) {
    const [u] = await db.select({ id: userTable.id }).from(userTable).where(eq(userTable.email, EMAILS.tech));
    await db.insert(idempotencyKeys).values({ userId: u!.id, key: k, scope, createdAt: new Date(Date.now() - ageSeconds * 1000) });
  }

  it("permintaan yang masih berjalan: 409 'sedang diproses' (klien mencoba lagi)", async () => {
    const k = key("inflight");
    await plant(k, `POST /api/work-orders/${wo.rk}/start`, 5);
    const r = await tech.json(`/api/work-orders/${wo.rk}/start`, { method: "POST", headers: { "Idempotency-Key": k } });
    expect(r.status).toBe(409);
    expect((await j(r)).error).toMatch(/sedang diproses/);
    const [row] = await db.select().from(workOrders).where(eq(workOrders.id, wo.rk));
    expect(row!.status).toBe("assigned");
  });

  it("permintaan macet (>2 menit) diambil alih dan dijalankan", async () => {
    const k = key("stale");
    await plant(k, `POST /api/work-orders/${wo.rk}/start`, 600);
    const r = await tech.json(`/api/work-orders/${wo.rk}/start`, { method: "POST", headers: { "Idempotency-Key": k } });
    expect(r.status).toBe(200);
    expect((await j(r)).status).toBe("in_progress");
  });
});

describe("Idempotency-Key: unggah foto", () => {
  it("unggahan diulang dengan kunci sama mengembalikan lampiran pertama, tanpa file ganda", async () => {
    const k = key("upload");
    const fields = { ownerType: "work_order", ownerId: wo.rk, kind: "install_inside" };
    const first = await tech.upload(fields, JPEG, { "Idempotency-Key": k });
    expect(first.status).toBe(201);
    const a1 = await j(first);
    const replay = await tech.upload(fields, JPEG, { "Idempotency-Key": k });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await j(replay)).id).toBe(a1.id);
    const rows = await db.select().from(attachments).where(and(eq(attachments.ownerId, wo.rk), eq(attachments.ownerType, "work_order")));
    expect(rows).toHaveLength(1);
  });

  it("kunci yang sama untuk unggahan berbeda (kind/isi file) ditolak 409 tanpa menyimpan file", async () => {
    const k = key("upl-diff");
    const base = { ownerType: "work_order", ownerId: wo.rk, kind: "install_inside" };
    const first = await tech.upload(base, JPEG, { "Idempotency-Key": k });
    expect(first.status).toBe(201);
    const before = (await db.select().from(attachments).where(eq(attachments.ownerId, wo.rk))).length;
    const otherKind = await tech.upload({ ...base, kind: "install_far" }, JPEG, { "Idempotency-Key": k });
    expect(otherKind.status).toBe(409);
    const otherFile = await tech.upload(base, Uint8Array.from([...JPEG, 0x00]), { "Idempotency-Key": k });
    expect(otherFile.status).toBe(409);
    expect((await j(otherFile)).error).toMatch(/dipakai untuk permintaan lain/);
    expect((await db.select().from(attachments).where(eq(attachments.ownerId, wo.rk))).length).toBe(before);
  });

  it("tanpa kunci setiap unggahan dihitung terpisah (perilaku lama)", async () => {
    const fields = { ownerType: "work_order", ownerId: wo.rk, kind: "install_far" };
    expect((await tech.upload(fields, JPEG)).status).toBe(201);
    expect((await tech.upload(fields, JPEG)).status).toBe(201);
    const rows = await db.select().from(attachments).where(and(eq(attachments.ownerId, wo.rk), eq(attachments.kind, "install_far")));
    expect(rows).toHaveLength(2);
  });

  it("RBAC unggah: sales ditolak 403, teknisi non-penugasan ditolak; kunci ditolak tidak membekas", async () => {
    const fields = { ownerType: "work_order", ownerId: wo.rk, kind: "other" };
    const k = key("upl-rbac");
    expect((await sales.upload(fields, JPEG, { "Idempotency-Key": k })).status).toBe(403);
    expect((await techB.upload(fields, JPEG, { "Idempotency-Key": key("upl-b") })).status).toBeGreaterThanOrEqual(403);
    expect((await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k))).length).toBe(0);
  });

  it("unggahan tidak valid (jenis file salah) melepas kunci dan tidak menyimpan apa pun", async () => {
    const k = key("upl-bad");
    const r = await tech.upload({ ownerType: "work_order", ownerId: wo.rk, kind: "other" }, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), { "Idempotency-Key": k });
    expect(r.status).toBe(415);
    expect((await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k))).length).toBe(0);
  });
});

describe("Daftar WO untuk PWA", () => {
  it("memuat titik tujuan & nomor telepon (untuk tombol Navigasi/Telepon)", async () => {
    const list = await j(tech.json("/api/work-orders?mine=1&pageSize=50"));
    const rk = list.items.find((i: { id: string }) => i.id === wo.rk);
    expect(rk.targetLocation).toEqual(PLANNED);
    expect(rk).toHaveProperty("customerPhone", null);
    const survey = list.items.find((i: { id: string }) => i.id === wo.a);
    expect(survey.targetLocation).toBeNull();
  });

  it("teknisi hanya melihat WO miliknya; admin melihat semua", async () => {
    const mine = await j(tech.json("/api/work-orders?mine=1&pageSize=50"));
    expect(mine.items.some((i: { id: string }) => i.id === wo.other)).toBe(false);
    const all = await j(admin.json("/api/work-orders?pageSize=100&q=WO-IDEM"));
    expect(all.items.some((i: { id: string }) => i.id === wo.other)).toBe(true);
  });
});
