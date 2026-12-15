/**
 * Tiket otomatis dari alarm NOC. Logikanya sejajar dengan createTicket / applyTicketStatus di
 * apps/api/src/services/tickets.ts (worker tidak mengimpor kode API): nomor dari tabel counters, SLA dari pengaturan
 * "helpdesk", event timeline + audit log pada transaksi yang sama. Aktor: "Sistem NOC" (tanpa user).
 *
 * Aturan:
 * - SATU tiket per gangguan: alarm akar membuat tiket; alarm anak memakai tiket induknya (ticket_id disalin).
 * - Bila alarm akar baru muncul untuk lingkup yang sama dengan alarm sebelumnya yang tiketnya masih aktif
 *   (mis. gangguan putus-nyambung), tiket lama dipakai lagi dan diberi catatan, bukan tiket baru.
 * - Bila alarm anak sudah punya tiket sebelum induknya muncul (mis. ODP dinaikkan menjadi RK), tiket itu dipakai induknya.
 */
import {
  alarmTicketTexts,
  assertTicketTransition,
  ALARM_TICKET_PRIORITY,
  formatAlarmDuration,
  formatTicketCode,
  slaDueAt,
  ticketCounterKey,
  ticketYymm,
  type AlarmSeverity,
  type AlarmScopeType,
  type TicketSlaHours,
  TICKET_ACTIVE_STATUSES,
} from "@omvi/core";
import { and, eq, inArray, isNull, sql, type DbOrTx } from "@omvi/db";
import { alarms, auditLogs, counters, ticketEvents, tickets } from "@omvi/db/schema";

export const SYSTEM_NOC_LABEL = "Sistem NOC";

type AlarmRow = typeof alarms.$inferSelect;

