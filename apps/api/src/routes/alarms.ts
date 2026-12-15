/**
 * Alarm NOC (ditulis mesin alarm apps/worker): daftar alarm aktif (alarm akar dulu, anak lewat detail), riwayat,
 * detail dengan anak & pelanggan terdampak, ack dengan catatan, jendela pemeliharaan terencana per lingkup,
 * hitungan untuk lencana navigasi, status alarm untuk peta dan bagian alarm di profil pelanggan.
 * Hanya role NOC & admin (owner/super admin selalu boleh). Aturan & istilah: docs/alarm-noc.md.
 */
import {
  ALARM_SCOPE_TYPES,
  ALARM_SEVERITIES,
  ALARM_SEVERITY_RANK,
  ALARM_TYPES,
  type AlarmScopeType,
  type AlarmSeverity,
} from "@omvi/core";
import { and, desc, eq, gt, inArray, isNotNull, isNull, or, sql, type SQL } from "@omvi/db";
import { alarmMaintenance, alarms, networkDevices, odps, olts, ponPorts, rks, subscriptions, tickets } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import { loadAffectedCustomers, loadAreaScope, loadScopeLabels, scopeLabelKey } from "../services/alarms";
import type { AuthedEnv } from "../types";

const canUseAlarms = requireRole("noc", "admin");

const MAINTENANCE_SCOPES = ["subscription", "odp", "rk", "pon", "olt", "router"] as const;
const MAX_MAINTENANCE_MS = 14 * 86_400_000;

type AlarmRow = typeof alarms.$inferSelect;
type Joined = { alarm: AlarmRow; ticketCode: string | null; ticketStatus: string | null; childCount: number };

const severityRank = sql`case ${alarms.severity} when 'critical' then 3 when 'major' then 2 when 'minor' then 1 else 0 end`;

