/**
 * Mesin alarm NOC (satu siklus = satu panggilan runCycle, dijadwalkan alarm-queue.ts tiap interval poll).
 *
 * Alur satu siklus (semua di SATU transaksi yang memegang advisory lock, jadi dua worker tidak pernah bersamaan):
 *  1. Diam bila poller NOC (noc.enabled) atau mesin alarm (alarms.enabled) nonaktif.
 *  2. Muat topologi, sampel terakhir, status poll OLT/router (Valkey), hitungan debounce & alarm terbuka dari database.
 *  3. Jalankan aturan murni evaluateAlarms (@omvi/core): debounce, korelasi ONU -> ODP -> RK -> PON -> OLT.
 *     Data basi tidak pernah memunculkan alarm; bila TIDAK ADA sampel baru sama sekali, yang muncul hanya
 *     peringatan sistem "Data NOC basi".
 *  4. Terapkan rencana perubahan secara idempoten: alarm baru, alarm padam, ubah judul/jumlah/induk. Satu alarm
 *     TERBUKA per (lingkup, id, tipe) dijaga indeks unik parsial. Setelah padam, kemunculan berikutnya = baris baru
 *     (riwayat tiap kejadian terpisah); tiketnya dipakai lagi bila masih aktif (alarm-tickets.ts).
 *  5. Hitungan debounce disimpan di tabel alarm_conditions (sumber kebenaran; restart worker tidak mengulang dari nol).
 *  6. Tiket otomatis untuk alarm akar yang sudah lewat jeda dan tidak sedang dalam pemeliharaan terencana.
 *  7. Notifikasi grup NOC (ALARM_NOC / ALARM_NOC_PULIH) lewat message_outbox, teragregasi: paling banyak satu pesan per
 *     lingkup per jeda, dan satu ringkasan bila banyak alarm sekaligus. Tidak pernah mengirim langsung.
 *
 * Kegagalan di tengah siklus membatalkan seluruh transaksi (hitungan debounce tidak maju), siklus berikutnya mengulang.
 * Dokumentasi: docs/alarm-noc.md.
 */
import {
  activeMaintenance,
  ALARM_ENGINE_LOCK_KEY,
  alarmDigestVariables,
  alarmFreshness,
  alarmKey,
  alarmMessageVariables,
  alarmRecoveryVariables,
  autoTicketDue,
  buildTopologyIndex,
  evaluateAlarms,
  formatAlarmTime,
  planAlarmChanges,
  type AlarmScopeType,
  type AlarmSettings,
  type AlarmType,
  type ConditionRow,
  type NotifyAlarm,
  type OpenAlarmState,
  type RecoveredAlarm,
  type ScopeRef,
  type TopologyIndex,
} from "@omvi/core";
import { and, eq, gt, inArray, isNotNull, isNull, sql, type Db, type DbOrTx } from "@omvi/db";
import { alarmConditions, alarmMaintenance, alarms, subscriptions } from "@omvi/db/schema";
import { createHash } from "node:crypto";
import { enqueueGroupMessage, type GroupMessageContext } from "./alarm-messages";
import { loadMonitoredDevices, loadOnuInputs, loadTopology, readAlarmSettings, toDeviceInputs, type DeviceStatusReader } from "./alarm-data";
import { createAutoTicket, inheritParentTickets, maybeAutoResolveTicket, recordAlarmRecovered } from "./alarm-tickets";

type AlarmRow = typeof alarms.$inferSelect;

export interface AlarmEngineDeps {
  db: Db;
  readDeviceStatus: DeviceStatusReader;
  /** WAHA dikonfigurasi di environment worker? (hanya menentukan status awal pesan: held atau queued) */
  waha: { configured: boolean; reason?: string };
  now?: () => Date;
  log?: (line: string) => void;
}