async function nextCounterValue(tx: DbOrTx, key: string): Promise<number> {
  const [row] = await tx
    .insert(counters)
    .values({ key, value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return row!.value;
}

export interface AutoTicketContext {
  now: Date;
  slaHours: TicketSlaHours;
  /** Label lingkup (kode ODP/RK/PON, nama OLT/router) dan teks waktu mulai untuk deskripsi. */
  scopeLabel: string;
  startedAtText: string;
  /** Pelanggan untuk alarm lingkup "subscription" (selain itu null). */
  customer?: { customerId: string; subscriptionId: string } | null;
}

export interface AutoTicketResult {
  ticketId: string;
  code: string;
  /** created = tiket baru; reused = tiket lama yang masih aktif dipakai lagi. */
  outcome: "created" | "reused";
}

async function activeTicket(tx: DbOrTx, id: string) {
  const [t] = await tx
    .select({ id: tickets.id, code: tickets.code, status: tickets.status })
    .from(tickets)
    .where(and(eq(tickets.id, id), inArray(tickets.status, [...TICKET_ACTIVE_STATUSES])));
  return t;
}

/**
 * Cari tiket aktif yang bisa dipakai alarm ini: milik anak yang masih terbuka, atau milik alarm sebelumnya di lingkup
 * yang sama (sudah padam) yang tiketnya belum selesai.
 */
async function findReusableTicket(tx: DbOrTx, alarm: AlarmRow): Promise<{ id: string; code: string; via: "child" | "previous" } | null> {
  const children = await tx
    .select({ ticketId: alarms.ticketId })
    .from(alarms)
    .where(and(eq(alarms.parentAlarmId, alarm.id), isNull(alarms.clearedAt)));
  for (const c of children) {
    if (!c.ticketId) continue;
    const t = await activeTicket(tx, c.ticketId);
    if (t) return { id: t.id, code: t.code, via: "child" };
  }
  const previous = await tx
    .select({ ticketId: alarms.ticketId })
    .from(alarms)
    .where(and(eq(alarms.scopeType, alarm.scopeType), eq(alarms.scopeId, alarm.scopeId), sql`${alarms.id} <> ${alarm.id}`, sql`${alarms.ticketId} is not null`))
    .orderBy(sql`${alarms.startedAt} desc`)
    .limit(3);
  for (const p of previous) {
    const t = await activeTicket(tx, p.ticketId!);
    if (t) return { id: t.id, code: t.code, via: "previous" };
  }
  return null;
}

/** Buat (atau pakai ulang) tiket untuk alarm akar yang sudah melewati jeda, lalu tautkan ke alarm. Satu alarm = paling banyak satu tiket. */
export async function createAutoTicket(tx: DbOrTx, alarm: AlarmRow, ctx: AutoTicketContext): Promise<AutoTicketResult> {
  // Kunci baris alarm: dua proses tidak membuat tiket ganda untuk alarm yang sama
  const [locked] = await tx.select({ ticketId: alarms.ticketId }).from(alarms).where(eq(alarms.id, alarm.id)).for("update");
  if (locked?.ticketId) {
    const [t] = await tx.select({ code: tickets.code }).from(tickets).where(eq(tickets.id, locked.ticketId));
    return { ticketId: locked.ticketId, code: t?.code ?? "", outcome: "reused" };
  }

  const reusable = await findReusableTicket(tx, alarm);
  if (reusable) {
    await tx.update(alarms).set({ ticketId: reusable.id }).where(eq(alarms.id, alarm.id));
    await tx.insert(ticketEvents).values({
      ticketId: reusable.id,
      kind: "update",
      visibility: "internal",
      body:
        reusable.via === "child"
          ? `Gangguan meluas: alarm "${alarm.title}" kini menjadi alarm induk tiket ini.`
          : `Gangguan muncul lagi: alarm "${alarm.title}" terdeteksi sejak ${ctx.startedAtText}.`,
      meta: { alarmId: alarm.id, source: "alarm" },
    });
    return { ticketId: reusable.id, code: reusable.code, outcome: "reused" };
  }

  const texts = alarmTicketTexts(
    { scopeType: alarm.scopeType as AlarmScopeType, title: alarm.title, detail: alarm.detail, affectedCount: alarm.affectedCount, startedAt: alarm.startedAt },
    ctx.scopeLabel,
    ctx.startedAtText,
  );
  const priority = ALARM_TICKET_PRIORITY[alarm.severity as AlarmSeverity];
  const yymm = ticketYymm(ctx.now);
  const code = formatTicketCode(yymm, await nextCounterValue(tx, ticketCounterKey(yymm)));
  const [ticket] = await tx
    .insert(tickets)
    .values({
      code,
      customerId: ctx.customer?.customerId ?? null,
      subscriptionId: ctx.customer?.subscriptionId ?? null,
      channel: "alarm",
      category: "internet_mati",
      priority,
      subject: texts.subject,
      description: texts.description,
      slaStartedAt: ctx.now,
      slaDueAt: slaDueAt(ctx.now, priority, ctx.slaHours),
      createdBy: null,
    })
    .returning();
  await tx.insert(ticketEvents).values({
    ticketId: ticket!.id,
    kind: "created",
    visibility: "internal",
    body: "Tiket dibuat otomatis dari alarm NOC (Internet mati)",
    toStatus: "open",
    meta: { alarmId: alarm.id, source: "alarm" },
  });
  await tx.insert(auditLogs).values({
    actorUserId: null,
    actorLabel: SYSTEM_NOC_LABEL,
    action: "ticket.create",
    entityType: "ticket",
    entityId: ticket!.id,
    after: { code, channel: "alarm", priority, alarmId: alarm.id, scopeType: alarm.scopeType },
  });
  await tx.update(alarms).set({ ticketId: ticket!.id }).where(eq(alarms.id, alarm.id));
  return { ticketId: ticket!.id, code, outcome: "created" };
}

/** Anak yang masih terbuka memakai tiket induknya. Dipanggil setiap siklus (idempoten). */
export async function inheritParentTickets(tx: DbOrTx): Promise<number> {
  const res = await tx.execute(sql`
    update alarms c set ticket_id = p.ticket_id
    from alarms p
    where c.parent_alarm_id = p.id and c.cleared_at is null and c.ticket_id is null
      and p.cleared_at is null and p.ticket_id is not null`);
  return res.rowCount ?? 0;
}

/** Catat "alarm pulih" di tiket (sekali per alarm yang padam). */
export async function recordAlarmRecovered(tx: DbOrTx, alarm: AlarmRow, clearedAt: Date): Promise<void> {
  if (!alarm.ticketId) return;
  await tx.insert(ticketEvents).values({
    ticketId: alarm.ticketId,
    kind: "update",
    visibility: "internal",
    body: `Alarm pulih: ${alarm.title} (durasi ${formatAlarmDuration(clearedAt.getTime() - alarm.startedAt.getTime())}).`,
    meta: { alarmId: alarm.id, source: "alarm", event: "pulih" },
  });
}

/**
 * Selesaikan tiket otomatis (hanya bila pengaturan autoResolveTicket aktif) saat tidak ada lagi alarm terbuka yang
 * memakainya. Tiket yang sudah ditangani staf ke status lain tetap mengikuti aturan transisi.
 */
export async function maybeAutoResolveTicket(tx: DbOrTx, ticketId: string, now: Date): Promise<boolean> {
  const [open] = await tx.select({ id: alarms.id }).from(alarms).where(and(eq(alarms.ticketId, ticketId), isNull(alarms.clearedAt))).limit(1);
  if (open) return false;
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for("update");
  if (!t || !(TICKET_ACTIVE_STATUSES as readonly string[]).includes(t.status)) return false;
  const note = "Semua alarm terkait sudah pulih (diselesaikan otomatis oleh Sistem NOC).";
  assertTicketTransition(t.status, "resolved", { note });
  await tx
    .update(tickets)
    .set({ status: "resolved", resolvedAt: now, resolution: note, ...(t.firstResponseAt ? {} : { firstResponseAt: now }) })
    .where(eq(tickets.id, ticketId));
  await tx.insert(ticketEvents).values({ ticketId, kind: "status", fromStatus: t.status, toStatus: "resolved", body: note, meta: { source: "alarm" } });
  await tx.insert(auditLogs).values({
    actorUserId: null,
    actorLabel: SYSTEM_NOC_LABEL,
    action: "ticket.status",
    entityType: "ticket",
    entityId: ticketId,
    before: { status: t.status },
    after: { status: "resolved", note },
  });
  return true;
}
