/**
 * Saat kirim otomatis WhatsApp dinyalakan, pesan "Ditahan" yang basi dibatalkan, bukan terkirim
 * (keputusan owner #78/#85/#148). Data fiktif: "Pelanggan Contoh", nomor 62812000xxxx.
 */
import { addDays, reminderDedupeKey, STALE_AUTO_ON_CANCEL_REASON, todayLocal } from "@omvi/core";
import { and, eq, inArray } from "@omvi/db";
import { auditLogs, customers, messageOutbox, packages, subscriptions } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { reminderDueDateFromKey } from "../src/services/stale-messages";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const TODAY = todayLocal();
const HOUR = 3_600_000;
const WA = { autoEnabled: false, minDelaySec: 5, maxDelaySec: 20, dailyLimit: 200 };

let owner: Client, superAdmin: Client, admin: Client, kasir: Client;
const created = { subs: [] as string[], customers: [] as string[], packages: [] as string[], messages: [] as string[] };
let seq = 0;

async function addSub(o: { status?: "active" | "isolated"; nextDueDate: string }) {
  const tag = `${Date.now() % 1_000_000}${++seq}`;
  const [pkg] = await db.insert(packages).values({ name: `Paket Basi ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: `PAKET-B${tag}` }).returning();
  created.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `BSI${tag}`, name: `Pelanggan Contoh ${tag}`, phone: `08120000${String(seq).padStart(4, "0")}` }).returning();
  created.customers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({ customerId: customer!.id, packageId: pkg!.id, status: o.status ?? "active", nextDueDate: o.nextDueDate, pppoeUsername: `basi-${tag}` })
    .returning();
  created.subs.push(sub!.id);
  return sub!;
}

async function addHeld(over: Partial<typeof messageOutbox.$inferInsert> = {}) {
  const [row] = await db
    .insert(messageOutbox)
    .values({
      channel: "waha",
      status: "held",
      holdReason: "Kirim otomatis dimatikan",
      toChatId: "62812000000001@c.us",
      toLabel: "Pelanggan Contoh",
      body: "Pesan uji",
      scheduledAt: new Date(),
      ...over,
    })
    .returning();
  created.messages.push(row!.id);
  return row!;
}
const statusOf = async (id: string) => (await db.select().from(messageOutbox).where(eq(messageOutbox.id, id)))[0]!;
const saveWa = (who: Client, autoEnabled: boolean) => who("/api/settings/whatsapp", { method: "PUT", body: { ...WA, autoEnabled } });

beforeAll(async () => {
  owner = await loginAs("basi-owner@test.local", ["owner"]);
  superAdmin = await loginAs("basi-super@test.local", ["super_admin"]);
  admin = await loginAs("basi-admin@test.local", ["admin"]);
  kasir = await loginAs("basi-kasir@test.local", ["kasir"]);
});

afterAll(async () => {
  await saveWaOff();
  if (created.messages.length) await db.delete(messageOutbox).where(inArray(messageOutbox.id, created.messages));
  if (created.subs.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  }
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  await pool.end();
});

async function saveWaOff() {
  await saveWa(owner, false);
}

/** Pesan Ditahan sisa tes lain (database uji dipakai bersama) tidak boleh ikut terhitung. */
async function clearHeld() {
  // Catatan audit pembatalan dari tes lain ikut dibersihkan supaya pemeriksaan audit memakai catatan tes ini saja
  await db.delete(auditLogs).where(eq(auditLogs.action, "message.cancel_stale"));
  await db.delete(messageOutbox).where(and(eq(messageOutbox.channel, "waha"), eq(messageOutbox.status, "held")));
}

describe("kunci dedupe reminder", () => {
  it("mengambil tanggal jatuh tempo dari kunci reminder; kunci lain null", () => {
    const key = reminderDedupeKey("0b7d7a52-6d38-4f43-9a54-1f2a3b4c5d6e", "2026-12-17", 2);
    expect(reminderDueDateFromKey(key)).toBe("2026-12-17");
    expect(reminderDueDateFromKey("isolir:abc:2026-12-17")).toBeNull();
    expect(reminderDueDateFromKey(null)).toBeNull();
  });
});

describe("menyalakan kirim otomatis membatalkan pesan basi", () => {
  it("membatalkan pesan > 24 jam, reminder yang sudah dibayar, dan ISOLIR yang sudah tidak isolir; sisanya tetap Ditahan", async () => {
    await saveWaOff();
    await clearHeld();
    const due = addDays(TODAY, 1);
    const subPaid = await addSub({ nextDueDate: addDays(TODAY, 31) }); // sudah dibayar melewati jatuh tempo pesan
    const subOwing = await addSub({ nextDueDate: due }); // masih berutang: reminder masih berlaku
    const subIsolated = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, -5) });
    const subActive = await addSub({ nextDueDate: addDays(TODAY, 20) });

    const tooOld = await addHeld({ templateKey: "AKTIVASI", scheduledAt: new Date(Date.now() - 25 * HOUR) });
    const paidReminder = await addHeld({ templateKey: "REMINDER_H1", refType: "subscription", refId: subPaid.id, dedupeKey: reminderDedupeKey(subPaid.id, due, 1) });
    const validReminder = await addHeld({ templateKey: "REMINDER_H1", refType: "subscription", refId: subOwing.id, dedupeKey: reminderDedupeKey(subOwing.id, due, 1) });
    const staleIsolir = await addHeld({ templateKey: "ISOLIR", refType: "subscription", refId: subActive.id, dedupeKey: `isolir:${subActive.id}:${TODAY}` });
    const validIsolir = await addHeld({ templateKey: "ISOLIR", refType: "subscription", refId: subIsolated.id, dedupeKey: `isolir:${subIsolated.id}:${TODAY}` });
    const fresh = await addHeld({ templateKey: "AKTIVASI", scheduledAt: new Date(Date.now() - 23 * HOUR) });
    const manual = await addHeld({ channel: "manual", status: "manual_pending", holdReason: null, templateKey: "AKTIVASI", scheduledAt: new Date(Date.now() - 48 * HOUR) });
    const sent = await addHeld({ status: "sent", holdReason: null, templateKey: "AKTIVASI", scheduledAt: new Date(Date.now() - 48 * HOUR) });

    const res = await saveWa(owner, true);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ autoEnabled: true, staleCancelled: 3 });

    for (const m of [tooOld, paidReminder, staleIsolir]) {
      expect(await statusOf(m.id), m.templateKey ?? "").toMatchObject({ status: "cancelled", holdReason: `Dibatalkan otomatis: ${STALE_AUTO_ON_CANCEL_REASON}` });
    }
    for (const m of [validReminder, validIsolir, fresh]) expect((await statusOf(m.id)).status).toBe("held");
    expect((await statusOf(manual.id)).status).toBe("manual_pending");
    expect((await statusOf(sent.id)).status).toBe("sent");

    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, "message.cancel_stale"));
    expect(log).toBeDefined();
    expect(log!.after).toMatchObject({ reason: STALE_AUTO_ON_CANCEL_REASON, total: 3, tooOld: 1, paidReminder: 1, notIsolated: 1 });
    await db.delete(auditLogs).where(eq(auditLogs.action, "message.cancel_stale"));
  });

  it("hanya saat berubah dari mati ke nyala: menyimpan ulang saat sudah nyala atau mematikan tidak membatalkan apa pun", async () => {
    await saveWaOff();
    await clearHeld();
    const old = await addHeld({ templateKey: "AKTIVASI", scheduledAt: new Date(Date.now() - 30 * HOUR) });
    // Mati -> mati
    const off = await j(saveWa(owner, false));
    expect(off.staleCancelled).toBeUndefined();
    expect((await statusOf(old.id)).status).toBe("held");
    // Mati -> nyala
    expect((await j(saveWa(owner, true))).staleCancelled).toBe(1);
    // Nyala -> nyala: pesan basi baru tidak ikut dibatalkan
    const old2 = await addHeld({ templateKey: "AKTIVASI", scheduledAt: new Date(Date.now() - 30 * HOUR) });
    const again = await j(saveWa(owner, true));
    expect(again.staleCancelled).toBeUndefined();
    expect((await statusOf(old2.id)).status).toBe("held");
    await saveWaOff();
    await db.delete(auditLogs).where(eq(auditLogs.action, "message.cancel_stale"));
  });

  it("tanpa pesan basi: tetap melapor 0 dan mencatat audit", async () => {
    await saveWaOff();
    await clearHeld();
    const res = await j(saveWa(superAdmin, true));
    expect(res.staleCancelled).toBe(0);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "message.cancel_stale"));
    expect(logs.at(-1)!.after).toMatchObject({ total: 0 });
    await saveWaOff();
    await db.delete(auditLogs).where(eq(auditLogs.action, "message.cancel_stale"));
  });

  it("hanya owner/super admin yang boleh mengubah pengaturan WhatsApp", async () => {
    expect((await saveWa(admin, true)).status).toBe(403);
    expect((await saveWa(kasir, true)).status).toBe(403);
  });

  it("pengaturan yang ditolak validasi tidak menyentuh pesan Ditahan", async () => {
    await saveWaOff();
    await clearHeld();
    const old = await addHeld({ templateKey: "AKTIVASI", scheduledAt: new Date(Date.now() - 30 * HOUR) });
    const bad = await owner("/api/settings/whatsapp", { method: "PUT", body: { ...WA, autoEnabled: true, minDelaySec: 30, maxDelaySec: 5 } });
    expect(bad.status).toBe(400);
    expect((await statusOf(old.id)).status).toBe("held");
  });
});
