/**
 * Uji API inventaris & aset ONT terhadap database uji `<db>_test`.
 * Data fiktif: email inventaris-*@test.local, barang "Barang Uji ...", SN ZTEG000000xx, pelanggan "Pelanggan Contoh".
 * Semua data uji dihapus lagi di akhir supaya tidak mengganggu file tes lain.
 */
import { formatPurchaseRequestCode, todayLocal } from "@omvi/core";
import { and, eq, inArray, like } from "@omvi/db";
import {
  auditLogs,
  customers,
  items,
  onuDevices,
  ontModels,
  packages,
  purchaseRequests,
  staff,
  staffRoles,
  stockMovements,
  subscriptions,
  suppliers,
  workOrders,
} from "@omvi/db/schema";
import { HTTPException } from "hono/http-exception";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { consumeMaterials, installOnu, releaseOnu, returnMaterials, stockBalances } from "../src/services/inventory";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
// Respons JSON di tes cukup bertipe any
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

async function makeUser(email: string, name: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name, email, password });
  const [row] = await db.insert(staff).values({ name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password, staffId: row!.id };
}

async function login(email: string, password: string): Promise<Client> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return async (path, init = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
}

let owner: Client;
let admin: Client;
let teknisi: Client;
let noc: Client;
let kasir: Client;
let teknisiStaffId = "";
let qcStaffId = "";
let customerId = "";
let subscriptionId = "";
let subscription2Id = "";
let workOrderId = "";

const SECRET_PASSWORD = "Sandi-Rahasia-Uji-9";

beforeAll(async () => {
  const o = await makeUser("inventaris-owner@test.local", "Owner Uji Inventaris", ["owner"]);
  const a = await makeUser("inventaris-admin@test.local", "Admin Uji Inventaris", ["admin"]);
  const t = await makeUser("inventaris-teknisi@test.local", "Teknisi Uji Inventaris", ["teknisi"]);
  const n = await makeUser("inventaris-noc@test.local", "NOC Uji Inventaris", ["noc"]);
  const k = await makeUser("inventaris-kasir@test.local", "Kasir Uji Inventaris", ["kasir"]);
  teknisiStaffId = t.staffId;
  qcStaffId = n.staffId;
  [owner, admin, teknisi, noc, kasir] = (await Promise.all([o, a, t, n, k].map((u) => login(u.email, u.password)))) as [Client, Client, Client, Client, Client];

  const [pkg] = await db.select({ id: packages.id }).from(packages).limit(1);
  const [cust] = await db.insert(customers).values({ code: "INVUJI-001", name: "Pelanggan Contoh Inventaris" }).returning();
  customerId = cust!.id;
  const subs = await db
    .insert(subscriptions)
    .values([
      { customerId, packageId: pkg!.id, status: "active", pppoeUsername: "inv-uji-1" },
      { customerId, packageId: pkg!.id, status: "active", pppoeUsername: "inv-uji-2" },
    ])
    .returning();
  subscriptionId = subs[0]!.id;
  subscription2Id = subs[1]!.id;
  const [wo] = await db.insert(workOrders).values({ code: "WO-UJI-INV-0001", type: "psb", title: "PSB uji inventaris", customerId }).returning();
  workOrderId = wo!.id;
});

afterAll(async () => {
  try {
    const itemIds = (await db.select({ id: items.id }).from(items).where(like(items.name, "Barang Uji%"))).map((i) => i.id);
    if (itemIds.length) await db.delete(stockMovements).where(inArray(stockMovements.itemId, itemIds));
    await db.delete(purchaseRequests).where(like(purchaseRequests.title, "RAB Uji%"));
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    await db.delete(suppliers).where(like(suppliers.name, "Supplier Uji%"));
    await db.delete(subscriptions).where(like(subscriptions.pppoeUsername, "inv-uji-%"));
    await db.delete(workOrders).where(eq(workOrders.code, "WO-UJI-INV-0001"));
    await db.delete(customers).where(eq(customers.code, "INVUJI-001"));
    const modelIds = (await db.select({ id: ontModels.id }).from(ontModels).where(like(ontModels.name, "Model Uji%"))).map((m) => m.id);
    if (modelIds.length) {
      await db.delete(onuDevices).where(inArray(onuDevices.modelId, modelIds));
      await db.delete(ontModels).where(inArray(ontModels.id, modelIds));
    }
  } finally {
    await pool.end();
  }
});

async function createItem(client: Client, body: Record<string, unknown>) {
  const res = await client("/api/inventory/items", { method: "POST", body: { category: "Kabel", unit: "m", ...body } });
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()) as { id: string; balance: number; level: string };
}

const balanceOf = async (itemId: string) => (await stockBalances(db, [itemId])).get(itemId) ?? 0;

// ---------------------------------------------------------------------------
// Akses
// ---------------------------------------------------------------------------

