/**
 * Persetujuan RAB berbatas nominal (keputusan owner #64): admin boleh menyetujui RAB sampai batas
 * yang diatur owner di Pengaturan (setting "inventory"), di atasnya hanya owner/super admin.
 * Data fiktif: email appr-*@test.local, "RAB Uji ...".
 */
import { eq, inArray } from "@omvi/db";
import { auditLogs, purchaseRequests } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

let owner: Client, superAdmin: Client, admin: Client, kasir: Client, noc: Client;
const created: string[] = [];

async function newRab(total: number, submit = true): Promise<string> {
  const res = await admin("/api/inventory/purchase-requests", {
    method: "POST",
    body: { title: `RAB Uji Persetujuan ${total}`, lines: [{ itemName: "Barang uji", qty: 2, unitPrice: total / 2 }] },
  });
  expect(res.status, await res.clone().text()).toBe(201);
  const id = (await res.json() as { id: string }).id;
  created.push(id);
  if (submit) expect((await admin(`/api/inventory/purchase-requests/${id}/status`, { method: "POST", body: { status: "submitted" } })).status).toBe(200);
  return id;
}
const approve = (who: Client, id: string) => who(`/api/inventory/purchase-requests/${id}/status`, { method: "POST", body: { status: "approved" } });
const setLimit = (value: unknown, who: Client = owner) => who("/api/settings/inventory", { method: "PUT", body: value });

beforeAll(async () => {
  owner = await loginAs("appr-owner@test.local", ["owner"]);
  superAdmin = await loginAs("appr-super@test.local", ["super_admin"]);
  admin = await loginAs("appr-admin@test.local", ["admin"]);
  kasir = await loginAs("appr-kasir@test.local", ["kasir"]);
  noc = await loginAs("appr-noc@test.local", ["noc"]);
});

afterAll(async () => {
  await setLimit({ approvalLimit: 0 });
  if (created.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created));
    await db.delete(purchaseRequests).where(inArray(purchaseRequests.id, created));
  }
  await pool.end();
});

describe("pengaturan batas persetujuan admin", () => {
  it("bawaan 0 (admin tidak boleh menyetujui); hanya owner/super admin yang boleh mengubah", async () => {
    const saved = await j(owner("/api/settings"));
    expect(saved.inventory).toEqual({ approvalLimit: 0 });
    expect((await setLimit({ approvalLimit: 100_000 }, admin)).status).toBe(403);
    expect((await setLimit({ approvalLimit: 100_000 }, kasir)).status).toBe(403);
    expect((await setLimit({ approvalLimit: 100_000 }, superAdmin)).status).toBe(200);
    expect((await setLimit({ approvalLimit: 0 }, superAdmin)).status).toBe(200);
  });

  it("validasi: tidak boleh negatif, pecahan, atau bukan angka", async () => {
    for (const bad of [{ approvalLimit: -1 }, { approvalLimit: 1.5 }, { approvalLimit: "100" }, { approvalLimit: 1e15 }]) {
      expect((await setLimit(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.entityId, "inventory"));
    expect(audit.length).toBeGreaterThan(0);
  });
});

describe("persetujuan RAB oleh admin", () => {
  it("batas 0: admin ditolak 403, owner dan super admin boleh", async () => {
    await setLimit({ approvalLimit: 0 });
    const a = await newRab(100_000);
    const denied = await approve(admin, a);
    expect(denied.status).toBe(403);
    expect((await j(denied)).error).toMatch(/owner\/super admin/);
    const b = await newRab(100_000);
    expect((await approve(owner, b)).status).toBe(200);
    const c = await newRab(100_000);
    expect((await j(approve(superAdmin, c))).status).toBe("approved");
  });

  it("total di bawah atau sama dengan batas: admin boleh, tercatat siapa yang menyetujui", async () => {
    await setLimit({ approvalLimit: 500_000 });
    const under = await newRab(300_000);
    const approved = await j(approve(admin, under));
    expect(approved).toMatchObject({ status: "approved", total: 300_000 });
    expect(approved.approvedByName).toMatch(/admin/);
    const edge = await newRab(500_000);
    expect((await approve(admin, edge)).status).toBe(200);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, edge));
    expect(logs.find((l) => l.action === "purchase_request.approved")?.after).toMatchObject({ approvedByAdminUnderLimit: true });
  });

  it("total di atas batas: admin 403 dengan pesan Indonesia, owner tetap boleh", async () => {
    await setLimit({ approvalLimit: 500_000 });
    const big = await newRab(500_002);
    const denied = await approve(admin, big);
    expect(denied.status).toBe(403);
    const message = (await j(denied)).error as string;
    expect(message).toMatch(/melebihi batas persetujuan admin/);
    expect(message).toContain("500.002");
    expect(message).toContain("500.000");
    const [row] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, big));
    expect(row!.status).toBe("submitted");
    expect((await approve(owner, big)).status).toBe(200);
  });

  it("total dihitung server dari baris RAB, bukan dari isian klien", async () => {
    await setLimit({ approvalLimit: 100_000 });
    const id = await newRab(80_000, false);
    // Diubah naik selagi draft: total baru yang menentukan
    expect((await admin(`/api/inventory/purchase-requests/${id}`, { method: "PATCH", body: { lines: [{ itemName: "Barang uji", qty: 10, unitPrice: 50_000 }] } })).status).toBe(200);
    expect((await admin(`/api/inventory/purchase-requests/${id}/status`, { method: "POST", body: { status: "submitted" } })).status).toBe(200);
    expect((await approve(admin, id)).status).toBe(403);
    // Klien tidak bisa menyisipkan total palsu: kolom tak dikenal diabaikan, keputusan tetap berdasar baris
    const fake = await admin(`/api/inventory/purchase-requests/${id}/status`, { method: "POST", body: { status: "approved", total: 1 } });
    expect(fake.status).toBe(403);
  });

  it("transisi tidak sah tetap ditolak (draft tidak bisa langsung disetujui) dan role lain tidak punya akses", async () => {
    await setLimit({ approvalLimit: 1_000_000 });
    const draft = await newRab(100_000, false);
    // admin dalam batas, tetapi RAB belum diajukan: aturan alur status
    expect((await approve(admin, draft)).status).toBe(400);
    expect((await approve(kasir, draft)).status).toBe(403);
    expect((await approve(noc, draft)).status).toBe(403);
  });

  it("detail RAB memberi info persetujuan per pengguna untuk tampilan tombol", async () => {
    await setLimit({ approvalLimit: 200_000 });
    const small = await newRab(150_000);
    const large = await newRab(250_000);
    expect((await j(admin(`/api/inventory/purchase-requests/${small}`))).approval).toEqual({ adminLimit: 200_000, canApprove: true, denyReason: null });
    const big = (await j(admin(`/api/inventory/purchase-requests/${large}`))).approval;
    expect(big).toMatchObject({ adminLimit: 200_000, canApprove: false });
    expect(big.denyReason).toMatch(/melebihi batas/);
    expect((await j(owner(`/api/inventory/purchase-requests/${large}`))).approval).toMatchObject({ canApprove: true });
  });
});