export type CycleReport =
  | { status: "disabled"; reason: "noc" | "alarms" }
  | { status: "busy" }
  | {
      status: "ok";
      at: string;
      raised: number;
      cleared: number;
      updated: number;
      tickets: { created: number; reused: number };
      notified: { raise: number; recovery: number; messages: number };
      stats: ReturnType<typeof evaluateAlarms>["stats"];
    };

const CHUNK = 500;
const chunks = <T>(list: readonly T[], size = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

const keyOf = (a: Pick<AlarmRow, "scopeType" | "scopeId" | "type">) => alarmKey(a.scopeType as AlarmScopeType, a.scopeId, a.type as AlarmType);

/** Rantai lingkup alarm (dirinya + leluhur topologi) untuk pencocokan jendela pemeliharaan. */
function scopeChain(topology: TopologyIndex, scopeType: AlarmScopeType, scopeId: string): ScopeRef[] {
  const self: ScopeRef = { scopeType, scopeId };
  if (scopeType === "subscription") return [self, ...topology.onuAncestors(scopeId)];
  if (scopeType === "odp" || scopeType === "rk" || scopeType === "pon") return [self, ...topology.ancestors(scopeType, scopeId)];
  return [self];
}

export function createAlarmEngine(deps: AlarmEngineDeps) {
  const clock = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});

  async function runCycle(): Promise<CycleReport> {
    const now = clock();
    const settings = await readAlarmSettings(deps.db);
    if (!settings.noc.enabled) return { status: "disabled", reason: "noc" };
    if (!settings.alarms.enabled) return { status: "disabled", reason: "alarms" };

    // Pembacaan Valkey di luar transaksi (lambat/mati tidak boleh menahan lock database)
    const monitored = await loadMonitoredDevices(deps.db);
    const statuses = await deps.readDeviceStatus(monitored);
    const devices = toDeviceInputs(monitored, statuses);

    return deps.db.transaction(async (tx): Promise<CycleReport> => {
      const lock = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${ALARM_ENGINE_LOCK_KEY}) as locked`);
      if (!lock.rows[0]?.locked) return { status: "busy" };

      const freshness = alarmFreshness(settings.noc);
      const topologyData = await loadTopology(tx);
      const topology = buildTopologyIndex(topologyData);
      const onus = await loadOnuInputs(tx, now, freshness.stateMaxAgeMs, freshness.opticalMaxAgeMs);
      const conditionRows = await tx.select().from(alarmConditions);
      const openRows = await tx.select().from(alarms).where(isNull(alarms.clearedAt));
      const openById = new Map(openRows.map((a) => [a.id, a]));
      const openStates: OpenAlarmState[] = openRows.map((a) => ({
        id: a.id,
        scopeType: a.scopeType as AlarmScopeType,
        scopeId: a.scopeId,
        type: a.type as AlarmType,
        severity: a.severity,
        title: a.title,
        detail: a.detail,
        affectedCount: a.affectedCount,
        parentKey: a.parentAlarmId && openById.get(a.parentAlarmId) ? keyOf(openById.get(a.parentAlarmId)!) : null,
      }));

      const result = evaluateAlarms({
        now,
        settings: settings.alarms,
        thresholds: settings.thresholds,
        freshness,
        topology,
        onus,
        devices,
        conditions: conditionRows.map((r): ConditionRow => ({
          scopeType: r.scopeType as AlarmScopeType,
          scopeId: r.scopeId,
          type: r.type as AlarmType,
          badCycles: r.badCycles,
          goodCycles: r.goodCycles,
          lastSampleAt: r.lastSampleAt,
        })),
        openAlarms: openStates,
      });

      const plan = planAlarmChanges(result.desired, openStates);

      await saveConditions(tx, result.conditions.upsert, result.conditions.remove, now);
      const applied = await applyPlan(tx, plan, openRows, now);

      // Alarm yang padam: catatan di tiket (hanya alarm akar; anak ikut tiket induknya)
      for (const cleared of applied.clearedRows) {
        if (!cleared.parentAlarmId) await recordAlarmRecovered(tx, cleared, now);
      }
      await inheritParentTickets(tx);

      const tickets = await processTickets(tx, settings.alarms, settings.slaHours, topology, now, applied.clearedRows);
      const notified = await processNotifications(tx, settings, topology, now, {
        company: settings.company,
        whatsapp: settings.whatsapp,
        waha: deps.waha,
      });

      const report: CycleReport = {
        status: "ok",
        at: now.toISOString(),
        raised: plan.raise.length,
        cleared: plan.clear.length,
        updated: plan.update.length,
        tickets,
        notified,
        stats: result.stats,
      };
      return report;
    });
  }

  // -------------------------------------------------------------------------
  // Hitungan debounce
  // -------------------------------------------------------------------------

  async function saveConditions(tx: DbOrTx, upsert: readonly ConditionRow[], remove: readonly ConditionRow[], now: Date) {
    for (const part of chunks(upsert)) {
      await tx
        .insert(alarmConditions)
        .values(part.map((r) => ({ scopeType: r.scopeType, scopeId: r.scopeId, type: r.type, badCycles: r.badCycles, goodCycles: r.goodCycles, lastSampleAt: r.lastSampleAt, updatedAt: now })))
        .onConflictDoUpdate({
          target: [alarmConditions.scopeType, alarmConditions.scopeId, alarmConditions.type],
          set: {
            badCycles: sql`excluded.bad_cycles`,
            goodCycles: sql`excluded.good_cycles`,
            lastSampleAt: sql`excluded.last_sample_at`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }
    // Hapus per (lingkup, tipe) supaya satu perintah menangani banyak id
    const groups = new Map<string, { scopeType: ConditionRow["scopeType"]; type: ConditionRow["type"]; ids: string[] }>();
    for (const r of remove) {
      const g = groups.get(`${r.scopeType}|${r.type}`) ?? { scopeType: r.scopeType, type: r.type, ids: [] };
      g.ids.push(r.scopeId);
      groups.set(`${r.scopeType}|${r.type}`, g);
    }
    for (const g of groups.values()) {
      for (const part of chunks(g.ids)) {
        await tx.delete(alarmConditions).where(and(eq(alarmConditions.scopeType, g.scopeType), eq(alarmConditions.type, g.type), inArray(alarmConditions.scopeId, part)));
      }
    }
  }

  // -------------------------------------------------------------------------
  // Terapkan rencana ke tabel alarms
  // -------------------------------------------------------------------------

  async function applyPlan(
    tx: DbOrTx,
    plan: ReturnType<typeof planAlarmChanges>,
    openRows: readonly AlarmRow[],
    now: Date,
  ): Promise<{ clearedRows: AlarmRow[] }> {
    // 1. Alarm baru (induk diisi pada langkah 3). onConflictDoNothing pada indeks unik parsial: aman bila ada penulis lain.
    const idByKey = new Map<string, string>(openRows.map((a) => [keyOf(a), a.id]));
    for (const part of chunks(plan.raise)) {
      const inserted = await tx
        .insert(alarms)
        .values(
          part.map((d) => ({
            scopeType: d.scopeType,
            scopeId: d.scopeId,
            type: d.type,
            severity: d.severity,
            title: d.title,
            detail: d.detail,
            affectedCount: d.affectedCount,
            startedAt: now,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: alarms.id, scopeType: alarms.scopeType, scopeId: alarms.scopeId, type: alarms.type });
      for (const r of inserted) idByKey.set(keyOf(r), r.id);
    }
    // Baris yang kalah balapan (sudah ada, mis. dibuat proses lain): ambil id-nya
    const missing = plan.raise.filter((d) => !idByKey.has(d.key));
    if (missing.length) {
      const rows = await tx.select({ id: alarms.id, scopeType: alarms.scopeType, scopeId: alarms.scopeId, type: alarms.type }).from(alarms).where(isNull(alarms.clearedAt));
      for (const r of rows) idByKey.set(keyOf(r), r.id);
    }

    // 2. Alarm yang padam
    const clearIds = plan.clear.map((o) => o.id);
    const clearedRows: AlarmRow[] = [];
    for (const part of chunks(clearIds)) {
      const rows = await tx
        .update(alarms)
        .set({ clearedAt: now })
        .where(and(inArray(alarms.id, part), isNull(alarms.clearedAt)))
        .returning();
      clearedRows.push(...rows);
    }

    // 3. Perbarui isi + induk. Induk dipetakan dari kunci -> id (alarm yang baru padam tidak lagi jadi induk).
    const parentIdFor = (parentKey: string | null): string | null => (parentKey ? (idByKey.get(parentKey) ?? null) : null);
    for (const d of plan.raise) {
      const id = idByKey.get(d.key);
      const parentId = parentIdFor(d.parentKey);
      if (id && parentId) await tx.update(alarms).set({ parentAlarmId: parentId }).where(eq(alarms.id, id));
    }
    for (const u of plan.update) {
      await tx
        .update(alarms)
        .set({
          severity: u.next.severity,
          title: u.next.title,
          detail: u.next.detail,
          affectedCount: u.next.affectedCount,
          parentAlarmId: parentIdFor(u.next.parentKey),
        })
        .where(and(eq(alarms.id, u.open.id), isNull(alarms.clearedAt)));
    }
    return { clearedRows };
  }

  // -------------------------------------------------------------------------
  // Tiket otomatis
  // -------------------------------------------------------------------------

  async function loadMaintenance(tx: DbOrTx, now: Date) {
    const rows = await tx
      .select()
      .from(alarmMaintenance)
      .where(and(isNull(alarmMaintenance.cancelledAt), sql`${alarmMaintenance.startsAt} <= ${now}`, gt(alarmMaintenance.endsAt, now)));
    return rows.map((r) => ({ scopeType: r.scopeType as AlarmScopeType, scopeId: r.scopeId, startsAt: r.startsAt, endsAt: r.endsAt, cancelledAt: r.cancelledAt }));
  }

  async function processTickets(
    tx: DbOrTx,
    cfg: AlarmSettings,
    slaHours: Parameters<typeof createAutoTicket>[2]["slaHours"],
    topology: TopologyIndex,
    now: Date,
    clearedRows: readonly AlarmRow[],
  ): Promise<{ created: number; reused: number }> {
    const out = { created: 0, reused: 0 };
    if (cfg.autoTicketScopes.length) {
      const windows = await loadMaintenance(tx, now);
      const candidates = await tx
        .select()
        .from(alarms)
        .where(and(isNull(alarms.clearedAt), isNull(alarms.parentAlarmId), isNull(alarms.ticketId), inArray(alarms.scopeType, cfg.autoTicketScopes)))
        .orderBy(alarms.startedAt);
      for (const a of candidates) {
        const maintenance = activeMaintenance(windows, scopeChain(topology, a.scopeType as AlarmScopeType, a.scopeId), now) !== undefined;
        if (!autoTicketDue({ scopeType: a.scopeType as AlarmScopeType, startedAt: a.startedAt, parentAlarmId: a.parentAlarmId, ticketId: a.ticketId, clearedAt: a.clearedAt }, cfg, now, maintenance)) continue;
        let customer: { customerId: string; subscriptionId: string } | null = null;
        if (a.scopeType === "subscription") {
          const [s] = await tx.select({ customerId: subscriptions.customerId }).from(subscriptions).where(eq(subscriptions.id, a.scopeId));
          if (s) customer = { customerId: s.customerId, subscriptionId: a.scopeId };
        }
        const r = await createAutoTicket(tx, a, {
          now,
          slaHours,
          scopeLabel: topology.label(a.scopeType as AlarmScopeType, a.scopeId),
          startedAtText: formatAlarmTime(a.startedAt),
          customer,
        });
        out[r.outcome]++;
        log(`[alarm] Tiket ${r.code} ${r.outcome === "created" ? "dibuat" : "dipakai lagi"} untuk alarm ${a.title}`);
      }
      await inheritParentTickets(tx);
    }
    if (cfg.autoResolveTicket) {
      const ticketIds = [...new Set(clearedRows.filter((c) => c.ticketId && !c.parentAlarmId).map((c) => c.ticketId!))];
      for (const id of ticketIds) await maybeAutoResolveTicket(tx, id, now);
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Notifikasi grup NOC
  // -------------------------------------------------------------------------

  const digestHash = (ids: readonly string[]) => createHash("sha256").update([...ids].sort().join(",")).digest("hex").slice(0, 24);

  async function processNotifications(
    tx: DbOrTx,
    settings: Awaited<ReturnType<typeof readAlarmSettings>>,
    topology: TopologyIndex,
    now: Date,
    ctx: GroupMessageContext,
  ): Promise<{ raise: number; recovery: number; messages: number }> {
    const cfg = settings.alarms;
    const out = { raise: 0, recovery: 0, messages: 0 };
    if (!cfg.notifyScopes.length) return out;
    const label = (a: AlarmRow) => topology.label(a.scopeType as AlarmScopeType, a.scopeId);
    const windows = await loadMaintenance(tx, now);

    // --- Alarm baru: akar, belum diumumkan, bukan dalam pemeliharaan, dan jeda per lingkup terpenuhi ---
    const pending = await tx
      .select()
      .from(alarms)
      .where(and(isNull(alarms.clearedAt), isNull(alarms.parentAlarmId), isNull(alarms.notifiedAt), inArray(alarms.scopeType, cfg.notifyScopes)))
      .orderBy(alarms.startedAt);
    const intervalStart = new Date(now.getTime() - cfg.notifyMinIntervalMinutes * 60_000);
    const recentScopes = new Set<string>();
    if (pending.length) {
      const recent = await tx
        .select({ scopeType: alarms.scopeType, scopeId: alarms.scopeId })
        .from(alarms)
        .where(and(isNotNull(alarms.notifiedAt), gt(alarms.notifiedAt, intervalStart)));
      for (const r of recent) recentScopes.add(`${r.scopeType}:${r.scopeId}`);
    }
    const toAnnounce: AlarmRow[] = [];
    for (const a of pending) {
      const scopeKey = `${a.scopeType}:${a.scopeId}`;
      if (recentScopes.has(scopeKey)) continue; // lingkup ini baru saja diumumkan: tunggu jeda
      if (activeMaintenance(windows, scopeChain(topology, a.scopeType as AlarmScopeType, a.scopeId), now)) continue;
      recentScopes.add(scopeKey); // satu alarm per lingkup per siklus
      toAnnounce.push(a);
    }
    const toNotify = (a: AlarmRow): NotifyAlarm => ({
      title: a.title,
      severity: a.severity,
      scopeType: a.scopeType as AlarmScopeType,
      scopeLabel: label(a),
      affectedCount: a.affectedCount,
      startedAt: a.startedAt,
      detail: a.detail,
    });
    const markNotified = async (rows: readonly AlarmRow[]) => {
      await tx.update(alarms).set({ notifiedAt: now }).where(inArray(alarms.id, rows.map((r) => r.id)));
      out.raise += rows.length;
    };
    if (toAnnounce.length >= cfg.digestThreshold) {
      const r = await enqueueGroupMessage(
        tx,
        { templateKey: "ALARM_NOC", variables: { ...alarmDigestVariables(toAnnounce.map(toNotify)) }, ref: { type: "alarm", id: toAnnounce[0]!.id }, dedupeKey: `alarm-digest:${digestHash(toAnnounce.map((a) => a.id))}` },
        ctx,
      );
      if (r.status === "created" || r.status === "exists") {
        await markNotified(toAnnounce);
        if (r.status === "created") out.messages++;
      } else log(`[alarm] Ringkasan alarm tidak diantrekan: ${r.reason}`);
    } else {
      for (const a of toAnnounce) {
        const r = await enqueueGroupMessage(
          tx,
          { templateKey: "ALARM_NOC", variables: { ...alarmMessageVariables(toNotify(a)) }, ref: { type: "alarm", id: a.id }, dedupeKey: `alarm:${a.id}:raise` },
          ctx,
        );
        if (r.status === "created" || r.status === "exists") {
          await markNotified([a]);
          if (r.status === "created") out.messages++;
        } else log(`[alarm] Pesan alarm tidak diantrekan: ${r.reason}`);
      }
    }

    // --- Pemulihan: hanya alarm yang pernah diumumkan ---
    const recoverySince = new Date(now.getTime() - 24 * 3_600_000);
    const recovered = await tx
      .select()
      .from(alarms)
      .where(and(isNotNull(alarms.clearedAt), gt(alarms.clearedAt, recoverySince), isNotNull(alarms.notifiedAt), isNull(alarms.recoveryNotifiedAt), inArray(alarms.scopeType, cfg.notifyScopes)))
      .orderBy(alarms.clearedAt);
    const toRecovered = (a: AlarmRow): RecoveredAlarm => ({
      title: a.title,
      scopeType: a.scopeType as AlarmScopeType,
      scopeLabel: label(a),
      affectedCount: a.affectedCount,
      startedAt: a.startedAt,
      clearedAt: a.clearedAt!,
    });
    const markRecovered = async (rows: readonly AlarmRow[]) => {
      await tx.update(alarms).set({ recoveryNotifiedAt: now }).where(inArray(alarms.id, rows.map((r) => r.id)));
      out.recovery += rows.length;
    };
    if (recovered.length >= cfg.digestThreshold) {
      const r = await enqueueGroupMessage(
        tx,
        { templateKey: "ALARM_NOC_PULIH", variables: { ...alarmRecoveryVariables(recovered.map(toRecovered)) }, ref: { type: "alarm", id: recovered[0]!.id }, dedupeKey: `alarm-digest-pulih:${digestHash(recovered.map((a) => a.id))}` },
        ctx,
      );
      if (r.status === "created" || r.status === "exists") {
        await markRecovered(recovered);
        if (r.status === "created") out.messages++;
      } else log(`[alarm] Ringkasan pemulihan tidak diantrekan: ${r.reason}`);
    } else {
      for (const a of recovered) {
        const r = await enqueueGroupMessage(
          tx,
          { templateKey: "ALARM_NOC_PULIH", variables: { ...alarmRecoveryVariables([toRecovered(a)]) }, ref: { type: "alarm", id: a.id }, dedupeKey: `alarm:${a.id}:pulih` },
          ctx,
        );
        if (r.status === "created" || r.status === "exists") {
          await markRecovered([a]);
          if (r.status === "created") out.messages++;
        } else log(`[alarm] Pesan pemulihan tidak diantrekan: ${r.reason}`);
      }
    }
    return out;
  }

  return { runCycle };
}

export function describeAlarmCycle(r: CycleReport): string | null {
  if (r.status !== "ok") return null;
  const changes = r.raised + r.cleared + r.updated + r.tickets.created + r.tickets.reused + r.notified.messages;
  if (changes === 0) return null;
  return `[alarm] siklus: ${r.raised} muncul, ${r.cleared} padam, ${r.updated} berubah; tiket ${r.tickets.created} baru/${r.tickets.reused} dipakai lagi; pesan NOC ${r.notified.messages} (ONU ${r.stats.freshOnus}/${r.stats.onus} segar)`;
}
