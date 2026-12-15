/**
 * Inti transaksional tiket bersama (src/tickets.ts): nomor, insert + event + audit, perubahan status.
 * Setiap tes berjalan di transaksi yang di-rollback; waktu tetap tahun 2031 supaya counter tidak menyentuh data asli.
 */
import "../src/load-env";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, insertTicketWithEvents, nextTicketCode, writeTicketStatusChange, type DbOrTx } from "../src/index";
import { auditLogs, ticketEvents, tickets } from "../src/schema";

const { db, pool } = createDb({ max: 2, applicationName: "omvi-test-tickets" });
const reachable = await pool.query("select 1").then(
  () => true,
  () => false,
);
afterAll(() => pool.end());

class Rollback extends Error {}
async function inRollback(fn: (tx: DbOrTx) => Promise<void>) {
  await expect(
    db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

const NOW = new Date("2031-05-10T03:00:00Z");
const SLA = { urgent: 2, high: 4, normal: 24, low: 72 };
const SYSTEM = { userId: null, label: "Sistem Uji" };

describe.skipIf(!reachable)("inti tiket bersama (@omvi/db)", () => {
  it("nomor tiket naik per bulan dan format TKT-YYMM-NNNN", async () => {
    await inRollback(async (tx) => {
      expect(await nextTicketCode(tx, NOW)).toBe("TKT-3105-0001");
      expect(await nextTicketCode(tx, NOW)).toBe("TKT-3105-0002");
      expect(await nextTicketCode(tx, new Date("2031-06-01T03:00:00Z"))).toBe("TKT-3106-0001");
    });
  });

  it("insertTicketWithEvents: tiket + SLA dari prioritas + event 'created' + audit, pelaku sistem tanpa user", async () => {
    await inRollback(async (tx) => {
      const t = await insertTicketWithEvents(tx, {
        customerId: null,
        subscriptionId: null,
        channel: "alarm",
        category: "internet_mati",
        priority: "high",
        subject: "Uji inti tiket",
        description: "Deskripsi uji",
        now: NOW,
        slaHours: SLA,
        actor: SYSTEM,
        createdEventBody: "Dibuat oleh uji",
        createdEventMeta: { source: "uji" },
        auditAfter: (row) => ({ code: row.code, hanya: "ini" }),
      });
      expect(t).toMatchObject({ code: "TKT-3105-0001", status: "open", channel: "alarm", priority: "high", createdBy: null });
      expect(t.slaStartedAt.getTime()).toBe(NOW.getTime());
      expect(t.slaDueAt.getTime()).toBe(NOW.getTime() + 4 * 3_600_000);

      const events = await tx.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ kind: "created", visibility: "internal", toStatus: "open", body: "Dibuat oleh uji", actorUserId: null, meta: { source: "uji" } });

      const [audit] = await tx.select().from(auditLogs).where(and(eq(auditLogs.entityId, t.id), eq(auditLogs.action, "ticket.create")));
      expect(audit).toMatchObject({ entityType: "ticket", actorUserId: null, actorLabel: "Sistem Uji", after: { code: "TKT-3105-0001", hanya: "ini" } });
    });
  });

  it("auditAfter bawaan = seluruh baris tiket", async () => {
    await inRollback(async (tx) => {
      const t = await insertTicketWithEvents(tx, {
        customerId: null,
        subscriptionId: null,
        channel: "telepon",
        category: "lainnya",
        priority: "normal",
        subject: "Uji audit bawaan",
        now: NOW,
        slaHours: SLA,
        actor: SYSTEM,
        createdEventBody: "x",
      });
      const [audit] = await tx.select().from(auditLogs).where(and(eq(auditLogs.entityId, t.id), eq(auditLogs.action, "ticket.create")));
      expect(audit!.after).toMatchObject({ id: t.id, code: t.code, subject: "Uji audit bawaan" });
    });
  });

  it("writeTicketStatusChange: kolom waktu per status, event status, audit; respons pertama hanya sekali", async () => {
    await inRollback(async (tx) => {
      const t = await insertTicketWithEvents(tx, {
        customerId: null,
        subscriptionId: null,
        channel: "alarm",
        category: "internet_mati",
        priority: "normal",
        subject: "Uji status",
        now: NOW,
        slaHours: SLA,
        actor: SYSTEM,
        createdEventBody: "x",
      });
      const later = new Date(NOW.getTime() + 3_600_000);
      const resolved = await writeTicketStatusChange(tx, { ticket: t, to: "resolved", note: "Sudah pulih", now: later, actor: SYSTEM, eventMeta: { source: "uji" } });
      expect(resolved).toMatchObject({ status: "resolved", resolution: "Sudah pulih" });
      expect(resolved.resolvedAt?.getTime()).toBe(later.getTime());
      expect(resolved.firstResponseAt?.getTime()).toBe(later.getTime());

      const events = await tx.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.kind, "status")));
      expect(events[0]).toMatchObject({ fromStatus: "open", toStatus: "resolved", body: "Sudah pulih", meta: { source: "uji" } });
      const [audit] = await tx.select().from(auditLogs).where(and(eq(auditLogs.entityId, t.id), eq(auditLogs.action, "ticket.status")));
      expect(audit).toMatchObject({ before: { status: "open" }, after: { status: "resolved", note: "Sudah pulih" }, actorLabel: "Sistem Uji" });

      // Penutupan sesudahnya tidak menimpa respons pertama
      const evenLater = new Date(later.getTime() + 3_600_000);
      const closed = await writeTicketStatusChange(tx, { ticket: resolved, to: "closed", note: null, now: evenLater, actor: SYSTEM });
      expect(closed.closedAt?.getTime()).toBe(evenLater.getTime());
      expect(closed.firstResponseAt?.getTime()).toBe(later.getTime());
      const [row] = await tx.select().from(tickets).where(eq(tickets.id, t.id));
      expect(row!.status).toBe("closed");
    });
  });
});
