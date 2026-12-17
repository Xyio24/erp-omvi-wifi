/**
 * Status server dari host: backup malam ke NAS, uji restore, dan reboot setelah update kernel
 * (menunggu persetujuan NOC). Sumber datanya berkas status yang ditulis skrip host; lihat
 * services/host-status.ts. Aplikasi hanya membaca status dan menulis satu berkas persetujuan.
 */
import { asc, networkDevices, olts } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { mikrotikSettings } from "../lib/mikrotik";
import { v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import {
  approvalLabel,
  getBackupStatus,
  getRebootStatus,
  getRestoreTestStatus,
  HostFolderError,
  removeRebootApproval,
  writeRebootApproval,
} from "../services/host-status";
import { effectiveOltMode } from "../services/provisioning";
import { getQueueStatusReader } from "../services/queue-status";
import type { AuthedEnv } from "../types";
import { env } from "../env";

/** Yang boleh melihat status server; hanya NOC (plus owner & super admin) yang boleh menyetujui reboot. */
const canView = requireRole("admin", "noc");
const canApprove = requireRole("noc");

const ApproveInput = z.object({ requestId: z.string().regex(/^[0-9a-f]{16}$/, "ID permintaan reboot tidak valid") });

function hostFolderError(e: unknown): never {
  if (e instanceof HostFolderError) throw new HTTPException(503, { message: e.message });
  throw e;
}

export const systemRoutes = new Hono<AuthedEnv>()
  .get("/status", canView, async (c) => {
    const now = new Date();
    const [backup, restoreTest, reboot] = await Promise.all([getBackupStatus(now), getRestoreTestStatus(now), getRebootStatus(now)]);
    return c.json({
      configured: Boolean(env.HOST_STATUS_DIR),
      canApprove: hasRole(c.get("user"), ["noc"]),
      backup,
      restoreTest,
      reboot,
    });
  })
  // Mode perangkat untuk penanda LIVE di bilah atas: OLT "live" hanya bila zte.dryRun mati DAN OLT itu live;
  // router "liveMode" hanya true bila router aktif, flag live-nya menyala DAN mikrotik.dryRun mati (dry-run global
  // selalu menang). Hanya membaca; tanpa kredensial.
  .get("/device-modes", canView, async (c) => {
    const [oltRows, routerRows, mikrotik] = await Promise.all([
      db.select({ id: olts.id, name: olts.name, liveMode: olts.liveMode }).from(olts).orderBy(asc(olts.name)),
      db
        .select({ id: networkDevices.id, name: networkDevices.name, active: networkDevices.active, liveMode: networkDevices.liveMode })
        .from(networkDevices)
        .orderBy(asc(networkDevices.name)),
      mikrotikSettings(),
    ]);
    const oltModes = await Promise.all(oltRows.map(async (o) => ({ id: o.id, name: o.name, effectiveMode: (await effectiveOltMode(o)).mode })));
    const routerModes = routerRows.map((r) => ({ id: r.id, name: r.name, liveMode: r.active && r.liveMode && !mikrotik.dryRun }));
    return c.json({
      olts: oltModes,
      routers: routerModes,
      anyLive: oltModes.some((o) => o.effectiveMode === "live") || routerModes.some((r) => r.liveMode),
    });
  })
  // Status antrean latar (BullMQ): hanya baca; jumlah job, penjadwal, dan kapan terakhir berjalan
  .get("/queues", canView, async (c) => c.json(await getQueueStatusReader().read()))
  // NOC menyetujui reboot malam ini. Persetujuan hanya sah untuk request_id yang sedang menunggu.
  .post("/reboot/approve", canApprove, v("json", ApproveInput), async (c) => {
    const { requestId } = c.req.valid("json");
    const status = await getRebootStatus();
    if (!status.available) throw new HTTPException(503, { message: "Pemantau reboot di server belum aktif (lihat docs/deploy.md bagian 10)" });
    if (status.stale) throw new HTTPException(503, { message: "Pemantau reboot di server tidak merespons; periksa omvi-reboot-watch.timer" });
    if (status.state !== "pending" || !status.requestId) {
      throw new HTTPException(409, { message: status.state === "none" ? "Tidak ada reboot yang menunggu persetujuan" : "Reboot sudah disetujui" });
    }
    if (status.requestId !== requestId) throw new HTTPException(409, { message: "Permintaan reboot sudah berubah, muat ulang halaman" });

    const user = c.get("user");
    await db.transaction(async (tx) => {
      await audit(c, tx, {
        action: "server.reboot_approve",
        entityType: "server",
        entityId: requestId,
        after: { requestId, approvedBy: approvalLabel(user.name), kernel: status.kernelRunning, packages: status.packages },
      });
      // Terakhir: bila penulisan berkas gagal, audit ikut dibatalkan
      await writeRebootApproval({ requestId, approvedBy: user.name }).catch(hostFolderError);
    });
    return c.json({ ok: true, requestId, windowStart: status.windowStart, windowMinutes: status.windowMinutes });
  })
  // Batalkan persetujuan sebelum jendela reboot dimulai
  .post("/reboot/cancel", canApprove, async (c) => {
    const status = await getRebootStatus();
    if (!status.available || status.stale) throw new HTTPException(503, { message: "Pemantau reboot di server tidak merespons" });
    if (status.state === "rebooting") throw new HTTPException(409, { message: "Server sedang reboot, tidak bisa dibatalkan" });
    if (status.state !== "approved" || !status.requestId) throw new HTTPException(409, { message: "Tidak ada persetujuan reboot yang bisa dibatalkan" });
    await db.transaction(async (tx) => {
      await audit(c, tx, {
        action: "server.reboot_cancel",
        entityType: "server",
        entityId: status.requestId,
        before: { requestId: status.requestId, approvedBy: status.approvedBy },
      });
      await removeRebootApproval().catch(hostFolderError);
    });
    return c.json({ ok: true });
  });
