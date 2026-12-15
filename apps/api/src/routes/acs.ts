/**
 * GenieACS (TR-069) untuk ONT: status integrasi, daftar perangkat ACS, penautan ke layanan, dan aksi per
 * pelanggan (segarkan, reboot, ganti WiFi). Semua pekerjaan yang berbicara dengan NBI GenieACS berjalan di
 * apps/worker lewat antrean "acs-actions"; route ini hanya membaca tabel, mencatat permintaan, dan mengaudit.
 *
 * Akses: admin & noc (owner/super_admin selalu). Kredensial NBI: hanya owner/super_admin; nilainya tidak pernah
 * dikembalikan (hanya boolean hasCredentials). Password WiFi baru hanya tersimpan terenkripsi di baris run.
 * Tugas tulis (reboot/WiFi) dry-run sampai pemilik menyalakan liveWrites di Pengaturan.
 */
import {
  ACS_ACTION_LABELS,
  ACS_ACTIONS,
  ACS_CREDENTIALS_KEY,
  ACS_MANUAL_UNLINK_NOTE,
  ACS_WRITE_STALE_MS,
  acsWifiBands,
  acsWifiInputSchema,
  isAcsWriteAction,
  isStaleInform,
  resolveAcsMode,
  type AcsAction,
} from "@omvi/core";
import { acsActionRuns, acsDevices, and, customers, desc, eq, ilike, inArray, isNotNull, isNull, lt, ne, or, settings, sql, subscriptions, type DbOrTx } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { audit, auditActor } from "../lib/audit";
import { createSecretBox } from "../lib/secrets";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import { createAcsRun, enqueueAcsRun, hasAcsCredentials, loadAcsSettings, loadAcsSyncState, requireAcsMode } from "../services/acs";
import type { AuthedEnv } from "../types";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const canOperate = requireRole("admin", "noc");
/** Hanya owner & super_admin. */
const superOnly = requireRole();

