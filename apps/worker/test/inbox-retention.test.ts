/** Retensi Kotak Masuk WhatsApp: pesan lewat masa simpan (pengaturan inbox) dihapus, yang baru dipertahankan. */
import { createDb, eq, like } from "@omvi/db";
import { inboxConversations, inboxMessages, settings } from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { readRetentionMonths, runInboxRetention } from "../src/inbox-retention";

const { db, pool } = createDb({ max: 3, applicationName: "omvi-worker-inbox-retention-test" });
const DAY = 86_400_000;

afterAll(async () => {
  await db.delete(inboxConversations).where(like(inboxConversations.msisdn, "62812000099%"));
  await db.delete(settings).where(eq(settings.key, "inbox"));
  await pool.end();
});

async function putInbox(value: unknown) {
  await db.insert(settings).values({ key: "inbox", value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

describe("retensi kotak masuk", () => {
  it("bawaan 12 bulan bila pengaturan tidak ada atau rusak", async () => {
    await db.delete(settings).where(eq(settings.key, "inbox"));
    expect(await readRetentionMonths(db)).toBe(12);
    await putInbox({ retentionMonths: "banyak" });
    expect(await readRetentionMonths(db)).toBe(12);
  });

  it("menghapus pesan yang lewat masa simpan dan percakapan yang kosong", async () => {
    await putInbox({ retentionMonths: 3 });
    const now = new Date("2026-12-15T00:00:00Z");
    const [oldConv] = await db.insert(inboxConversations).values({ msisdn: "6281200009901", lastMessageAt: new Date(now.getTime() - 200 * DAY) }).returning();
    const [mixed] = await db.insert(inboxConversations).values({ msisdn: "6281200009902", lastMessageAt: now }).returning();
    await db.insert(inboxMessages).values([
      { conversationId: oldConv!.id, wahaId: "UJIRET-1", body: "lama", receivedAt: new Date(now.getTime() - 200 * DAY) },
      { conversationId: mixed!.id, wahaId: "UJIRET-2", body: "lama", receivedAt: new Date(now.getTime() - 100 * DAY) },
      { conversationId: mixed!.id, wahaId: "UJIRET-3", body: "baru", receivedAt: new Date(now.getTime() - 10 * DAY) },
    ]);
    const r = await runInboxRetention(db, now);
    expect(r).toMatchObject({ months: 3, messages: 2, conversations: 1 });
    expect(await db.select().from(inboxConversations).where(eq(inboxConversations.id, oldConv!.id))).toHaveLength(0);
    const left = await db.select().from(inboxMessages).where(eq(inboxMessages.conversationId, mixed!.id));
    expect(left.map((m) => m.wahaId)).toEqual(["UJIRET-3"]);
    expect(await runInboxRetention(db, now)).toMatchObject({ messages: 0, conversations: 0 });
  });
});
