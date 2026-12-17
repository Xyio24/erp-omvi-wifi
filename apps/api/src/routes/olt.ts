/**
 * Provisioning ONU, aksi jarak jauh ONU, dan rotasi password PPPoE (menggantikan generator CLI di sheet
 * "Registrasi Customer PSB"). SEMUA aksi tulis lewat antrean "olt-actions" (apps/worker) dan DRY-RUN sampai
 * pemilik mengaktifkan live: pengaturan global `zte`.dryRun dimatikan DAN OLT diaktifkan live (dry-run menang).
 *
 * Akses: noc & admin (owner/super_admin selalu). Membuka password di pratinjau: owner/super_admin/noc (diaudit).
 * Saklar live per OLT: hanya owner/super_admin.
 */
import {
  OLT_ACTION_LABELS,
  OLT_ACTIONS,
  OPEN_ROTATION_STATUSES,
  canCancelRotation,
  generatePppoePassword,
  PPPOE_SHARED_ROTATE_MESSAGE,
  perServicePasswordChangeAllowed,
  sharedModeRetryAllowed,
  isOltReadAction,
  oltCliProblem,
  removalConfirmationMatches,
  rotationEligibility,
  rotationRetryStep,
  type OltAction,
} from "@omvi/core";
import { and, asc, desc, eq, inArray, notInArray, oltActionRuns, olts, pppoeRotations, sql, subscriptions, workOrders, type DbOrTx } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { audit, auditActor } from "../lib/audit";
import { createSecretBox, isSet } from "../lib/secrets";
import { uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import { loadAcsSettings } from "../services/acs";
import { enqueueNetworkJob } from "../services/network-actions";
import { createOltRun, enqueueOltRun, type OltSecretPayload } from "../services/olt-actions";
import { getPppoeMode } from "../services/pppoe-shared";
import {
  effectiveOltMode,
  loadOnuTarget,
  loadSubscriptionTarget,
  maskedCommands,
  planProvision,
  provisionPayload,
  rebootPlan,
  removePlan,
  requireOltCredentials,
  requirePonAndOlt,
  requireWorkOrderFor,
  rotationPayload,
  wifiPlan,
  type OltRow,
} from "../services/provisioning";
import type { AuthedEnv } from "../types";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const canOperate = requireRole("admin", "noc");
/** Hanya owner & super_admin (requireRole tanpa peran tambahan). */
const superOnly = requireRole();

/** Run yang masih menunggu/berjalan lebih dari ini dianggap macet dan tidak menghalangi aksi baru. */
const STALE_RUN_MS = 30 * 60_000;

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const ProvisionBody = z.object({
  sn: z.string().trim().min(1, "SN wajib diisi").max(32),
  onuIndex: z.number().int("Nomor ONU harus bilangan bulat").min(1).max(128, "Nomor ONU 1-128"),
  workOrderId: z.uuid().nullish(),
});
const PreviewBody = ProvisionBody.extend({ reveal: z.boolean().optional() });
const WifiBody = z
  .object({
    ssid: z.string().trim().max(32).nullish(),
    password: z.string().max(63).nullish(),
  })
  .refine((b) => Boolean(b.ssid) || Boolean(b.password), "Isi SSID atau password WiFi yang baru");
const RemoveBody = z.object({
  workOrderId: z.uuid("Work order dismantle wajib dipilih"),
  confirm: z.string().trim().min(1, "Ketik ID pelanggan untuk konfirmasi").max(60),
});
const LiveBody = z.object({ live: z.boolean() });
const RunsQuery = z.object({
  oltId: z.uuid().optional(),
  subscriptionId: z.uuid().optional(),
  workOrderId: z.uuid().optional(),
  action: z.enum(OLT_ACTIONS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const RotationsQuery = z.object({
  scope: z.enum(["pending", "all"]).default("pending"),
  q: z.string().trim().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

// ---------------------------------------------------------------------------
// Helper tampilan (tidak pernah membocorkan kolom *Enc)
// ---------------------------------------------------------------------------

type RunRow = typeof oltActionRuns.$inferSelect;

function runPublic({ secretPayloadEnc: _secret, ...rest }: RunRow) {
  return { ...rest, label: OLT_ACTION_LABELS[rest.action] };
}

function oltPublic(o: OltRow) {
  const problem = oltCliProblem({ mgmtHost: o.mgmtHost, cliUsername: o.cliUsername, hasCliPassword: isSet(o.cliPasswordEnc) });
  return {
    id: o.id,
    name: o.name,
    model: o.model,
    mgmtHost: o.mgmtHost,
    cliProtocol: o.cliProtocol,
    cliPort: o.cliPort,
    cliUsername: o.cliUsername,
    hasCliPassword: isSet(o.cliPasswordEnc),
    liveMode: o.liveMode,
    cliProblem: problem,
  };
}

/** Aksi tulis yang belum selesai untuk layanan ini (hindari dua aksi menimpa satu ONU). */
async function requireNoActiveRun(tx: DbOrTx, subscriptionId: string) {
  const cutoff = new Date(Date.now() - STALE_RUN_MS);
  const rows = await tx
    .select({ id: oltActionRuns.id, action: oltActionRuns.action, createdAt: oltActionRuns.createdAt })
    .from(oltActionRuns)
    .where(and(eq(oltActionRuns.subscriptionId, subscriptionId), inArray(oltActionRuns.status, ["queued", "running"])));
  const active = rows.find((r) => !isOltReadAction(r.action) && r.createdAt > cutoff);
  if (active) throw new HTTPException(409, { message: `Masih ada aksi OLT yang berjalan untuk layanan ini (${OLT_ACTION_LABELS[active.action]}). Tunggu sampai selesai` });
}

function lockSubscription(tx: DbOrTx, id: string) {
  return tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, id)).for("update");
}

type Created = { run: RunRow };

/** Buat run + audit permintaan (satu transaksi), lalu masukkan ke antrean setelah commit. */
async function requestRun(
  c: Parameters<typeof audit>[0],
  input: {
    action: OltAction;
    olt: OltRow;
    subscriptionId?: string | null;
    workOrderId?: string | null;
    rotationId?: string | null;
    params: Record<string, unknown>;
    payload?: OltSecretPayload;
    guardActive?: boolean;
    /** Dijalankan di transaksi yang sama; boleh mengembalikan rotationId yang baru dibuat. */
    inTx?: (tx: DbOrTx) => Promise<{ rotationId?: string } | void>;
  },
): Promise<Created> {
  const actor = auditActor(c);
  const run = await db.transaction(async (tx) => {
    if (input.subscriptionId) {
      await lockSubscription(tx, input.subscriptionId);
      if (input.guardActive) await requireNoActiveRun(tx, input.subscriptionId);
    }
    const extra = (await input.inTx?.(tx)) ?? {};
    const created = await createOltRun(tx, {
      action: input.action,
      oltId: input.olt.id,
      subscriptionId: input.subscriptionId,
      workOrderId: input.workOrderId,
      rotationId: extra.rotationId ?? input.rotationId,
      params: input.params,
      previewCommands: input.payload ? maskedCommands(input.payload) : [],
      payload: input.payload,
      actor,
    });
    await audit(c, tx, {
      action: `olt.request.${input.action}`,
      entityType: input.subscriptionId ? "subscription" : "olt",
      entityId: input.subscriptionId ?? input.olt.id,
      after: { runId: created.id, action: input.action, olt: input.olt.name, params: input.params },
    });
    return created;
  });
  await enqueueOltRun(run.id, input.action);
  const [fresh] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, run.id));
  return { run: fresh ?? run };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const oltRoutes = new Hono<AuthedEnv>()
  // ----- OLT: status, tes koneksi, saklar live -----
  .get("/olts", canOperate, async (c) => {
    const rows = await db.select().from(olts).orderBy(asc(olts.name));
    const modes = await Promise.all(rows.map((o) => effectiveOltMode(o)));
    return c.json(rows.map((o, i) => ({ ...oltPublic(o), effective: modes[i] })));
  })
  .post("/olts/:id/test", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [olt] = await db.select().from(olts).where(eq(olts.id, id));
    if (!olt) throw new HTTPException(404, { message: "OLT tidak ditemukan" });
    requireOltCredentials(olt);
    const { run } = await requestRun(c, { action: "test_connection", olt, params: {} });
    return c.json(runPublic(run), 202);
  })
  .put("/olts/:id/live", superOnly, v("param", uuidParam), v("json", LiveBody), async (c) => {
    const { id } = c.req.valid("param");
    const { live } = c.req.valid("json");
    const updated = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(olts).where(eq(olts.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "OLT tidak ditemukan" });
      if (live) {
        const problem = oltCliProblem({ mgmtHost: before.mgmtHost, cliUsername: before.cliUsername, hasCliPassword: isSet(before.cliPasswordEnc) });
        if (problem) throw new HTTPException(409, { message: `Mode live tidak bisa diaktifkan: ${problem}` });
      }
      const [row] = await tx.update(olts).set({ liveMode: live }).where(eq(olts.id, id)).returning();
      await audit(c, tx, {
        action: live ? "olt.live_enabled" : "olt.live_disabled",
        entityType: "olt",
        entityId: id,
        before: { liveMode: before.liveMode },
        after: { liveMode: live },
      });
      return row!;
    });
    return c.json({ ...oltPublic(updated), effective: await effectiveOltMode(updated) });
  })

  // ----- Riwayat -----
  .get("/runs", canOperate, v("query", RunsQuery), async (c) => {
    const q = c.req.valid("query");
    const where = and(
      q.oltId ? eq(oltActionRuns.oltId, q.oltId) : undefined,
      q.subscriptionId ? eq(oltActionRuns.subscriptionId, q.subscriptionId) : undefined,
      q.workOrderId ? eq(oltActionRuns.workOrderId, q.workOrderId) : undefined,
      q.action ? eq(oltActionRuns.action, q.action) : undefined,
    );
    const rows = await db.select().from(oltActionRuns).where(where).orderBy(desc(oltActionRuns.createdAt)).limit(q.limit);
    return c.json(rows.map(runPublic));
  })
  .get("/runs/:id", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, id));
    if (!row) throw new HTTPException(404, { message: "Riwayat aksi OLT tidak ditemukan" });
    return c.json(runPublic(row));
  })

  // ----- Antrean provisioning: WO PSB yang menunggu registrasi ONU -----
  .get("/queue", canOperate, async (c) => {
    const { rows } = await db.execute(sql`
      select w.id as "workOrderId", w.code as "workOrderCode", w.type, w.status as "workOrderStatus", w.scheduled_date as "scheduledDate",
             s.id as "subscriptionId", s.status as "subscriptionStatus", s.onu_index as "onuIndex",
             (s.pppoe_password_enc is not null) as "hasPppoePassword",
             c.code as "customerCode", c.name as "customerName",
             coalesce(pp.code, apon.code) as "ponCode", o.id as "oltId", o.name as "oltName", o.live_mode as "oltLive",
             w.submission #>> '{stage1,ontSn}' as "ontSn",
             (select r.status from olt_action_runs r where r.subscription_id = s.id order by r.created_at desc limit 1) as "lastRunStatus",
             (select r.action from olt_action_runs r where r.subscription_id = s.id order by r.created_at desc limit 1) as "lastRunAction"
      from work_orders w
      join subscriptions s on s.id = w.subscription_id
      join customers c on c.id = s.customer_id
      left join odp_ports op on op.id = s.odp_port_id
      left join odps d on d.id = op.odp_id
      left join rk_ports rp on rp.id = d.rk_port_id
      left join rks r on r.id = rp.rk_id
      left join areas a on a.id = r.area_id
      left join pon_ports pp on pp.id = s.pon_port_id
      left join pon_ports apon on apon.id = a.pon_port_id
      left join olts o on o.id = coalesce(pp.olt_id, apon.olt_id)
      where w.type = 'psb' and w.status in ('assigned', 'in_progress', 'submitted')
        and s.status <> 'terminated' and s.onu_index is null
      order by w.scheduled_date nulls last, w.created_at`);
    return c.json(rows);
  })

  // ----- Ringkasan satu layanan (tab Perangkat) -----
  .get("/subscriptions/:id", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const target = await loadSubscriptionTarget(db, id);
    const runs = await db.select().from(oltActionRuns).where(eq(oltActionRuns.subscriptionId, id)).orderBy(desc(oltActionRuns.createdAt)).limit(10);
    const [rotation] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.subscriptionId, id)).orderBy(desc(pppoeRotations.createdAt)).limit(1);
    // WO dismantle yang masih berjalan: syarat untuk menghapus ONU dari OLT
    const dismantleOrders = await db
      .select({ id: workOrders.id, code: workOrders.code, status: workOrders.status })
      .from(workOrders)
      .where(and(eq(workOrders.subscriptionId, id), eq(workOrders.type, "dismantle"), notInArray(workOrders.status, ["closed", "cancelled"])));
    return c.json({
      subscriptionId: id,
      status: target.status,
      dismantleOrders,
      ponCode: target.ponCode,
      onuIndex: target.onuIndex,
      olt: target.olt ? { ...oltPublic(target.olt), effective: await effectiveOltMode(target.olt) } : null,
      rotation: rotation ? rotationPublic(rotation) : null,
      runs: runs.map(runPublic),
    });
  })

  // ----- Provisioning -----
  .post("/subscriptions/:id/scan", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const target = await loadSubscriptionTarget(db, id);
    const { olt, ponPortId, ponCode, cliPon } = requirePonAndOlt(target);
    requireOltCredentials(olt);
    const { run } = await requestRun(c, { action: "scan_uncfg", olt, subscriptionId: id, params: { pon: cliPon, ponCode, ponPortId } });
    return c.json(runPublic(run), 202);
  })
  .post("/subscriptions/:id/provision/preview", canOperate, v("param", uuidParam), v("json", PreviewBody), async (c) => {
    const { id } = c.req.valid("param");
    const { reveal, ...input } = c.req.valid("json");
    const user = c.get("user");
    if (reveal && !hasRole(user, ["noc"])) throw new HTTPException(403, { message: "Hanya owner/super admin/NOC yang boleh membuka password di pratinjau" });
    const result = await db.transaction(async (tx) => {
      const plan = await planProvision(tx, id, input);
      if (reveal) {
        // Audit SEBELUM password keluar dari server; tanpa catatan audit tidak ada yang dikirim
        await audit(c, tx, { action: "reveal_pppoe_password", entityType: "subscription", entityId: id, after: { via: "provisioning_preview", pppoeUsername: plan.target.pppoeUsername } });
      }
      return plan;
    });
    c.header("Cache-Control", "no-store, private");
    return c.json({
      subscriptionId: id,
      oltId: result.olt.id,
      oltName: result.olt.name,
      ponCode: result.ponCode,
      onuIndex: result.onuIndex,
      sn: result.sn,
      onuName: result.onuName,
      templateSource: result.templateSource,
      templateModel: result.templateModel,
      revealed: Boolean(reveal),
      commands: reveal ? result.commands : result.preview,
      warnings: result.warnings,
      effective: await effectiveOltMode(result.olt),
    });
  })
  .post("/subscriptions/:id/provision", canOperate, v("param", uuidParam), v("json", ProvisionBody), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const plan = await db.transaction((tx) => planProvision(tx, id, input));
    const { run } = await requestRun(c, {
      action: "provision",
      olt: plan.olt,
      subscriptionId: id,
      workOrderId: input.workOrderId,
      guardActive: true,
      params: {
        pon: plan.cliPon,
        ponCode: plan.ponCode,
        ponPortId: plan.ponPortId,
        onuIndex: plan.onuIndex,
        sn: plan.sn,
        onuName: plan.onuName,
        pppoeUsername: plan.target.pppoeUsername,
        templateSource: plan.templateSource,
        templateModel: plan.templateModel,
      },
      payload: provisionPayload(plan),
    });
    return c.json(runPublic(run), 202);
  })

  // ----- Aksi jarak jauh ONU -----
  .post("/subscriptions/:id/onu/detail", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const t = await loadOnuTarget(db, id);
    requireOltCredentials(t.olt);
    const { run } = await requestRun(c, { action: "onu_detail", olt: t.olt, subscriptionId: id, params: { pon: t.cliPon, onuIndex: t.onuIndex } });
    return c.json(runPublic(run), 202);
  })
  .post("/subscriptions/:id/onu/reboot", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const t = await loadOnuTarget(db, id);
    const { run } = await requestRun(c, {
      action: "onu_reboot",
      olt: t.olt,
      subscriptionId: id,
      guardActive: true,
      params: { pon: t.cliPon, onuIndex: t.onuIndex, expectedSn: t.expectedSn },
      payload: rebootPlan(t),
    });
    return c.json(runPublic(run), 202);
  })
  .post("/subscriptions/:id/onu/wifi", canOperate, v("param", uuidParam), v("json", WifiBody), async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    // Hanya satu jalur ganti WiFi aktif: bila dipindah ke ACS (Pengaturan > GenieACS), CLI OLT ditutup
    const acs = await loadAcsSettings();
    if (acs.enabled && acs.wifiChangeVia === "acs") {
      throw new HTTPException(409, { message: "Ganti WiFi saat ini lewat ACS (GenieACS): pakai kartu Perangkat (ACS) di profil pelanggan, atau ubah jalurnya di Pengaturan" });
    }
    const t = await loadOnuTarget(db, id);
    const payload = wifiPlan(t, body);
    const { run } = await requestRun(c, {
      action: "onu_wifi",
      olt: t.olt,
      subscriptionId: id,
      guardActive: true,
      params: { pon: t.cliPon, onuIndex: t.onuIndex, expectedSn: t.expectedSn, ssid: body.ssid || null, passwordChanged: Boolean(body.password) },
      payload,
    });
    return c.json(runPublic(run), 202);
  })
  .post("/subscriptions/:id/onu/remove", canOperate, v("param", uuidParam), v("json", RemoveBody), async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const t = await loadOnuTarget(db, id);
    // Hanya dari WO dismantle milik layanan ini + konfirmasi ketik ID pelanggan
    await requireWorkOrderFor(db, body.workOrderId, id, ["dismantle"]);
    if (!removalConfirmationMatches(body.confirm, t.target.customer.code)) {
      throw new HTTPException(400, { message: `Konfirmasi tidak cocok: ketik ID pelanggan (${t.target.customer.code}) untuk menghapus ONU` });
    }
    const { run } = await requestRun(c, {
      action: "onu_remove",
      olt: t.olt,
      subscriptionId: id,
      workOrderId: body.workOrderId,
      guardActive: true,
      params: { pon: t.cliPon, onuIndex: t.onuIndex, expectedSn: t.expectedSn },
      payload: removePlan(t),
    });
    return c.json(runPublic(run), 202);
  })

  // ----- Rotasi password PPPoE (ONU dulu, router kemudian) -----
  .get("/rotations", canOperate, v("query", RotationsQuery), async (c) => {
    const q = c.req.valid("query");
    const search = q.q ? `%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
    const { rows } = await db.execute(sql`
      select s.id as "subscriptionId", s.status, s.pppoe_username as "pppoeUsername", s.pppoe_password_rotated_at as "rotatedAt",
             s.onu_index as "onuIndex", c.code as "customerCode", c.name as "customerName",
             coalesce(pp.code, apon.code) as "ponCode", o.name as "oltName", o.live_mode as "oltLive",
             r.id as "rotationId", r.status as "rotationStatus", r.error as "rotationError", r.updated_at as "rotationUpdatedAt"
      from subscriptions s
      join customers c on c.id = s.customer_id
      left join odp_ports op on op.id = s.odp_port_id
      left join odps d on d.id = op.odp_id
      left join rk_ports rp on rp.id = d.rk_port_id
      left join rks rk on rk.id = rp.rk_id
      left join areas a on a.id = rk.area_id
      left join pon_ports pp on pp.id = s.pon_port_id
      left join pon_ports apon on apon.id = a.pon_port_id
      left join olts o on o.id = coalesce(pp.olt_id, apon.olt_id)
      left join lateral (
        select * from pppoe_rotations x where x.subscription_id = s.id order by x.created_at desc limit 1
      ) r on true
      where s.status in ('active', 'isolated', 'suspended')
        and (${q.scope} = 'all' or s.pppoe_password_rotated_at is null or r.status in ('pending', 'onu_done', 'failed', 'onu_unsure'))
        and (${search}::text is null or c.code ilike ${search} escape '\\' or c.name ilike ${search} escape '\\' or s.pppoe_username ilike ${search} escape '\\')
      order by (r.status in ('onu_done', 'failed', 'onu_unsure')) desc nulls last, c.code
      limit ${q.limit}`);
    return c.json(rows);
  })
  .post("/subscriptions/:id/rotate-pppoe", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await assertRotationAllowed();
    const t = await loadOnuTarget(db, id);
    const eligible = rotationEligibility({ status: t.target.status, ponPortId: t.ponPortId, onuIndex: t.onuIndex });
    if (!eligible.ok) throw new HTTPException(409, { message: eligible.reason });
    const password = generatePppoePassword();
    const payload = await rotationPayload(t, password);
    const actor = auditActor(c);
    const created: { rotationId: string } = { rotationId: "" };
    const { run } = await requestRun(c, {
      action: "rotate_pppoe",
      olt: t.olt,
      subscriptionId: id,
      guardActive: true,
      params: { pon: t.cliPon, onuIndex: t.onuIndex, expectedSn: t.expectedSn, pppoeUsername: t.target.pppoeUsername },
      payload,
      inTx: async (tx) => {
        const [rotation] = await tx
          .insert(pppoeRotations)
          .values({ subscriptionId: id, newPasswordEnc: box.encrypt(password), requestedBy: actor.userId, requestedByLabel: actor.label })
          .returning({ id: pppoeRotations.id });
        created.rotationId = rotation!.id;
        return { rotationId: rotation!.id };
      },
    });
    const [rotation] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, created.rotationId));
    return c.json({ rotation: rotationPublic(rotation!), run: runPublic(run) }, 202);
  })
  .post("/rotations/:id/retry", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [rotation] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, id));
    if (!rotation) throw new HTTPException(404, { message: "Rotasi tidak ditemukan" });
    // Mode bersama: rotasi baru ditolak, tetapi rotasi yang ONU-nya sudah/mungkin berubah tetap boleh diselesaikan
    if (!perServicePasswordChangeAllowed(await getPppoeMode()) && !sharedModeRetryAllowed(rotation.status)) {
      throw new HTTPException(409, { message: PPPOE_SHARED_ROTATE_MESSAGE });
    }
    const step = rotationRetryStep(rotation.status);
    if (step === null) throw new HTTPException(409, { message: "Rotasi ini sudah selesai/dibatalkan; mulai rotasi baru bila perlu" });
    const user = c.get("user");

    if (step === "router") {
      // ONU sudah memakai password baru: ulangi langkah router saja
      await db.transaction(async (tx) => {
        await tx.update(pppoeRotations).set({ error: null }).where(eq(pppoeRotations.id, id));
        await audit(c, tx, { action: "olt.rotation_retry_router", entityType: "subscription", entityId: rotation.subscriptionId, after: { rotationId: id } });
      });
      const queued = await enqueueNetworkJob({
        action: "sync_secret",
        subscriptionId: rotation.subscriptionId,
        reason: "manual",
        actorUserId: user.id,
        syncPassword: true,
        rotationId: id,
      });
      if (!queued) throw new HTTPException(503, { message: "Gagal memasukkan langkah router ke antrean; coba lagi sebentar" });
      const [fresh] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, id));
      return c.json({ rotation: rotationPublic(fresh!), run: null }, 202);
    }

    // Langkah ONU diulang dengan password baru yang sama (belum ada perangkat yang memakainya secara pasti)
    if (!rotation.newPasswordEnc) throw new HTTPException(409, { message: "Password baru rotasi tidak tersimpan; batalkan dan mulai rotasi baru" });
    const t = await loadOnuTarget(db, rotation.subscriptionId);
    const eligible = rotationEligibility({ status: t.target.status, ponPortId: t.ponPortId, onuIndex: t.onuIndex });
    if (!eligible.ok) throw new HTTPException(409, { message: eligible.reason });
    const payload = await rotationPayload(t, box.decrypt(rotation.newPasswordEnc));
    const { run } = await requestRun(c, {
      action: "rotate_pppoe",
      olt: t.olt,
      subscriptionId: rotation.subscriptionId,
      rotationId: id,
      guardActive: true,
      params: { pon: t.cliPon, onuIndex: t.onuIndex, expectedSn: t.expectedSn, pppoeUsername: t.target.pppoeUsername, retry: true },
      payload,
      inTx: async (tx) => {
        await tx.update(pppoeRotations).set({ status: "pending", error: null }).where(and(eq(pppoeRotations.id, id), eq(pppoeRotations.status, rotation.status)));
      },
    });
    const [fresh] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, id));
    return c.json({ rotation: rotationPublic(fresh!), run: runPublic(run) }, 202);
  })
  .post("/rotations/:id/cancel", canOperate, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const row = await db.transaction(async (tx) => {
      const [rotation] = await tx.select().from(pppoeRotations).where(eq(pppoeRotations.id, id)).for("update");
      if (!rotation) throw new HTTPException(404, { message: "Rotasi tidak ditemukan" });
      // "ONU sudah, router belum" dan "hasil ONU tidak pasti" tidak boleh dibatalkan: ONU sudah/mungkin memakai password baru
      if (!canCancelRotation(rotation.status)) {
        const message =
          rotation.status === "onu_done"
            ? "ONU sudah memakai password baru; selesaikan langkah router (Ulangi), jangan dibatalkan"
            : rotation.status === "onu_unsure"
              ? "ONU mungkin sudah memakai password baru; periksa ONU lalu Ulangi (password yang sama), jangan dibatalkan"
              : "Rotasi ini sudah selesai/dibatalkan";
        throw new HTTPException(409, { message });
      }
      const [updated] = await tx.update(pppoeRotations).set({ status: "cancelled", newPasswordEnc: null, completedAt: new Date() }).where(eq(pppoeRotations.id, id)).returning();
      await audit(c, tx, { action: "olt.rotation_cancel", entityType: "subscription", entityId: rotation.subscriptionId, before: { status: rotation.status }, after: { status: "cancelled" } });
      return updated!;
    });
    return c.json(rotationPublic(row));
  });

/** Mode password PPPoE bersama (#40a): rotasi per layanan (ONU + router) dinonaktifkan. */
async function assertRotationAllowed() {
  if (!perServicePasswordChangeAllowed(await getPppoeMode())) throw new HTTPException(409, { message: PPPOE_SHARED_ROTATE_MESSAGE });
}

type RotationRow = typeof pppoeRotations.$inferSelect;

function rotationPublic({ newPasswordEnc, ...rest }: RotationRow) {
  return { ...rest, hasNewPassword: isSet(newPasswordEnc), open: OPEN_ROTATION_STATUSES.includes(rest.status) };
}
