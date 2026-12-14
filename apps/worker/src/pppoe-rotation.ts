/**
 * Langkah router pada rotasi password PPPoE (dipakai network-actions.ts untuk job sync_secret yang membawa
 * rotationId). Urutan wajib: ONU dulu (olt-actions.ts), router kemudian. Password baru tersimpan terenkripsi
 * di pppoe_rotations dan BARU menjadi password aktif layanan setelah router terverifikasi; bila router gagal
 * rotasi tetap "ONU sudah, router belum" dan bisa diulang dari ERP.
 */
import type { NetworkActionResult } from "@omvi/core";
import { and, eq, type Db } from "@omvi/db";
import { pppoeRotations, subscriptions } from "@omvi/db/schema";

export type RotationLoad = { ok: true; newPasswordEnc: string } | { ok: false; message: string };

/** Rotasi harus berstatus "onu_done" (ONU sudah memakai password baru) dan milik layanan yang sama. */
export async function loadRotationForRouterStep(db: Db, rotationId: string, subscriptionId: string): Promise<RotationLoad> {
  const [rotation] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, rotationId));
  if (!rotation || rotation.subscriptionId !== subscriptionId) return { ok: false, message: "rotasi password PPPoE tidak ditemukan" };
  if (rotation.status !== "onu_done") {
    return { ok: false, message: `rotasi password PPPoE berstatus '${rotation.status}'; langkah router hanya setelah ONU selesai` };
  }
  if (!rotation.newPasswordEnc) return { ok: false, message: "password baru rotasi tidak tersimpan" };
  return { ok: true, newPasswordEnc: rotation.newPasswordEnc };
}

/**
 * Catat hasil langkah router. ok + live: password baru menjadi password aktif (dan penanda sinkron dibersihkan).
 * Selain itu rotasi tetap onu_done dengan pesan kegagalan supaya terlihat & bisa diulang.
 */
export async function finishRotationRouterStep(
  db: Db,
  rotationId: string,
  outcome: { result: NetworkActionResult; detail: string },
  mode: "dry_run" | "live",
): Promise<void> {
  await db.transaction(async (tx) => {
    const [rotation] = await tx.select().from(pppoeRotations).where(eq(pppoeRotations.id, rotationId)).for("update");
    if (!rotation || rotation.status !== "onu_done") return;
    if (outcome.result === "ok" && mode === "live" && rotation.newPasswordEnc) {
      const now = new Date();
      await tx
        .update(subscriptions)
        .set({ pppoePasswordEnc: rotation.newPasswordEnc, pppoePasswordRotatedAt: now, pppoeSyncPending: false })
        .where(eq(subscriptions.id, rotation.subscriptionId));
      await tx
        .update(pppoeRotations)
        .set({ status: "completed", newPasswordEnc: null, error: null, completedAt: now })
        .where(and(eq(pppoeRotations.id, rotationId), eq(pppoeRotations.status, "onu_done")));
      return;
    }
    const why = mode === "dry_run" ? "router masih dry-run, password router belum diubah" : outcome.detail;
    await tx
      .update(pppoeRotations)
      .set({ error: `ONU sudah, router belum: ${why}`.slice(0, 1500) })
      .where(eq(pppoeRotations.id, rotationId));
  });
}