const csv = <T extends string>(allowed: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((s, ctx) => {
      if (!s) return undefined;
      const parts = s.split(",").map((x) => x.trim()).filter(Boolean);
      const bad = parts.find((p) => !(allowed as readonly string[]).includes(p));
      if (bad) {
        ctx.addIssue({ code: "custom", message: `nilai tidak dikenal: ${bad}` });
        return z.NEVER;
      }
      return parts as T[];
    });

const FilterQuery = z.object({
  scopeType: csv(ALARM_SCOPE_TYPES),
  type: csv(ALARM_TYPES),
  severity: csv(ALARM_SEVERITIES),
  areaId: z.uuid("Area tidak valid").optional(),
  /** Daftar aktif: sertakan alarm anak juga (bawaan hanya alarm akar). */
  includeChildren: z.enum(["true", "false"]).default("false"),
});

const HistoryQuery = FilterQuery.extend({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const AckBody = z.object({ note: z.string().trim().max(500).optional() });

const MaintenanceBody = z
  .object({
    scopeType: z.enum(MAINTENANCE_SCOPES),
    scopeId: z.uuid("Lingkup tidak valid"),
    startsAt: z.iso.datetime({ offset: true, message: "format waktu ISO 8601" }),
    endsAt: z.iso.datetime({ offset: true, message: "format waktu ISO 8601" }),
    reason: z.string().trim().min(3, "Alasan pemeliharaan wajib diisi").max(300),
  })
  .superRefine((b, ctx) => {
    const s = new Date(b.startsAt).getTime();
    const e = new Date(b.endsAt).getTime();
    if (e <= s) ctx.addIssue({ code: "custom", path: ["endsAt"], message: "Waktu selesai harus setelah waktu mulai" });
    else if (e - s > MAX_MAINTENANCE_MS) ctx.addIssue({ code: "custom", path: ["endsAt"], message: "Pemeliharaan maksimal 14 hari" });
    else if (e <= Date.now()) ctx.addIssue({ code: "custom", path: ["endsAt"], message: "Waktu selesai sudah lewat" });
  });

/** Kondisi SQL dari filter: lingkup, tipe, tingkat, dan area. */
async function filterConditions(q: z.infer<typeof FilterQuery>): Promise<SQL[] | null> {
  const where: SQL[] = [];
  if (q.scopeType?.length) where.push(inArray(alarms.scopeType, q.scopeType));
  if (q.type?.length) where.push(inArray(alarms.type, q.type));
  if (q.severity?.length) where.push(inArray(alarms.severity, q.severity));
  if (q.areaId) {
    const area = await loadAreaScope(q.areaId);
    if (!area) return null;
    const parts: SQL[] = [];
    if (area.odpIds.length) {
      parts.push(and(eq(alarms.scopeType, "odp"), inArray(alarms.scopeId, area.odpIds))!);
      parts.push(
        and(
          eq(alarms.scopeType, "subscription"),
          sql`${alarms.scopeId} in (select s.id from subscriptions s join odp_ports op on op.id = s.odp_port_id where op.odp_id in (${sql.join(area.odpIds.map((i) => sql`${i}::uuid`), sql`, `)}))`,
        )!,
      );
    }
    if (area.rkIds.length) parts.push(and(eq(alarms.scopeType, "rk"), inArray(alarms.scopeId, area.rkIds))!);
    if (area.ponId) parts.push(and(eq(alarms.scopeType, "pon"), eq(alarms.scopeId, area.ponId))!);
    if (area.oltId) parts.push(and(eq(alarms.scopeType, "olt"), eq(alarms.scopeId, area.oltId))!);
    if (!parts.length) return null;
    where.push(or(...parts)!);
  }
  return where;
}

const childCountSql = sql<number>`(select count(*)::int from alarms c where c.parent_alarm_id = ${alarms.id} and c.cleared_at is null)`;

async function selectJoined(where: SQL[], opts: { orderBy: SQL[]; limit?: number; offset?: number }): Promise<Joined[]> {
  const q = db
    .select({ alarm: alarms, ticketCode: tickets.code, ticketStatus: tickets.status, childCount: childCountSql })
    .from(alarms)
    .leftJoin(tickets, eq(tickets.id, alarms.ticketId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(...opts.orderBy)
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return q;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toAlarmDto(j: Joined, labels: Map<string, string>) {
  const a = j.alarm;
  return {
    id: a.id,
    scopeType: a.scopeType,
    scopeId: a.scopeId,
    scopeLabel: labels.get(scopeLabelKey(a.scopeType, a.scopeId)) ?? null,
    type: a.type,
    severity: a.severity,
    title: a.title,
    detail: a.detail,
    affectedCount: a.affectedCount,
    parentAlarmId: a.parentAlarmId,
    ticket: a.ticketId ? { id: a.ticketId, code: j.ticketCode, status: j.ticketStatus } : null,
    startedAt: a.startedAt.toISOString(),
    clearedAt: iso(a.clearedAt),
    ackAt: iso(a.ackAt),
    ackBy: a.ackBy,
    ackNote: a.ackNote,
    notifiedAt: iso(a.notifiedAt),
    childCount: j.childCount,
  };
}
export type AlarmDto = ReturnType<typeof toAlarmDto>;

async function toDtos(rows: Joined[]): Promise<AlarmDto[]> {
  const labels = await loadScopeLabels(rows.map((r) => r.alarm));
  return rows.map((r) => toAlarmDto(r, labels));
}

async function ackerNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((i): i is string => !!i))];
  if (!unique.length) return new Map();
  const { rows } = await db.execute<{ id: string; name: string }>(sql`select id, name from "user" where id in (${sql.join(unique.map((i) => sql`${i}`), sql`, `)})`);
  return new Map(rows.map((r) => [r.id, r.name]));
}

export const alarmRoutes = new Hono<AuthedEnv>()
  .use("*", canUseAlarms)

  // Alarm aktif: alarm akar dulu (tingkat tertinggi, lalu yang paling lama)
  .get("/", v("query", FilterQuery), async (c) => {
    const q = c.req.valid("query");
    const where = await filterConditions(q);
    if (where === null) return c.json({ items: [], total: 0 });
    where.push(isNull(alarms.clearedAt));
    if (q.includeChildren !== "true") where.push(isNull(alarms.parentAlarmId));
    const rows = await selectJoined(where, { orderBy: [desc(severityRank), sql`${alarms.startedAt} asc`], limit: 500 });
    const items = await toDtos(rows);
    return c.json({ items, total: items.length });
  })

  // Riwayat: alarm yang sudah pulih (alarm akar), terbaru dulu
  .get("/history", v("query", HistoryQuery), async (c) => {
    const q = c.req.valid("query");
    const where = await filterConditions(q);
    if (where === null) return c.json({ items: [], total: 0 });
    where.push(isNotNull(alarms.clearedAt));
    if (q.includeChildren !== "true") where.push(isNull(alarms.parentAlarmId));
    if (q.from) where.push(sql`${alarms.startedAt} >= ${new Date(q.from)}`);
    if (q.to) where.push(sql`${alarms.startedAt} <= ${new Date(q.to)}`);
    const rows = await selectJoined(where, { orderBy: [sql`${alarms.clearedAt} desc`], limit: q.limit, offset: q.offset });
    const [total] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(alarms)
      .where(and(...where));
    return c.json({ items: await toDtos(rows), total: total?.n ?? 0 });
  })

  // Hitungan alarm akar terbuka untuk lencana navigasi
  .get("/count", async (c) => {
    const rows = await db
      .select({ severity: alarms.severity, acked: sql<boolean>`${alarms.ackAt} is not null`, n: sql<number>`count(*)::int` })
      .from(alarms)
      .where(and(isNull(alarms.clearedAt), isNull(alarms.parentAlarmId)))
      .groupBy(alarms.severity, sql`${alarms.ackAt} is not null`);
    const bySeverity: Record<AlarmSeverity, number> = { info: 0, minor: 0, major: 0, critical: 0 };
    let open = 0;
    let unacked = 0;
    for (const r of rows) {
      bySeverity[r.severity] += r.n;
      open += r.n;
      if (!r.acked) unacked += r.n;
    }
    const top = (Object.keys(bySeverity) as AlarmSeverity[]).filter((s) => bySeverity[s] > 0).sort((a, b) => ALARM_SEVERITY_RANK[b] - ALARM_SEVERITY_RANK[a])[0] ?? null;
    return c.json({ open, unacked, bySeverity, topSeverity: top });
  })

  // Status alarm untuk peta: tingkat tertinggi per ODP/RK/PON/OLT dan alarm ONU per layanan
  .get("/map", async (c) => {
    const rows = await db
      .select({ id: alarms.id, scopeType: alarms.scopeType, scopeId: alarms.scopeId, type: alarms.type, severity: alarms.severity, title: alarms.title, affectedCount: alarms.affectedCount, parentAlarmId: alarms.parentAlarmId })
      .from(alarms)
      .where(and(isNull(alarms.clearedAt), inArray(alarms.scopeType, ["subscription", "odp", "rk", "pon", "olt"])));
    const pick = (scope: AlarmScopeType) => {
      const best = new Map<string, (typeof rows)[number]>();
      for (const r of rows) {
        if (r.scopeType !== scope) continue;
        const cur = best.get(r.scopeId);
        if (!cur || ALARM_SEVERITY_RANK[r.severity] > ALARM_SEVERITY_RANK[cur.severity]) best.set(r.scopeId, r);
      }
      return [...best.values()].map((r) => ({ alarmId: r.id, scopeId: r.scopeId, type: r.type, severity: r.severity, title: r.title, affectedCount: r.affectedCount, isChild: r.parentAlarmId !== null }));
    };
    // Titik rumah pelanggan di peta memakai id pelanggan, bukan id layanan
    const subRows = rows.filter((r) => r.scopeType === "subscription");
    const customerBySub = new Map<string, string>();
    if (subRows.length) {
      for (const r of await db.select({ id: subscriptions.id, customerId: subscriptions.customerId }).from(subscriptions).where(inArray(subscriptions.id, subRows.map((r) => r.scopeId)))) {
        customerBySub.set(r.id, r.customerId);
      }
    }
    return c.json({
      odps: pick("odp"),
      rks: pick("rk"),
      pons: pick("pon"),
      olts: pick("olt"),
      subscriptions: pick("subscription").map((s) => ({ ...s, customerId: customerBySub.get(s.scopeId) ?? null })),
    });
  })

  // Bagian alarm di profil pelanggan: alarm ONU sendiri, penyebab di atasnya, dan riwayat terakhir
  .get("/by-subscription/:id", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [sub] = await db.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, id));
    if (!sub) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
    const own = await selectJoined([eq(alarms.scopeType, "subscription"), eq(alarms.scopeId, id), isNull(alarms.clearedAt)], { orderBy: [desc(severityRank)] });
    // Penyebab: rantai alarm induk dari alarm ONU yang terbuka
    const upstream: Joined[] = [];
    let parentId = own.find((o) => o.alarm.parentAlarmId)?.alarm.parentAlarmId ?? null;
    for (let depth = 0; parentId && depth < 6; depth++) {
      const [p] = await selectJoined([eq(alarms.id, parentId)], { orderBy: [sql`${alarms.startedAt}`], limit: 1 });
      if (!p) break;
      upstream.push(p);
      parentId = p.alarm.parentAlarmId;
    }
    const recent = await selectJoined([eq(alarms.scopeType, "subscription"), eq(alarms.scopeId, id), isNotNull(alarms.clearedAt)], { orderBy: [sql`${alarms.clearedAt} desc`], limit: 10 });
    return c.json({ active: await toDtos(own), upstream: await toDtos(upstream), recent: await toDtos(recent) });
  })

  // Pilihan lingkup untuk jendela pemeliharaan (ODP, RK, PON, OLT, router)
  .get("/scopes", v("query", z.object({ scopeType: z.enum(["odp", "rk", "pon", "olt", "router"]) })), async (c) => {
    const { scopeType } = c.req.valid("query");
    let items: { id: string; label: string }[];
    switch (scopeType) {
      case "odp":
        items = (await db.select({ id: odps.id, label: odps.code }).from(odps).orderBy(odps.code)).map((r) => ({ id: r.id, label: r.label }));
        break;
      case "rk":
        items = (await db.select({ id: rks.id, label: rks.code }).from(rks).orderBy(rks.code)).map((r) => ({ id: r.id, label: r.label }));
        break;
      case "pon":
        items = (
          await db
            .select({ id: ponPorts.id, code: ponPorts.code, olt: olts.name })
            .from(ponPorts)
            .innerJoin(olts, eq(olts.id, ponPorts.oltId))
            .orderBy(olts.name, ponPorts.code)
        ).map((r) => ({ id: r.id, label: `${r.olt} ${r.code}` }));
        break;
      case "olt":
        items = (await db.select({ id: olts.id, label: olts.name }).from(olts).orderBy(olts.name)).map((r) => ({ id: r.id, label: r.label }));
        break;
      default:
        items = (await db.select({ id: networkDevices.id, label: networkDevices.name }).from(networkDevices).orderBy(networkDevices.name)).map((r) => ({ id: r.id, label: r.label }));
    }
    return c.json({ items });
  })

  // Jendela pemeliharaan terencana (yang sedang berlaku & yang akan datang)
  .get("/maintenance", async (c) => {
    const now = new Date();
    const rows = await db
      .select()
      .from(alarmMaintenance)
      .where(and(isNull(alarmMaintenance.cancelledAt), gt(alarmMaintenance.endsAt, now)))
      .orderBy(alarmMaintenance.startsAt);
    const labels = await loadScopeLabels(rows);
    return c.json({
      items: rows.map((r) => ({
        id: r.id,
        scopeType: r.scopeType,
        scopeId: r.scopeId,
        scopeLabel: labels.get(scopeLabelKey(r.scopeType, r.scopeId)) ?? null,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        reason: r.reason,
        active: r.startsAt.getTime() <= now.getTime(),
      })),
    });
  })
  .post("/maintenance", v("json", MaintenanceBody), async (c) => {
    const b = c.req.valid("json");
    const labels = await loadScopeLabels([{ scopeType: b.scopeType, scopeId: b.scopeId }]);
    if (!labels.has(scopeLabelKey(b.scopeType, b.scopeId))) throw new HTTPException(404, { message: "Lingkup pemeliharaan tidak ditemukan" });
    const user = c.get("user");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(alarmMaintenance)
        .values({ scopeType: b.scopeType, scopeId: b.scopeId, startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), reason: b.reason, createdBy: user.id })
        .returning();
      await audit(c, tx, { action: "alarm.maintenance.create", entityType: "alarm_maintenance", entityId: created!.id, after: created });
      return created!;
    });
    return c.json({ id: row.id }, 201);
  })
  .delete("/maintenance/:id", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(alarmMaintenance).where(eq(alarmMaintenance.id, id)).for("update");
      if (!row) throw new HTTPException(404, { message: "Jendela pemeliharaan tidak ditemukan" });
      if (row.cancelledAt) throw new HTTPException(409, { message: "Pemeliharaan sudah dibatalkan" });
      await tx.update(alarmMaintenance).set({ cancelledAt: new Date(), cancelledBy: user.id }).where(eq(alarmMaintenance.id, id));
      await audit(c, tx, { action: "alarm.maintenance.cancel", entityType: "alarm_maintenance", entityId: id, before: row });
    });
    return c.json({ ok: true });
  })

  // Detail: alarm + anak + pelanggan terdampak
  .get("/:id", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await selectJoined([eq(alarms.id, id)], { orderBy: [sql`${alarms.startedAt}`], limit: 1 });
    if (!row) throw new HTTPException(404, { message: "Alarm tidak ditemukan" });
    const children = await selectJoined([eq(alarms.parentAlarmId, id)], { orderBy: [desc(severityRank), sql`${alarms.startedAt} asc`], limit: 200 });
    const [dto] = await toDtos([row]);
    const names = await ackerNames([row.alarm.ackBy]);
    const affected = await loadAffectedCustomers(row.alarm.scopeType as AlarmScopeType, row.alarm.scopeId);
    const parent = row.alarm.parentAlarmId ? (await selectJoined([eq(alarms.id, row.alarm.parentAlarmId)], { orderBy: [sql`${alarms.startedAt}`], limit: 1 }))[0] : undefined;
    return c.json({
      alarm: { ...dto!, ackByName: row.alarm.ackBy ? (names.get(row.alarm.ackBy) ?? null) : null },
      parent: parent ? (await toDtos([parent]))[0]! : null,
      children: await toDtos(children),
      affectedCustomers: affected.items,
      affectedTotal: affected.total,
    });
  })

  // Ack dengan catatan (alarm yang sudah ditangani NOC tetap terbuka sampai pulih)
  .post("/:id/ack", v("param", uuidParam), v("json", AckBody), async (c) => {
    const { id } = c.req.valid("param");
    const { note } = c.req.valid("json");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(alarms).where(eq(alarms.id, id)).for("update");
      if (!row) throw new HTTPException(404, { message: "Alarm tidak ditemukan" });
      if (row.clearedAt) throw new HTTPException(409, { message: "Alarm sudah pulih" });
      if (row.ackAt) throw new HTTPException(409, { message: "Alarm sudah di-ack" });
      const now = new Date();
      await tx.update(alarms).set({ ackAt: now, ackBy: user.id, ackNote: note || null }).where(eq(alarms.id, id));
      await audit(c, tx, {
        action: "alarm.ack",
        entityType: "alarm",
        entityId: id,
        before: { ackAt: null },
        after: { ackAt: now.toISOString(), note: note || null, title: row.title, scopeType: row.scopeType },
      });
    });
    return c.json({ ok: true });
  });
