/**
 * Ganti nama/password WiFi dari portal pelanggan. Memakai antrean aksi OLT yang sama dengan staf
 * (olt_action_runs + worker): dry-run sampai pemilik mengaktifkan live (pengaturan zte + OLT live), dan
 * worker memastikan SN ONU cocok sebelum menulis. Password hanya ada di payload terenkripsi di baris run;
 * parameter run (yang terlihat staf & pelanggan) hanya memuat SSID dan penanda "password diubah".
 */
import { OLT_ACTION_LABELS, portalWifiRunState, PORTAL_WIFI_STATE_LABELS, portalWifiProblems } from "@omvi/core";
import { and, desc, eq, inArray, oltActionRuns, subscriptions } from "@omvi/db";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { writeAudit, type AuditActor } from "../lib/audit";
import { createOltRun, enqueueOltRun } from "./olt-actions";
import { loadOnuTarget, maskedCommands, wifiPlan } from "./provisioning";

/** Run yang menggantung lebih dari ini dianggap macet dan tidak menghalangi permintaan baru (sama dengan staf). */
const STALE_RUN_MS = 30 * 60_000;

export interface WifiRunView {
  id: string;
  subscriptionId: string | null;
  requestedAt: Date;
  finishedAt: Date | null;
  ssid: string | null;
  passwordChanged: boolean;
  state: ReturnType<typeof portalWifiRunState>;
  label: string;
}

function runView(r: typeof oltActionRuns.$inferSelect): WifiRunView {
  const params = r.params as { ssid?: string | null; passwordChanged?: boolean };
  const state = portalWifiRunState(r.status);
  return {
    id: r.id,
    subscriptionId: r.subscriptionId,
    requestedAt: r.createdAt,
    finishedAt: r.finishedAt,
    ssid: typeof params.ssid === "string" ? params.ssid : null,
    passwordChanged: params.passwordChanged === true,
    state,
    label: PORTAL_WIFI_STATE_LABELS[state],
  };
}

/** Riwayat permintaan WiFi layanan-layanan milik pelanggan (galat teknis & perintah tidak ikut). */
export async function listWifiRuns(subscriptionIds: string[], limit = 10): Promise<WifiRunView[]> {
  if (!subscriptionIds.length) return [];
  const rows = await db
    .select()
    .from(oltActionRuns)
    .where(and(eq(oltActionRuns.action, "onu_wifi"), inArray(oltActionRuns.subscriptionId, subscriptionIds)))
    .orderBy(desc(oltActionRuns.createdAt))
    .limit(limit);
  return rows.map(runView);
}

export interface PortalWifiRequest {
  subscriptionId: string;
  ssid?: string | null;
  password?: string | null;
}

export async function requestWifiChange(customerId: string, actor: AuditActor, input: PortalWifiRequest): Promise<WifiRunView> {
  const problems = portalWifiProblems(input);
  if (problems.length) throw new HTTPException(400, { message: problems[0]! });

  const [sub] = await db
    .select({ id: subscriptions.id, status: subscriptions.status })
    .from(subscriptions)
    .where(and(eq(subscriptions.id, input.subscriptionId), eq(subscriptions.customerId, customerId)));
  if (!sub) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  if (sub.status !== "active") throw new HTTPException(409, { message: "WiFi hanya bisa diubah saat layanan aktif. Hubungi admin." });

  let target;
  try {
    target = await loadOnuTarget(db, sub.id);
  } catch (e) {
    // Alasan teknis (OLT/PON belum terdaftar) tidak ditampilkan ke pelanggan
    if (e instanceof HTTPException && e.status === 409) {
      throw new HTTPException(409, { message: "Perangkat Anda belum bisa diatur dari portal. Hubungi admin." });
    }
    throw e;
  }
  // Pagar tambahan: layanan dari OLT/ONU milik pelanggan lain tidak pernah diproses
  if (target.target.customer.id !== customerId) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });

  const ssid = input.ssid?.trim() || null;
  const payload = wifiPlan(target, { ssid, password: input.password || null });

  const run = await db.transaction(async (tx) => {
    await tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, sub.id)).for("update");
    const cutoff = new Date(Date.now() - STALE_RUN_MS);
    const busy = await tx
      .select({ id: oltActionRuns.id, createdAt: oltActionRuns.createdAt })
      .from(oltActionRuns)
      .where(and(eq(oltActionRuns.subscriptionId, sub.id), inArray(oltActionRuns.status, ["queued", "running"])));
    if (busy.some((r) => r.createdAt > cutoff)) {
      throw new HTTPException(409, { message: "Ada perubahan pada perangkat Anda yang masih diproses. Tunggu sampai selesai." });
    }
    const params = {
      pon: target.cliPon,
      onuIndex: target.onuIndex,
      expectedSn: target.expectedSn,
      ssid,
      passwordChanged: Boolean(input.password),
      source: "portal",
    };
    const created = await createOltRun(tx, {
      action: "onu_wifi",
      oltId: target.olt.id,
      subscriptionId: sub.id,
      params,
      previewCommands: maskedCommands(payload),
      payload,
      actor,
    });
    await writeAudit(tx, actor, {
      action: "portal.wifi_request",
      entityType: "subscription",
      entityId: sub.id,
      after: { runId: created.id, action: OLT_ACTION_LABELS.onu_wifi, ssid, passwordChanged: Boolean(input.password) },
    });
    return created;
  });
  await enqueueOltRun(run.id, "onu_wifi");
  const [fresh] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, run.id));
  return runView(fresh ?? run);
}