describe("inventaris: hak akses", () => {
  it("wajib login", async () => {
    expect((await app.request("/api/inventory/items")).status).toBe(401);
    expect((await app.request("/api/inventory/onu-devices")).status).toBe(401);
  });

  it("teknisi hanya boleh melihat barang & barang miliknya", async () => {
    expect((await teknisi("/api/inventory/items")).status).toBe(200);
    expect((await teknisi("/api/inventory/my-items")).status).toBe(200);
    expect((await teknisi("/api/inventory/items", { method: "POST", body: { name: "Barang Uji Teknisi", category: "X", unit: "pcs" } })).status).toBe(403);
    expect((await teknisi("/api/inventory/movements")).status).toBe(403);
    expect((await teknisi("/api/inventory/suppliers")).status).toBe(403);
    expect((await teknisi("/api/inventory/purchase-requests")).status).toBe(403);
    expect((await teknisi("/api/inventory/onu-devices")).status).toBe(403);
    expect((await teknisi("/api/inventory/ont-models")).status).toBe(403);
  });

  it("noc boleh melihat aset ONT tetapi tidak mengubahnya; kasir tidak punya akses", async () => {
    expect((await noc("/api/inventory/onu-devices")).status).toBe(200);
    expect((await noc("/api/inventory/ont-models")).status).toBe(200);
    expect((await noc("/api/inventory/ont-models", { method: "POST", body: { name: "Model Uji NOC", prefix: "NOCX" } })).status).toBe(403);
    expect((await noc("/api/inventory/items")).status).toBe(403);
    expect((await kasir("/api/inventory/items")).status).toBe(403);
    expect((await kasir("/api/inventory/onu-devices")).status).toBe(403);
    expect((await kasir("/api/inventory/purchase-requests")).status).toBe(403);
  });

  it("teknisi tidak boleh melihat barang milik pegawai lain", async () => {
    expect((await teknisi(`/api/inventory/my-items?staffId=${qcStaffId}`)).status).toBe(403);
    expect((await admin(`/api/inventory/my-items?staffId=${teknisiStaffId}`)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Barang & mutasi
// ---------------------------------------------------------------------------

describe("inventaris: barang & mutasi stok", () => {
  let cableId = "";

  it("tambah barang dengan stok awal; validasi & duplikat SKU", async () => {
    const created = await createItem(admin, { name: "Barang Uji Kabel Drop", sku: "UJI-DROP-1", minStock: 50, openingQty: 100 });
    cableId = created.id;
    expect(created).toMatchObject({ balance: 100, level: "ok" });

    const invalid = await admin("/api/inventory/items", { method: "POST", body: { name: "", category: "Kabel", unit: "m" } });
    expect(invalid.status).toBe(400);
    expect((await j(invalid)).issues.some((i: { path: string }) => i.path === "name")).toBe(true);

    const dup = await admin("/api/inventory/items", { method: "POST", body: { name: "Barang Uji Lain", sku: "UJI-DROP-1", category: "Kabel", unit: "m" } });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toBe("SKU sudah dipakai barang lain");
  });

  it("barang keluar tidak boleh membuat saldo minus", async () => {
    const tooMuch = await admin("/api/inventory/movements", {
      method: "POST",
      body: { itemId: cableId, type: "out", qty: 100.5, staffId: teknisiStaffId },
    });
    expect(tooMuch.status).toBe(409);
    expect((await j(tooMuch)).error).toBe("Stok Barang Uji Kabel Drop tidak cukup: tersedia 100 m, diminta 100,5 m");
    expect(await balanceOf(cableId)).toBe(100);

    const out = await admin("/api/inventory/movements", { method: "POST", body: { itemId: cableId, type: "out", qty: 60, staffId: teknisiStaffId } });
    expect(out.status).toBe(201);
    expect(await j(out)).toMatchObject({ type: "out", qty: 60, refType: "manual", balance: 40 });
  });

  it("validasi mutasi: penerima wajib untuk keluar, alasan wajib untuk penyesuaian, jumlah > 0", async () => {
    const noRecipient = await admin("/api/inventory/movements", { method: "POST", body: { itemId: cableId, type: "out", qty: 1 } });
    expect(noRecipient.status).toBe(400);
    const noReason = await admin("/api/inventory/movements", { method: "POST", body: { itemId: cableId, type: "adjust", qty: -1 } });
    expect(noReason.status).toBe(400);
    const zero = await admin("/api/inventory/movements", { method: "POST", body: { itemId: cableId, type: "in", qty: 0 } });
    expect(zero.status).toBe(400);
    const future = await admin("/api/inventory/movements", { method: "POST", body: { itemId: cableId, type: "in", qty: 1, movedOn: "2999-01-01" } });
    expect(future.status).toBe(400);
    const teknisiTry = await teknisi("/api/inventory/movements", { method: "POST", body: { itemId: cableId, type: "in", qty: 1 } });
    expect(teknisiTry.status).toBe(403);
  });

  it("penyesuaian boleh membuat saldo minus (stock opname)", async () => {
    const res = await admin("/api/inventory/movements", {
      method: "POST",
      body: { itemId: cableId, type: "adjust", qty: -45, notes: "Selisih stock opname uji" },
    });
    expect(res.status).toBe(201);
    expect((await j(res)).balance).toBe(-5);
    await admin("/api/inventory/movements", { method: "POST", body: { itemId: cableId, type: "adjust", qty: 45, notes: "Koreksi uji" } });
    expect(await balanceOf(cableId)).toBe(40);
  });

  it("dua barang keluar paralel tidak bisa membuat saldo minus", async () => {
    const item = await createItem(admin, { name: "Barang Uji Paralel", openingQty: 5, unit: "pcs" });
    const results = await Promise.all(
      [1, 2].map(() => admin("/api/inventory/movements", { method: "POST", body: { itemId: item.id, type: "out", qty: 3, staffId: teknisiStaffId } })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await balanceOf(item.id)).toBe(2);
  });

  it("daftar barang: saldo, status, filter stok menipis", async () => {
    await createItem(admin, { name: "Barang Uji Menipis", unit: "pcs", minStock: 10, openingQty: 3 });
    const all = await j(teknisi("/api/inventory/items?q=Barang Uji"));
    const cable = all.find((i: { id: string }) => i.id === cableId);
    expect(cable).toMatchObject({ balance: 40, minStock: 50, level: "low" });
    const low = await j(admin("/api/inventory/items?low=1&q=Barang Uji"));
    expect(low.map((i: { name: string }) => i.name).sort()).toEqual(["Barang Uji Kabel Drop", "Barang Uji Menipis"]);
  });

  it("riwayat per barang dengan saldo berjalan", async () => {
    const history = await j(admin(`/api/inventory/movements?itemId=${cableId}`));
    expect(history.total).toBe(4);
    const chronological = [...history.items].reverse();
    expect(chronological.map((m: { type: string }) => m.type)).toEqual(["in", "out", "adjust", "adjust"]);
    expect(chronological.map((m: { balanceAfter: number }) => m.balanceAfter)).toEqual([100, 40, -5, 40]);
    expect(chronological[1]).toMatchObject({ staffId: teknisiStaffId, staffName: "Teknisi Uji Inventaris" });
  });

  it("barang saya: teknisi melihat barang yang ia bawa", async () => {
    const mine = await j(teknisi("/api/inventory/my-items"));
    expect(mine.staffId).toBe(teknisiStaffId);
    const cable = mine.items.find((i: { itemId: string }) => i.itemId === cableId);
    expect(cable).toMatchObject({ issued: 60, returned: 0, outstanding: 60 });
    // Pegawai lain tidak punya barang
    const other = await j(noc("/api/inventory/my-items"));
    expect(other.items).toEqual([]);
  });

  it("barang yang sudah punya mutasi tidak bisa dihapus", async () => {
    const res = await admin(`/api/inventory/items/${cableId}`, { method: "DELETE" });
    expect(res.status).toBe(409);
    const fresh = await createItem(admin, { name: "Barang Uji Hapus" });
    expect((await admin(`/api/inventory/items/${fresh.id}`, { method: "DELETE" })).status).toBe(204);
  });
});

// ---------------------------------------------------------------------------
// Layanan untuk work order (gelombang 3)
// ---------------------------------------------------------------------------

describe("inventaris: consumeMaterials & returnMaterials", () => {
  it("potong & kembalikan material work order dalam transaksi pemanggil", async () => {
    const patch = await createItem(admin, { name: "Barang Uji Patchcord", unit: "pcs", openingQty: 10 });
    const clamp = await createItem(admin, { name: "Barang Uji Clamp", unit: "pcs", openingQty: 4 });

    const rows = await db.transaction((tx) =>
      consumeMaterials(tx, {
        workOrderId,
        staffId: teknisiStaffId,
        customerId,
        lines: [
          { itemId: patch.id, qty: 1 },
          { itemId: clamp.id, qty: 2 },
          { itemId: patch.id, qty: 1 },
        ],
      }),
    );
    // Baris barang sama digabung
    expect(rows.map((r) => [r.itemId, r.type, r.qty, r.refType, r.refId])).toEqual(
      expect.arrayContaining([
        [patch.id, "out", 2, "work_order", workOrderId],
        [clamp.id, "out", 2, "work_order", workOrderId],
      ]),
    );
    expect(rows).toHaveLength(2);
    expect(await balanceOf(patch.id)).toBe(8);

    // Satu baris kurang -> seluruh transaksi batal
    await expect(
      db.transaction((tx) =>
        consumeMaterials(tx, { workOrderId, staffId: teknisiStaffId, lines: [{ itemId: patch.id, qty: 1 }, { itemId: clamp.id, qty: 3 }] }),
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof HTTPException && e.status === 409);
    expect(await balanceOf(patch.id)).toBe(8);
    expect(await balanceOf(clamp.id)).toBe(2);

    const returned = await db.transaction((tx) => returnMaterials(tx, { workOrderId, staffId: teknisiStaffId, lines: [{ itemId: clamp.id, qty: 1 }] }));
    expect(returned[0]).toMatchObject({ type: "return", qty: 1, refType: "work_order", notes: "Sisa dari WO-UJI-INV-0001" });
    expect(await balanceOf(clamp.id)).toBe(3);

    // Mutasi tercatat di audit log tanpa konteks request sebagai "Sistem"
    const logs = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, "item"), eq(auditLogs.entityId, clamp.id), eq(auditLogs.action, "stock.return")));
    expect(logs[0]?.actorLabel).toBe("Sistem");

    // Riwayat terlihat di API dengan kode work order
    const byWo = await j(admin(`/api/inventory/movements?refType=work_order&refId=${workOrderId}`));
    expect(byWo.items.every((m: { refCode: string }) => m.refCode === "WO-UJI-INV-0001")).toBe(true);
  });

  it("barang kembali tidak boleh melebihi yang dibawa teknisi / work order", async () => {
    const item = await createItem(admin, { name: "Barang Uji Kembali", unit: "m", openingQty: 100 });
    const conflict = (e: unknown) => e instanceof HTTPException && e.status === 409;

    await db.transaction((tx) => consumeMaterials(tx, { workOrderId, staffId: teknisiStaffId, lines: [{ itemId: item.id, qty: 10 }] }));
    expect(await balanceOf(item.id)).toBe(90);

    // Lebih dari yang dikeluarkan -> ditolak, saldo tidak berubah
    await expect(
      db.transaction((tx) => returnMaterials(tx, { workOrderId, staffId: teknisiStaffId, lines: [{ itemId: item.id, qty: 50 }] })),
    ).rejects.toSatisfy(conflict);
    expect(await balanceOf(item.id)).toBe(90);

    // Pengembalian sah, lalu pengulangan yang sama ditolak (tidak idempoten tanpa batas)
    await db.transaction((tx) => returnMaterials(tx, { workOrderId, staffId: teknisiStaffId, lines: [{ itemId: item.id, qty: 4 }] }));
    await db.transaction((tx) => returnMaterials(tx, { workOrderId, staffId: teknisiStaffId, lines: [{ itemId: item.id, qty: 6 }] }));
    expect(await balanceOf(item.id)).toBe(100);
    await expect(
      db.transaction((tx) => returnMaterials(tx, { workOrderId, staffId: teknisiStaffId, lines: [{ itemId: item.id, qty: 0.5 }] })),
    ).rejects.toSatisfy(conflict);

    // Lewat API manual: teknisi tanpa kiriman tidak bisa "mengembalikan" barang
    const manual = await admin("/api/inventory/movements", { method: "POST", body: { itemId: item.id, type: "return", qty: 5, staffId: teknisiStaffId } });
    expect(manual.status).toBe(409);
    expect(await manual.text()).toContain("melebihi");
    expect(await balanceOf(item.id)).toBe(100);

    // Tanpa teknisi, dibatasi oleh work order
    await expect(
      db.transaction((tx) => returnMaterials(tx, { workOrderId, lines: [{ itemId: item.id, qty: 1 }] })),
    ).rejects.toSatisfy(conflict);

    // Barang yang dibawa tampil nol, bukan minus
    const mine = await j(teknisi("/api/inventory/my-items"));
    expect(mine.items.find((i: { itemId: string }) => i.itemId === item.id)).toMatchObject({ issued: 10, returned: 10, outstanding: 0 });
  });

  it("work order tidak dikenal ditolak", async () => {
    const item = await createItem(admin, { name: "Barang Uji WO", unit: "pcs", openingQty: 1 });
    await expect(
      db.transaction((tx) => consumeMaterials(tx, { workOrderId: "00000000-0000-4000-8000-000000000000", lines: [{ itemId: item.id, qty: 1 }] })),
    ).rejects.toSatisfy((e: unknown) => e instanceof HTTPException && e.status === 404);
  });
});

// ---------------------------------------------------------------------------
// Supplier & RAB
// ---------------------------------------------------------------------------

describe("inventaris: supplier & RAB", () => {
  let supplierId = "";
  let itemId = "";
  let rabId = "";

  it("supplier CRUD dengan validasi link", async () => {
    const bad = await admin("/api/inventory/suppliers", { method: "POST", body: { name: "Supplier Uji Jahat", url: "javascript:alert(1)" } });
    expect(bad.status).toBe(400);
    const res = await admin("/api/inventory/suppliers", {
      method: "POST",
      body: { name: "Supplier Uji Kabel", contact: "0812-0000-0001", url: "https://toko.example.test/kabel" },
    });
    expect(res.status).toBe(201);
    supplierId = (await j(res)).id;
    expect((await admin("/api/inventory/suppliers", { method: "POST", body: { name: "Supplier Uji Kabel" } })).status).toBe(409);
    const patched = await j(admin(`/api/inventory/suppliers/${supplierId}`, { method: "PATCH", body: { notes: "Langganan" } }));
    expect(patched.notes).toBe("Langganan");
  });

  it("RAB: kode per bulan, total, alur status & persetujuan owner", async () => {
    itemId = (await createItem(admin, { name: "Barang Uji Adaptor", unit: "pcs" })).id;
    const res = await admin("/api/inventory/purchase-requests", {
      method: "POST",
      body: {
        title: "RAB Uji Pengadaan",
        supplierId,
        lines: [
          { itemId, qty: 10, unitPrice: 25_000 },
          { itemName: "Tang crimping (alat kerja)", qty: 1, unit: "pcs", unitPrice: 150_000, link: "https://toko.example.test/tang" },
        ],
      },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const rab = await j(res);
    rabId = rab.id;
    expect(rab.code).toBe(formatPurchaseRequestCode(todayLocal(), 1));
    expect(rab).toMatchObject({ status: "draft", total: 400_000, allowedTransitions: ["submitted", "cancelled"] });
    expect(rab.lines[0]).toMatchObject({ lineNo: 1, itemName: "Barang Uji Adaptor", unit: "pcs", subtotal: 250_000 });

    const second = await j(admin("/api/inventory/purchase-requests", { method: "POST", body: { title: "RAB Uji Kedua", lines: [{ itemName: "Lakban", qty: 2, unitPrice: 5000 }] } }));
    expect(second.code).toBe(formatPurchaseRequestCode(todayLocal(), 2));

    const edited = await j(admin(`/api/inventory/purchase-requests/${rabId}`, { method: "PATCH", body: { notes: "Untuk stok bulan depan" } }));
    expect(edited.notes).toBe("Untuk stok bulan depan");

    const skip = await admin(`/api/inventory/purchase-requests/${rabId}/status`, { method: "POST", body: { status: "approved" } });
    expect(skip.status).toBe(403); // admin tidak boleh menyetujui
    expect((await owner(`/api/inventory/purchase-requests/${rabId}/status`, { method: "POST", body: { status: "approved" } })).status).toBe(400); // belum diajukan

    expect((await admin(`/api/inventory/purchase-requests/${rabId}/status`, { method: "POST", body: { status: "submitted" } })).status).toBe(200);
    const locked = await admin(`/api/inventory/purchase-requests/${rabId}`, { method: "PATCH", body: { title: "RAB Uji Diubah" } });
    expect(locked.status).toBe(409);

    const approved = await j(owner(`/api/inventory/purchase-requests/${rabId}/status`, { method: "POST", body: { status: "approved" } }));
    expect(approved).toMatchObject({ status: "approved", approvedByName: "Owner Uji Inventaris" });

    // Belum dipesan -> belum bisa diterima
    const early = await admin(`/api/inventory/purchase-requests/${rabId}/receive`, { method: "POST", body: { lines: [{ lineId: rab.lines[0].id, qty: 1 }] } });
    expect(early.status).toBe(409);
    expect((await admin(`/api/inventory/purchase-requests/${rabId}/status`, { method: "POST", body: { status: "ordered" } })).status).toBe(200);
    expect((await admin(`/api/inventory/purchase-requests/${rabId}/status`, { method: "POST", body: { status: "received" } })).status).toBe(400);
  });

  it("penerimaan sebagian membuat mutasi masuk; sisa diterima -> status Diterima", async () => {
    const rab = await j(admin(`/api/inventory/purchase-requests/${rabId}`));
    const [itemLine, freeLine] = rab.lines;

    const over = await admin(`/api/inventory/purchase-requests/${rabId}/receive`, { method: "POST", body: { lines: [{ lineId: itemLine.id, qty: 11 }] } });
    expect(over.status).toBe(400);

    const partial = await j(admin(`/api/inventory/purchase-requests/${rabId}/receive`, { method: "POST", body: { lines: [{ lineId: itemLine.id, qty: 6 }] } }));
    expect(partial.status).toBe("ordered");
    expect(partial.lines[0].receivedQty).toBe(6);
    expect(await balanceOf(itemId)).toBe(6);

    const movements = await j(admin(`/api/inventory/movements?refType=purchase&refId=${rabId}`));
    expect(movements.items).toHaveLength(1);
    expect(movements.items[0]).toMatchObject({ type: "in", qty: 6, supplierName: "Supplier Uji Kabel", refCode: rab.code });

    const done = await j(
      admin(`/api/inventory/purchase-requests/${rabId}/receive`, {
        method: "POST",
        body: { lines: [{ lineId: itemLine.id, qty: 4 }, { lineId: freeLine.id, qty: 1 }] },
      }),
    );
    expect(done.status).toBe("received");
    expect(done.receivedAt).toBeTruthy();
    expect(await balanceOf(itemId)).toBe(10);
    // Barang bebas (tanpa master) tidak membuat mutasi
    expect((await j(admin(`/api/inventory/movements?refType=purchase&refId=${rabId}`))).total).toBe(2);

    const again = await admin(`/api/inventory/purchase-requests/${rabId}/receive`, { method: "POST", body: { lines: [{ lineId: itemLine.id, qty: 1 }] } });
    expect(again.status).toBe(409);
    const detail = await j(admin(`/api/inventory/purchase-requests/${rabId}`));
    expect(detail.history.map((h: { action: string }) => h.action)).toEqual(
      expect.arrayContaining(["purchase_request.create", "purchase_request.submitted", "purchase_request.approved", "purchase_request.ordered", "purchase_request.receive"]),
    );
  });

  it("batal wajib alasan; RAB selain draft tidak bisa dihapus", async () => {
    const rab = await j(admin("/api/inventory/purchase-requests", { method: "POST", body: { title: "RAB Uji Batal", lines: [{ itemName: "Kabel LAN", qty: 1, unitPrice: 1000 }] } }));
    expect((await admin(`/api/inventory/purchase-requests/${rab.id}/status`, { method: "POST", body: { status: "cancelled" } })).status).toBe(400);
    const cancelled = await j(admin(`/api/inventory/purchase-requests/${rab.id}/status`, { method: "POST", body: { status: "cancelled", reason: "Tidak jadi" } }));
    expect(cancelled).toMatchObject({ status: "cancelled", cancelReason: "Tidak jadi", allowedTransitions: [] });
    expect((await admin(`/api/inventory/purchase-requests/${rab.id}`, { method: "DELETE" })).status).toBe(409);
    expect((await admin(`/api/inventory/purchase-requests/${rabId}`, { method: "DELETE" })).status).toBe(409);

    const draft = await j(admin("/api/inventory/purchase-requests", { method: "POST", body: { title: "RAB Uji Hapus", lines: [{ itemName: "Isolasi", qty: 1, unitPrice: 1000 }] } }));
    expect((await admin(`/api/inventory/purchase-requests/${draft.id}`, { method: "DELETE" })).status).toBe(204);
  });

  it("daftar RAB berisi total & progres penerimaan", async () => {
    const list = await j(admin("/api/inventory/purchase-requests?q=RAB Uji Pengadaan"));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: "received", total: 400_000, lineCount: 2, qtyOrdered: 11, qtyReceived: 11, supplierName: "Supplier Uji Kabel" });
  });

  it("daftar supplier menghitung jumlah RAB-nya", async () => {
    const list = await j(admin("/api/inventory/suppliers"));
    const s = list.find((x: { id: string }) => x.id === supplierId);
    expect(s.purchaseCount).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// Model & aset ONT
// ---------------------------------------------------------------------------

describe("aset ONT", () => {
  let modelId = "";
  let deviceId = "";

  it("model ONT: prefix dinormalisasi & unik", async () => {
    const res = await admin("/api/inventory/ont-models", { method: "POST", body: { name: "Model Uji F609 V3", prefix: "uji f609", brand: "ZTE" } });
    expect(res.status, await res.clone().text()).toBe(201);
    const model = await j(res);
    modelId = model.id;
    expect(model).toMatchObject({ prefix: "UJIF609", lastNumber: 0 });
    expect((await admin("/api/inventory/ont-models", { method: "POST", body: { name: "Model Uji Lain", prefix: "UJIF609" } })).status).toBe(409);
    expect((await admin("/api/inventory/ont-models", { method: "POST", body: { name: "Model Uji Salah", prefix: "F609/V3" } })).status).toBe(400);
  });

  it("daftar ONT: kode aset PREFIX-NNN, SN dinormalisasi, kredensial tidak pernah dikirim", async () => {
    const res = await admin("/api/inventory/onu-devices", {
      method: "POST",
      body: { modelId, gponSn: " sn: zteg00000101 ", superadminUser: "superadmin", superadminPassword: SECRET_PASSWORD },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(SECRET_PASSWORD);
    expect(text).not.toContain("Enc");
    const device = JSON.parse(text);
    deviceId = device.id;
    expect(device).toMatchObject({ assetCode: "UJIF609-001", gponSn: "ZTEG00000101", status: "stock", hasSuperadminCredentials: true });

    for (const path of [`/api/inventory/onu-devices`, `/api/inventory/onu-devices/${deviceId}`, `/api/inventory/onu-devices?q=ZTEG00000101`]) {
      const body = await (await noc(path)).text();
      expect(body).not.toContain(SECRET_PASSWORD);
      expect(body).not.toContain("superadmin\"");
      expect(body).not.toMatch(/Enc"/);
    }
    // Di database tersimpan terenkripsi
    const [row] = await db.select().from(onuDevices).where(eq(onuDevices.id, deviceId));
    expect(row!.superadminPassEnc).toMatch(/^v1:/);
    expect(row!.superadminPassEnc).not.toContain(SECRET_PASSWORD);
  });

  it("validasi & keunikan GPON SN", async () => {
    const invalid = await admin("/api/inventory/onu-devices", { method: "POST", body: { modelId, gponSn: "ZTEG0000010" } });
    expect(invalid.status).toBe(400);
    expect((await j(invalid)).issues[0].message).toContain("4 huruf + 8 heksadesimal");
    const dup = await admin("/api/inventory/onu-devices", { method: "POST", body: { modelId, gponSn: "zteg00000101" } });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toContain("ZTEG00000101");
    // Bentuk heksadesimal 16 digit diterima & diubah
    const hex = await j(admin("/api/inventory/onu-devices", { method: "POST", body: { modelId, gponSn: "5A54454700000102" } }));
    expect(hex).toMatchObject({ gponSn: "ZTEG00000102", assetCode: "UJIF609-002" });
    const patchDup = await admin(`/api/inventory/onu-devices/${hex.id}`, { method: "PATCH", body: { gponSn: "ZTEG00000101" } });
    expect(patchDup.status).toBe(409);
  });

  it("registrasi paralel tidak pernah mendapat kode aset yang sama", async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        admin("/api/inventory/onu-devices", { method: "POST", body: { modelId, gponSn: `ZTEG00000${200 + i}` } }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201, 201]);
    const codes = await Promise.all(results.map(async (r) => ((await r.json()) as { assetCode: string }).assetCode));
    expect(new Set(codes).size).toBe(6);
    expect([...codes].sort()).toEqual(["UJIF609-003", "UJIF609-004", "UJIF609-005", "UJIF609-006", "UJIF609-007", "UJIF609-008"]);

    // Dua registrasi massal paralel juga tidak bentrok
    const bulk = await Promise.all(
      [0, 1].map((k) =>
        admin("/api/inventory/onu-devices/bulk", {
          method: "POST",
          body: { modelId, text: [1, 2, 3].map((n) => `ZTEG000003${k}${n}`).join("\n") },
        }),
      ),
    );
    expect(bulk.map((r) => r.status)).toEqual([201, 201]);
    const bulkCodes = (await Promise.all(bulk.map(async (r) => (await r.json()) as { created: { assetCode: string }[] }))).flatMap((b) => b.created.map((d: { assetCode: string }) => d.assetCode));
    expect(new Set(bulkCodes).size).toBe(6);
    const [model] = await db.select().from(ontModels).where(eq(ontModels.id, modelId));
    expect(model!.lastNumber).toBe(14);
  });

  it("tempel daftar SN: pratinjau menolak SN ganda/terdaftar, lalu simpan semua sekaligus", async () => {
    const text = "SN\tUser\tPassword\nZTEG00000401\tadmin\tpw-uji-1\nZTEG00000101\nzteg00000401\nZTEG0000XYZ1";
    const preview = await j(admin("/api/inventory/onu-devices/bulk", { method: "POST", body: { modelId, text, preview: true } }));
    expect(preview.rows.map((r: { gponSn: string }) => r.gponSn)).toEqual(["ZTEG00000401", "ZTEG00000101"]);
    expect(preview.errors.map((e: { line: number }) => e.line)).toEqual([3, 4, 5]);

    const rejected = await admin("/api/inventory/onu-devices/bulk", { method: "POST", body: { modelId, text } });
    expect(rejected.status).toBe(400);
    expect(await db.select().from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000401"))).toHaveLength(0);

    const ok = await admin("/api/inventory/onu-devices/bulk", {
      method: "POST",
      body: { modelId, text: "ZTEG00000401\tadmin\tpw-uji-1\nZTEG00000402", superadminUser: "bawaan", superadminPassword: "pw-bawaan" },
    });
    expect(ok.status).toBe(201);
    const created = (await j(ok)).created;
    expect(created.map((d: { assetCode: string }) => d.assetCode)).toEqual(["UJIF609-015", "UJIF609-016"]);
    expect(JSON.stringify(created)).not.toContain("pw-");
  });

  it("lihat kredensial: hanya owner/super admin/NOC dan selalu diaudit", async () => {
    expect((await admin(`/api/inventory/onu-devices/${deviceId}/credentials/reveal`, { method: "POST" })).status).toBe(403);
    expect((await teknisi(`/api/inventory/onu-devices/${deviceId}/credentials/reveal`, { method: "POST" })).status).toBe(403);

    const res = await noc(`/api/inventory/onu-devices/${deviceId}/credentials/reveal`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ superadminUser: "superadmin", superadminPassword: SECRET_PASSWORD });
    expect((await owner(`/api/inventory/onu-devices/${deviceId}/credentials/reveal`, { method: "POST" })).status).toBe(200);

    const logs = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, "onu_device"), eq(auditLogs.entityId, deviceId), eq(auditLogs.action, "onu_device.reveal")));
    expect(logs.map((l) => l.actorLabel).sort()).toEqual(["NOC Uji Inventaris", "Owner Uji Inventaris"]);
    expect(JSON.stringify(logs)).not.toContain(SECRET_PASSWORD);

    // ONT tanpa kredensial
    const [plain] = await db.select({ id: onuDevices.id }).from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000102"));
    expect((await noc(`/api/inventory/onu-devices/${plain!.id}/credentials/reveal`, { method: "POST" })).status).toBe(404);
  });

  it("ubah kredensial: undefined = tetap, kosong = dihapus; audit tidak berisi rahasia", async () => {
    const [plain] = await db.select({ id: onuDevices.id }).from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000102"));
    const set = await j(admin(`/api/inventory/onu-devices/${plain!.id}`, { method: "PATCH", body: { superadminUser: "u2", superadminPassword: "pw-ganti-2" } }));
    expect(set).toMatchObject({ hasSuperadminUser: true, hasSuperadminPassword: true });
    const notes = await j(admin(`/api/inventory/onu-devices/${plain!.id}`, { method: "PATCH", body: { notes: "Dus penyok" } }));
    expect(notes).toMatchObject({ notes: "Dus penyok", hasSuperadminPassword: true });
    const cleared = await j(admin(`/api/inventory/onu-devices/${plain!.id}`, { method: "PATCH", body: { superadminPassword: "" } }));
    expect(cleared).toMatchObject({ hasSuperadminUser: true, hasSuperadminPassword: false });
    const detail = await (await noc(`/api/inventory/onu-devices/${plain!.id}`)).text();
    expect(detail).not.toContain("pw-ganti-2");
    expect(detail).not.toMatch(/Enc"/);
  });

  it("status ONT mengikuti aturan transisi; pasang & tarik menghubungkan layanan", async () => {
    const status = (id: string, body: Record<string, unknown>) => admin(`/api/inventory/onu-devices/${id}/status`, { method: "POST", body });

    const options = await j(admin("/api/inventory/onu-devices/subscription-options?q=INVUJI"));
    expect(options.map((o: { id: string }) => o.id).sort()).toEqual([subscriptionId, subscription2Id].sort());

    expect((await status(deviceId, { status: "returned" })).status).toBe(400); // stok -> ditarik tidak sah
    expect((await status(deviceId, { status: "installed" })).status).toBe(400); // tanpa layanan
    expect((await noc(`/api/inventory/onu-devices/${deviceId}/status`, { method: "POST", body: { status: "faulty" } })).status).toBe(403);

    const installed = await status(deviceId, { status: "installed", subscriptionId });
    expect(installed.status, await installed.clone().text()).toBe(200);
    expect(await j(installed)).toMatchObject({ status: "installed", issuedAt: todayLocal(), subscription: { id: subscriptionId, customerCode: "INVUJI-001" } });
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId));
    expect(sub!.onuDeviceId).toBe(deviceId);

    // Layanan yang sama tidak bisa memakai dua ONT
    const [other] = await db.select({ id: onuDevices.id }).from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000102"));
    expect((await status(other!.id, { status: "installed", subscriptionId })).status).toBe(409);
    // ONT terpasang tidak bisa dihapus
    expect((await admin(`/api/inventory/onu-devices/${deviceId}`, { method: "DELETE" })).status).toBe(409);
    // Daftar ONT menampilkan pelanggan
    const listed = await j(noc(`/api/inventory/onu-devices?q=INVUJI-001`));
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ id: deviceId, customerCode: "INVUJI-001", subscriptionId });

    // Tarik -> lepas dari layanan; QC lama dikosongkan
    const returned = await j(status(deviceId, { status: "returned", note: "Pelanggan berhenti" }));
    expect(returned).toMatchObject({ status: "returned", subscription: null, qcStaffId: null });
    const [after] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId));
    expect(after!.onuDeviceId).toBeNull();

    // Kembali ke stok wajib QC
    const noQc = await status(deviceId, { status: "stock" });
    expect(noQc.status).toBe(400);
    expect((await j(noQc)).error).toContain("QC");
    const qc = await j(admin(`/api/inventory/onu-devices/${deviceId}/qc`, { method: "POST", body: { staffId: qcStaffId, label: "OK", note: "Reset pabrik" } }));
    expect(qc).toMatchObject({ qcStaffId, qcLabel: "OK", qcStaffName: "NOC Uji Inventaris" });
    const back = await j(status(deviceId, { status: "stock" }));
    expect(back.status).toBe("stock");
    expect(back.allowedTransitions).toEqual(["installed", "faulty", "lost"]);

    // Rusak -> hilang (final)
    expect((await status(other!.id, { status: "faulty" })).status).toBe(200);
    const lost = await j(status(other!.id, { status: "lost" }));
    expect(lost).toMatchObject({ status: "lost", allowedTransitions: [] });
    expect((await status(other!.id, { status: "stock" })).status).toBe(400);

    // Riwayat dari audit log, tanpa kolom rahasia
    const detail = await j(noc(`/api/inventory/onu-devices/${deviceId}`));
    const actions = detail.history.map((h: { action: string }) => h.action);
    expect(actions).toEqual(
      expect.arrayContaining(["onu_device.create", "onu_device.install", "onu_device.release", "onu_device.qc", "onu_device.status", "onu_device.reveal"]),
    );
    expect(JSON.stringify(detail.history)).not.toMatch(/Enc"/);
  });

  it("installOnu & releaseOnu (layanan untuk work order)", async () => {
    const [device] = await db.select().from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000200"));
    const installed = await db.transaction((tx) => installOnu(tx, { onuDeviceId: device!.id, subscriptionId: subscription2Id }));
    expect(installed.status).toBe("installed");
    // ONT yang sudah terpasang tidak bisa dipasang lagi
    await expect(db.transaction((tx) => installOnu(tx, { onuDeviceId: device!.id, subscriptionId }))).rejects.toSatisfy(
      (e: unknown) => e instanceof HTTPException && e.status === 400,
    );
    // Lepas lewat id layanan (mis. WO dismantle)
    const released = await db.transaction((tx) => releaseOnu(tx, { subscriptionId: subscription2Id, status: "faulty", note: "Adaptor rusak" }));
    expect(released.status).toBe("faulty");
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscription2Id));
    expect(sub!.onuDeviceId).toBeNull();
    await expect(db.transaction((tx) => releaseOnu(tx, { subscriptionId: subscription2Id }))).rejects.toSatisfy(
      (e: unknown) => e instanceof HTTPException && e.status === 400,
    );
    // Riwayat layanan ikut tercatat (tampil di profil pelanggan)
    const subLogs = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, "subscription"), eq(auditLogs.entityId, subscription2Id)));
    expect(subLogs.map((l) => l.action).sort()).toEqual(["subscription.onu_install", "subscription.onu_release"]);
  });

  it("model: prefix terkunci bila sudah ada ONT, counter tidak boleh turun, tidak bisa dihapus", async () => {
    expect((await admin(`/api/inventory/ont-models/${modelId}`, { method: "PATCH", body: { prefix: "BARU" } })).status).toBe(409);
    expect((await admin(`/api/inventory/ont-models/${modelId}`, { method: "PATCH", body: { lastNumber: 3 } })).status).toBe(400);
    const raised = await j(admin(`/api/inventory/ont-models/${modelId}`, { method: "PATCH", body: { lastNumber: 50, provisioningTemplate: "  " } }));
    expect(raised).toMatchObject({ lastNumber: 50, provisioningTemplate: null });
    const next = await j(admin("/api/inventory/onu-devices", { method: "POST", body: { modelId, gponSn: "ZTEG00000501" } }));
    expect(next.assetCode).toBe("UJIF609-051");
    const del = await admin(`/api/inventory/ont-models/${modelId}`, { method: "DELETE" });
    expect(del.status).toBe(409);
    expect((await j(del)).error).toBe("Model ONT masih dipakai perangkat ONT atau tidak ditemukan");

    const models = await j(noc("/api/inventory/ont-models"));
    const m = models.find((x: { id: string }) => x.id === modelId);
    expect(m).toMatchObject({ deviceCount: 17, installedCount: 0 });
  });
});