const CredentialsBody = z.union([
  z.object({ clear: z.literal(true) }),
  z.object({
    username: z.string().trim().min(1, "Username NBI wajib diisi").max(200),
    password: z.string().min(1, "Password NBI wajib diisi").max(500),
  }),
]);
const LinkBody = z.object({ subscriptionId: z.uuid("Layanan tidak valid") });
const DevicesQuery = z.object({
  scope: z.enum(["all", "linked", "unlinked", "stale"]).default("all"),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
const CandidatesQuery = z.object({ q: z.string().trim().min(2, "Ketik minimal 2 karakter").max(80) });
const RunsQuery = z.object({
  deviceId: z.uuid().optional(),
  subscriptionId: z.uuid().optional(),
  action: z.enum(ACS_ACTIONS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------------------
// Tampilan (tidak pernah membocorkan kolom *Enc)
// ---------------------------------------------------------------------------

type RunRow = typeof acsActionRuns.$inferSelect;
type DeviceRow = typeof acsDevices.$inferSelect;

function runPublic({ secretPayloadEnc: _secret, ...rest }: RunRow) {
  return { ...rest, label: ACS_ACTION_LABELS[rest.action] };
}

function devicePublic(d: DeviceRow, staleHours: number, now: Date) {
  return {
    id: d.id,
    acsId: d.acsId,
    manufacturer: d.manufacturer,
    productClass: d.productClass,
    serialNumber: d.serialNumber,
    softwareVersion: d.softwareVersion,
    hardwareVersion: d.hardwareVersion,
    lastInformAt: d.lastInformAt,
    stale: isStaleInform(d.lastInformAt, now, staleHours),
    subscriptionId: d.subscriptionId,
    linkSource: d.linkSource,
    linkConflict: d.linkConflict,
    linkedAt: d.linkedAt,
    refreshedAt: d.refreshedAt,
    snapshot: d.snapshot,
  };
}

/** Versi ringkas untuk daftar: tanpa daftar klien (hanya jumlahnya). */
function deviceListItem(d: DeviceRow, staleHours: number, now: Date) {
  const full = devicePublic(d, staleHours, now);
  const snap = d.snapshot;
  return {
    ...full,
    snapshot: undefined,
    ssids: snap?.wifi.map((w) => w.ssid).filter((s): s is string => Boolean(s)) ?? [],
    hostCount: snap?.hostCount ?? 0,
    wanConnected: snap ? snap.wan.some((w) => w.connected) : null,
    wanUsernames: snap ? [...new Set(snap.wan.map((w) => w.username).filter((u): u is string => Boolean(u)))] : [],
    dataModel: snap?.dataModel ?? null,
  };
}

async function loadDeviceForSubscription(tx: DbOrTx, subscriptionId: string): Promise<DeviceRow | null> {
  const [row] = await tx.select().from(acsDevices).where(eq(acsDevices.subscriptionId, subscriptionId));
  return row ?? null;
}

async function requireSubscription(subscriptionId: string) {
  const [row] = await db
    .select({ id: subscriptions.id, status: subscriptions.status, customerCode: customers.code, customerName: customers.name })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .where(eq(subscriptions.id, subscriptionId));
  if (!row) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  return row;
}

/** Aksi tulis (reboot, WiFi) ditolak untuk layanan yang sudah berhenti: ONT-nya bisa sudah ditarik atau dipasang di pelanggan lain. */
function requireNotTerminated(sub: { status: string }) {
  if (sub.status === "terminated") throw new HTTPException(409, { message: "Layanan sudah berhenti; aksi tulis ke ONT tidak diizinkan" });
}

/** Aksi tulis ACS yang belum selesai untuk perangkat ini (hindari dua tugas menimpa satu ONT). */
async function requireNoActiveWrite(tx: DbOrTx, deviceId: string) {
  const cutoff = new Date(Date.now() - ACS_WRITE_STALE_MS);
  const rows = await tx
    .select({ action: acsActionRuns.action, createdAt: acsActionRuns.createdAt })
    .from(acsActionRuns)
    .where(and(eq(acsActionRuns.deviceId, deviceId), inArray(acsActionRuns.status, ["queued", "running"])));
  const active = rows.find((r) => isAcsWriteAction(r.action) && r.createdAt > cutoff);
  if (active) throw new HTTPException(409, { message: `Masih ada aksi ACS yang berjalan untuk perangkat ini (${ACS_ACTION_LABELS[active.action]}). Tunggu sampai selesai` });
}

type Created = { run: RunRow; mode: "dry_run" | "live" };

/** Buat run + audit permintaan (satu transaksi), lalu masukkan ke antrean setelah commit. */
async function requestRun(
  c: Parameters<typeof audit>[0],
  input: {
    action: AcsAction;
    mode: "dry_run" | "live" | null;
    deviceId?: string | null;
    subscriptionId?: string | null;
    params: Record<string, unknown>;
    secret?: Record<string, unknown>;
    guardActive?: boolean;
  },
): Promise<Created> {
  const actor = auditActor(c);
  const run = await db.transaction(async (tx) => {
    if (input.deviceId) {
      await tx.select({ id: acsDevices.id }).from(acsDevices).where(eq(acsDevices.id, input.deviceId)).for("update");
      if (input.guardActive) await requireNoActiveWrite(tx, input.deviceId);
    }
    const created = await createAcsRun(tx, {
      action: input.action,
      deviceId: input.deviceId,
      subscriptionId: input.subscriptionId,
      // Mode yang diminta disimpan supaya worker menolak run dry-run yang baru dieksekusi setelah liveWrites dinyalakan
      params: input.mode ? { ...input.params, requestedMode: input.mode } : input.params,
      secret: input.secret,
      actor,
    });
    await audit(c, tx, {
      action: `acs.request.${input.action}`,
      entityType: input.subscriptionId ? "subscription" : "acs",
      entityId: input.subscriptionId ?? input.deviceId ?? null,
      after: { runId: created.id, action: input.action, expectedMode: input.mode, params: input.params },
    });
    return created;
  });
  await enqueueAcsRun(run.id);
  const [fresh] = await db.select().from(acsActionRuns).where(eq(acsActionRuns.id, run.id));
  return { run: fresh ?? run, mode: input.mode ?? "live" };
}

export const acsRoutes = new Hono<AuthedEnv>()
  // ----- Status integrasi -----
  .get("/status", canOperate, async (c) => {
    const s = await loadAcsSettings();
    const now = new Date();
    const stale = new Date(now.getTime() - s.staleInformHours * 3_600_000);
    const [counts] = await db
      .select({
        total: sql<number>`count(*)::int`,
        linked: sql<number>`count(*) filter (where ${acsDevices.subscriptionId} is not null)::int`,
        conflicts: sql<number>`count(*) filter (where ${acsDevices.linkConflict} is not null and ${acsDevices.subscriptionId} is null)::int`,
        stale: sql<number>`count(*) filter (where ${acsDevices.lastInformAt} is null or ${acsDevices.lastInformAt} < ${stale})::int`,
      })
      .from(acsDevices);
    const reboot = resolveAcsMode(s, "reboot");
    const wifi = resolveAcsMode(s, "wifi");
    return c.json({
      settings: s,
      hasCredentials: await hasAcsCredentials(),
      defaultNbiUrl: env.GENIEACS_NBI_URL ?? null,
      sync: await loadAcsSyncState(),
      counts: { total: counts?.total ?? 0, linked: counts?.linked ?? 0, unlinked: (counts?.total ?? 0) - (counts?.linked ?? 0), conflicts: counts?.conflicts ?? 0, stale: counts?.stale ?? 0 },
      // Mode efektif aksi tulis: dry_run sampai liveWrites menyala
      writeMode: reboot.allowed ? reboot.mode : null,
      wifiViaAcs: s.enabled && s.wifiChangeVia === "acs" && wifi.allowed,
    });
  })

  // ----- Kredensial NBI (hanya owner/super admin; nilai tidak pernah dikembalikan) -----
  .put("/credentials", superOnly, v("json", CredentialsBody), async (c) => {
    const body = c.req.valid("json");
    const user = c.get("user");
    const value = "clear" in body ? { usernameEnc: null, passwordEnc: null } : { usernameEnc: box.encrypt(body.username), passwordEnc: box.encrypt(body.password) };
    await db.transaction(async (tx) => {
      await tx
        .insert(settings)
        .values({ key: ACS_CREDENTIALS_KEY, value, updatedBy: user.id })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: user.id, updatedAt: new Date() } });
      // Audit TANPA nilai kredensial
      await audit(c, tx, {
        action: "clear" in body ? "genieacs.credentials_cleared" : "genieacs.credentials_updated",
        entityType: "settings",
        entityId: "genieacs",
        after: { hasCredentials: !("clear" in body) },
      });
    });
    return c.json({ hasCredentials: !("clear" in body) });
  })

  // ----- Tes koneksi & sinkron manual -----
  .post("/test", canOperate, async (c) => {
    const { mode } = await requireAcsMode("test_connection");
    const { run } = await requestRun(c, { action: "test_connection", mode, params: {} });
    return c.json(runPublic(run), 202);
  })
  .post("/sync", canOperate, async (c) => {
    const { mode } = await requireAcsMode("sync");
    const { run } = await requestRun(c, { action: "sync", mode, params: {} });
    return c.json(runPublic(run), 202);
  })

  // ----- Perangkat ACS -----
  .get("/devices", canOperate, v("query", DevicesQuery), async (c) => {
    const q = c.req.valid("query");
    const s = await loadAcsSettings();
    const now = new Date();
    const cutoff = new Date(now.getTime() - s.staleInformHours * 3_600_000);
    const term = q.q ? `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const where = and(
      q.scope === "linked" ? isNotNull(acsDevices.subscriptionId) : undefined,
      q.scope === "unlinked" ? isNull(acsDevices.subscriptionId) : undefined,
      q.scope === "stale" ? or(isNull(acsDevices.lastInformAt), lt(acsDevices.lastInformAt, cutoff)) : undefined,
      term
        ? or(
            ilike(acsDevices.acsId, term),
            ilike(acsDevices.serialNumber, term),
            ilike(acsDevices.productClass, term),
            ilike(customers.code, term),
            ilike(customers.name, term),
            ilike(subscriptions.pppoeUsername, term),
          )
        : undefined,
    );
    const rows = await db
      .select({ device: acsDevices, customerId: customers.id, customerCode: customers.code, customerName: customers.name, pppoeUsername: subscriptions.pppoeUsername })
      .from(acsDevices)
      .leftJoin(subscriptions, eq(subscriptions.id, acsDevices.subscriptionId))
      .leftJoin(customers, eq(customers.id, subscriptions.customerId))
      .where(where)
      .orderBy(desc(acsDevices.lastInformAt))
      .limit(q.limit);
    return c.json(
      rows.map((r) => ({
        ...deviceListItem(r.device, s.staleInformHours, now),
        customer: r.customerId ? { id: r.customerId, code: r.customerCode, name: r.customerName, pppoeUsername: r.pppoeUsername } : null,
      })),
    );
  })
  .get("/devices/:id", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const s = await loadAcsSettings();
    const [device] = await db.select().from(acsDevices).where(eq(acsDevices.id, id));
    if (!device) throw new HTTPException(404, { message: "Perangkat ACS tidak ditemukan" });
    const runs = await db.select().from(acsActionRuns).where(eq(acsActionRuns.deviceId, id)).orderBy(desc(acsActionRuns.createdAt)).limit(20);
    return c.json({ ...devicePublic(device, s.staleInformHours, new Date()), runs: runs.map(runPublic) });
  })
  // Kandidat penautan manual: layanan aktif yang belum punya perangkat ACS
  .get("/link-candidates", canOperate, v("query", CandidatesQuery), async (c) => {
    const { q } = c.req.valid("query");
    const term = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const rows = await db
      .select({
        subscriptionId: subscriptions.id,
        customerCode: customers.code,
        customerName: customers.name,
        pppoeUsername: subscriptions.pppoeUsername,
        status: subscriptions.status,
      })
      .from(subscriptions)
      .innerJoin(customers, eq(customers.id, subscriptions.customerId))
      .leftJoin(acsDevices, eq(acsDevices.subscriptionId, subscriptions.id))
      .where(and(ne(subscriptions.status, "terminated"), isNull(acsDevices.id), or(ilike(customers.code, term), ilike(customers.name, term), ilike(subscriptions.pppoeUsername, term))))
      .orderBy(customers.code)
      .limit(20);
    return c.json(rows);
  })
  .put("/devices/:id/link", canOperate, v("param", uuidParam), v("json", LinkBody), async (c) => {
    const { id } = c.req.valid("param");
    const { subscriptionId } = c.req.valid("json");
    const sub = await requireSubscription(subscriptionId);
    if (sub.status === "terminated") throw new HTTPException(409, { message: "Layanan sudah berhenti; tidak bisa ditautkan ke perangkat ACS" });
    const updated = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(acsDevices).where(eq(acsDevices.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Perangkat ACS tidak ditemukan" });
      const other = await loadDeviceForSubscription(tx, subscriptionId);
      if (other && other.id !== id) throw new HTTPException(409, { message: "Layanan ini sudah tertaut ke perangkat ACS lain; lepas dulu tautannya" });
      const [row] = await tx
        .update(acsDevices)
        .set({ subscriptionId, linkSource: "manual", linkConflict: null, linkedAt: new Date() })
        .where(eq(acsDevices.id, id))
        .returning();
      await audit(c, tx, {
        action: "acs.link",
        entityType: "acs_device",
        entityId: id,
        before: { subscriptionId: before.subscriptionId, linkSource: before.linkSource },
        after: { subscriptionId, linkSource: "manual", customer: sub.customerCode },
      });
      return row!;
    });
    const s = await loadAcsSettings();
    return c.json(devicePublic(updated, s.staleInformHours, new Date()));
  })
  .delete("/devices/:id/link", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(acsDevices).where(eq(acsDevices.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Perangkat ACS tidak ditemukan" });
      if (!before.subscriptionId) throw new HTTPException(409, { message: "Perangkat ini belum tertaut ke layanan" });
      // linkConflict diisi supaya sinkron berikutnya TIDAK menautkan ulang otomatis perangkat yang sengaja dilepas
      await tx
        .update(acsDevices)
        .set({ subscriptionId: null, linkSource: null, linkedAt: null, linkConflict: ACS_MANUAL_UNLINK_NOTE })
        .where(eq(acsDevices.id, id));
      await audit(c, tx, {
        action: "acs.unlink",
        entityType: "acs_device",
        entityId: id,
        before: { subscriptionId: before.subscriptionId, linkSource: before.linkSource },
        after: { subscriptionId: null },
      });
    });
    return c.json({ ok: true });
  })

  // ----- Per layanan (profil pelanggan) -----
  .get("/subscriptions/:id", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await requireSubscription(id);
    const s = await loadAcsSettings();
    const device = await loadDeviceForSubscription(db, id);
    const runs = await db.select().from(acsActionRuns).where(eq(acsActionRuns.subscriptionId, id)).orderBy(desc(acsActionRuns.createdAt)).limit(10);
    const reboot = resolveAcsMode(s, "reboot");
    return c.json({
      enabled: s.enabled,
      wifiViaAcs: s.enabled && s.wifiChangeVia === "acs",
      writeMode: reboot.allowed ? reboot.mode : null,
      device: device ? devicePublic(device, s.staleInformHours, new Date()) : null,
      runs: runs.map(runPublic),
    });
  })
  .post("/subscriptions/:id/refresh", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const { mode } = await requireAcsMode("refresh");
    await requireSubscription(id);
    const device = await loadDeviceForSubscription(db, id);
    if (!device) throw new HTTPException(409, { message: "Layanan ini belum tertaut ke perangkat ACS" });
    const { run } = await requestRun(c, { action: "refresh", mode, deviceId: device.id, subscriptionId: id, params: { acsId: device.acsId } });
    return c.json(runPublic(run), 202);
  })
  .post("/subscriptions/:id/reboot", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const { mode } = await requireAcsMode("reboot");
    requireNotTerminated(await requireSubscription(id));
    const device = await loadDeviceForSubscription(db, id);
    if (!device) throw new HTTPException(409, { message: "Layanan ini belum tertaut ke perangkat ACS" });
    const { run } = await requestRun(c, { action: "reboot", mode, deviceId: device.id, subscriptionId: id, guardActive: true, params: { acsId: device.acsId } });
    return c.json(runPublic(run), 202);
  })
  .post("/subscriptions/:id/wifi", canOperate, v("param", uuidParam), v("json", acsWifiInputSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const { settings: s, mode } = await requireAcsMode("wifi");
    if (s.wifiChangeVia !== "acs") {
      throw new HTTPException(409, { message: "Ganti WiFi saat ini lewat OLT. Pilih 'ACS' di Pengaturan > GenieACS bila ingin lewat ACS" });
    }
    requireNotTerminated(await requireSubscription(id));
    const device = await loadDeviceForSubscription(db, id);
    if (!device) throw new HTTPException(409, { message: "Layanan ini belum tertaut ke perangkat ACS" });
    if (!device.snapshot || device.snapshot.dataModel === "unknown") throw new HTTPException(409, { message: "Data WiFi ONT belum terbaca; segarkan perangkat dulu" });
    const bands = acsWifiBands(device.snapshot.wifi);
    const wanted = body.band === "all" ? bands : bands.filter((b) => b === body.band);
    if (wanted.length === 0) throw new HTTPException(422, { message: body.band === "all" ? "ONT tidak melaporkan SSID WiFi" : `ONT tidak punya SSID ${body.band} GHz` });
    const { run } = await requestRun(c, {
      action: "wifi",
      mode,
      deviceId: device.id,
      subscriptionId: id,
      guardActive: true,
      params: { acsId: device.acsId, band: body.band, ssid: body.ssid || null, passwordChanged: Boolean(body.password) },
      secret: body.password ? { password: body.password } : undefined,
    });
    return c.json(runPublic(run), 202);
  })

  // ----- Riwayat -----
  .get("/runs", canOperate, v("query", RunsQuery), async (c) => {
    const q = c.req.valid("query");
    const where = and(
      q.deviceId ? eq(acsActionRuns.deviceId, q.deviceId) : undefined,
      q.subscriptionId ? eq(acsActionRuns.subscriptionId, q.subscriptionId) : undefined,
      q.action ? eq(acsActionRuns.action, q.action) : undefined,
    );
    const rows = await db.select().from(acsActionRuns).where(where).orderBy(desc(acsActionRuns.createdAt)).limit(q.limit);
    return c.json(rows.map(runPublic));
  })
  .get("/runs/:id", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db.select().from(acsActionRuns).where(eq(acsActionRuns.id, id));
    if (!row) throw new HTTPException(404, { message: "Riwayat aksi ACS tidak ditemukan" });
    return c.json(runPublic(row));
  });
