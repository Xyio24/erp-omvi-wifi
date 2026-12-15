/**
 * Sisi staf untuk portal pelanggan, dipasang di bawah /api/customers/:id/portal:
 *  - GET    /portal                status portal pelanggan (sesi aktif, login terakhir, tautan aktif)
 *  - POST   /portal/login-link     buat tautan login sekali pakai (24 jam) + pesan PORTAL_LINK untuk wa.me
 *  - DELETE /portal/sessions       cabut semua sesi dan tautan aktif pelanggan
 * Semua aksi masuk audit log. Tautan hanya dikirim manual lewat wa.me (kirim otomatis WhatsApp masih mati).
 */
import { DEFAULT_PORTAL_SETTINGS, formatDateTimeId } from "@omvi/core";
import { and, desc, eq, gt, isNull, sql } from "@omvi/db";
import { customers, portalLoginLinks, portalSessions } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { audit } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import { createLoginLink, revokeAllSessions } from "../services/portal-auth";
import { enqueueTemplateMessage } from "../services/messages";
import type { AuthedEnv } from "../types";
import { getSettingOrDefault } from "./settings";

/** Admin & kasir (loket) boleh membuat tautan; owner dan super_admin selalu lolos. */
const canManage = requireRole("admin", "kasir");

async function requireCustomer(id: string) {
  const [row] = await db.select({ id: customers.id, code: customers.code }).from(customers).where(eq(customers.id, id));
  if (!row) throw new HTTPException(404, { message: "Pelanggan tidak ditemukan" });
  return row;
}

export const customerPortalRoutes = new Hono<AuthedEnv>()
  .get("/:id/portal", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await requireCustomer(id);
    const now = new Date();
    const [portal, sessions, [link], [lastLogin]] = await Promise.all([
      getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(portalSessions)
        .where(and(eq(portalSessions.customerId, id), isNull(portalSessions.revokedAt), gt(portalSessions.expiresAt, now))),
      db
        .select({ expiresAt: portalLoginLinks.expiresAt, createdAt: portalLoginLinks.createdAt })
        .from(portalLoginLinks)
        .where(and(eq(portalLoginLinks.customerId, id), isNull(portalLoginLinks.usedAt), isNull(portalLoginLinks.revokedAt), gt(portalLoginLinks.expiresAt, now)))
        .orderBy(desc(portalLoginLinks.createdAt))
        .limit(1),
      db
        .select({ at: portalSessions.createdAt })
        .from(portalSessions)
        .where(eq(portalSessions.customerId, id))
        .orderBy(desc(portalSessions.createdAt))
        .limit(1),
    ]);
    return c.json({
      enabled: portal.enabled,
      activeSessions: sessions[0]?.n ?? 0,
      lastLoginAt: lastLogin?.at ?? null,
      activeLink: link ?? null,
    });
  })

  .post("/:id/portal/login-link", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const user = c.get("user");
    const customer = await requireCustomer(id);
    const portal = await getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS);
    if (!portal.enabled) throw new HTTPException(409, { message: "Portal pelanggan belum diaktifkan (Pengaturan > Portal pelanggan)" });

    const result = await db.transaction(async (tx) => {
      const link = await createLoginLink(tx, id, user.id);
      // Pesan manual PORTAL_LINK (wa.me). Pelanggan tanpa nomor WhatsApp valid: tautan tetap dibuat, staf menyerahkannya langsung.
      let message: Awaited<ReturnType<typeof enqueueTemplateMessage>> | null = null;
      let messageError: string | null = null;
      try {
        message = await enqueueTemplateMessage(
          {
            templateKey: "PORTAL_LINK",
            mode: "manual",
            to: { type: "customer", customerId: id },
            variables: { link_portal: link.url, berlaku_hingga: formatDateTimeId(link.expiresAt) },
            ref: { type: "portal_link", id: link.id },
            dedupeKey: `portal-link:${link.id}`,
          },
          { tx, c },
        );
      } catch (e) {
        if (!(e instanceof HTTPException)) throw e;
        messageError = e.message;
      }
      // Token tidak ditulis ke audit log (hanya id tautan dan masa berlakunya)
      await audit(c, tx, {
        action: "portal.link_create",
        entityType: "customer",
        entityId: id,
        after: { linkId: link.id, expiresAt: link.expiresAt, customerCode: customer.code, messageId: message?.message.id ?? null },
      });
      return { link, message, messageError };
    });

    return c.json(
      {
        url: result.link.url,
        expiresAt: result.link.expiresAt,
        message: result.message ? { id: result.message.message.id, text: result.message.text, waMeLink: result.message.waMeLink } : null,
        messageError: result.messageError,
      },
      201,
    );
  })

  .delete("/:id/portal/sessions", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const user = c.get("user");
    await requireCustomer(id);
    const now = new Date();
    const revoked = await db.transaction(async (tx) => {
      await tx
        .update(portalLoginLinks)
        .set({ revokedAt: now })
        .where(and(eq(portalLoginLinks.customerId, id), isNull(portalLoginLinks.usedAt), isNull(portalLoginLinks.revokedAt)));
      return revokeAllSessions(tx, id, { userId: user.id, label: user.name }, now);
    });
    return c.json({ ok: true, revoked });
  });
