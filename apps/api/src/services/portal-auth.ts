/**
 * Login portal pelanggan: OTP WhatsApp, tautan sekali pakai dari staf, dan sesi (terpisah dari sesi staf).
 *
 * Prinsip:
 *  - Jawaban tidak pernah membedakan "ID tidak ada", "nomor kosong", "kode salah", atau "kedaluwarsa"
 *    (akun tidak bisa dienumerasi). Pembatasan laju ada di route (per ID, per IP, dan pasangan).
 *  - OTP dan token hanya disimpan sebagai hash; OTP memakai HMAC berkunci server.
 *  - Setiap mutasi menulis audit log pada transaksi yang sama, dengan pelaku "Pelanggan <ID> (portal)".
 */
import {
  PORTAL_MAX_SESSIONS,
  PORTAL_OTP_MAX_ATTEMPTS,
  PORTAL_OTP_TTL_MS,
  normalizeCustomerCode,
  normalizeMsisdn,
  portalLinkExpiry,
  portalLinkState,
  portalOtpExpiry,
  portalOtpState,
  portalSessionAlive,
  portalSessionExpiry,
  portalSessionNeedsTouch,
} from "@omvi/core";
import { and, desc, eq, gt, inArray, isNull, lt, ne, sql, type DbOrTx } from "@omvi/db";
import { customers, messageOutbox, portalLoginLinks, portalOtps, portalSessions, subscriptions } from "@omvi/db/schema";
import { webOrigins } from "../env";
import { writeAudit, type AuditActor } from "../lib/audit";
import { hashOtp, hashPortalToken, newOtpCode, newPortalToken, sameHash } from "../lib/portal-crypto";
import { db } from "../db";
import { enqueueTemplateMessage } from "./messages";

export interface PortalCustomer {
  id: string;
  code: string;
  name: string;
  phone: string | null;
}

/** Pelaku audit untuk aksi pelanggan di portal. */
export function portalActor(customer: { code: string }, meta: { ip?: string | null; userAgent?: string | null } = {}): AuditActor {
  return { userId: null, label: `Pelanggan ${customer.code} (portal)`, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null };
}

export async function findCustomerByCode(code: string, tx: DbOrTx = db): Promise<PortalCustomer | null> {
  const normalized = normalizeCustomerCode(code);
  const [row] = await tx
    .select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone })
    .from(customers)
    .where(sql`upper(${customers.code}) = ${normalized}`);
  return row ?? null;
}

async function hasLiveService(tx: DbOrTx, customerId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.customerId, customerId), ne(subscriptions.status, "terminated")))
    .limit(1);
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// Pembersihan berkala (murah, di dalam proses API)
// ---------------------------------------------------------------------------

let lastSweep = 0;

/**
 * Hapus OTP/tautan/sesi yang sudah lama tidak berguna dan batalkan pesan OTP yang tak terkirim sampai kedaluwarsa
 * (supaya kode basi tidak terkirim setelah kirim otomatis dinyalakan). Dijalankan paling sering sekali per 5 menit.
 */
export async function sweepPortal(now = new Date(), force = false): Promise<void> {
  if (!force && now.getTime() - lastSweep < 5 * 60_000) return;
  lastSweep = now.getTime();
  const otpCutoff = new Date(now.getTime() - PORTAL_OTP_TTL_MS);
  await db
    .update(messageOutbox)
    .set({ status: "cancelled", body: "[kode login portal dihapus]", holdReason: "Kode login sudah kedaluwarsa" })
    .where(and(eq(messageOutbox.refType, "portal_otp"), inArray(messageOutbox.status, ["held", "queued"]), lt(messageOutbox.createdAt, otpCutoff)));
  const day = new Date(now.getTime() - 86_400_000);
  const week = new Date(now.getTime() - 7 * 86_400_000);
  const month = new Date(now.getTime() - 30 * 86_400_000);
  await db.delete(portalOtps).where(lt(portalOtps.createdAt, day));
  await db.delete(portalLoginLinks).where(lt(portalLoginLinks.expiresAt, month));
  await db.delete(portalSessions).where(lt(portalSessions.expiresAt, week));
}

// ---------------------------------------------------------------------------
// OTP
// ---------------------------------------------------------------------------

export interface RequestOtpResult {
  /** Hanya untuk tes/log internal: apakah OTP benar-benar dibuat. Tidak boleh dikirim ke klien. */
  created: boolean;
}

/**
 * Buat OTP baru untuk ID pelanggan dan antrekan pesan PORTAL_OTP. Tidak melakukan apa pun (tanpa error)
 * bila ID tidak ada, pelanggan tanpa layanan aktif, atau nomor WhatsApp tidak valid.
 */
export async function requestOtp(codeInput: string, meta: { ip: string | null; userAgent: string | null }, now = new Date()): Promise<RequestOtpResult> {
  const customer = await findCustomerByCode(codeInput);
  if (!customer) {
    // Kerja HMAC tetap dijalankan supaya waktu respons tidak terlalu berbeda
    hashOtp("tidak-ada", newOtpCode());
    return { created: false };
  }
  if (!normalizeMsisdn(customer.phone) || !(await hasLiveService(db, customer.id))) return { created: false };

  const code = newOtpCode();
  try {
    await db.transaction(async (tx) => {
      // Batalkan OTP lama yang belum terpakai dan pesannya yang belum terkirim
      const old = await tx
        .update(portalOtps)
        .set({ consumedAt: now })
        .where(and(eq(portalOtps.customerId, customer.id), isNull(portalOtps.consumedAt)))
        .returning({ id: portalOtps.id });
      if (old.length) {
        await tx
          .update(messageOutbox)
          .set({ status: "cancelled", body: "[kode login portal dihapus]", holdReason: "Digantikan kode yang lebih baru" })
          .where(
            and(
              eq(messageOutbox.refType, "portal_otp"),
              inArray(messageOutbox.refId, old.map((o) => o.id)),
              inArray(messageOutbox.status, ["held", "queued"]),
            ),
          );
      }
      const [otp] = await tx
        .insert(portalOtps)
        .values({ customerId: customer.id, codeHash: hashOtp(customer.id, code), expiresAt: portalOtpExpiry(now) })
        .returning();
      await enqueueTemplateMessage(
        {
          templateKey: "PORTAL_OTP",
          mode: "auto",
          to: { type: "customer", customerId: customer.id },
          variables: { kode_otp: code, menit_berlaku: String(PORTAL_OTP_TTL_MS / 60_000) },
          ref: { type: "portal_otp", id: otp!.id },
          dedupeKey: `portal-otp:${otp!.id}`,
        },
        { tx },
      );
      await writeAudit(tx, portalActor(customer, meta), {
        action: "portal.otp_request",
        entityType: "customer",
        entityId: customer.id,
        after: { otpId: otp!.id, expiresAt: otp!.expiresAt },
      });
    });
    return { created: true };
  } catch (e) {
    // Template nonaktif / nomor tidak valid: pelanggan tetap menerima jawaban generik; kegagalan dicatat tanpa data pribadi
    console.warn(JSON.stringify({ evt: "portal.otp_request.gagal", reason: e instanceof Error ? e.name : "error", at: new Date().toISOString() }));
    return { created: false };
  }
}

export type LoginResult = { ok: true; token: string; customer: PortalCustomer; expiresAt: Date } | { ok: false };

/** Periksa OTP. Salah/kedaluwarsa/terkunci/tidak ada semuanya { ok: false } (tanpa pembeda). */
export async function verifyOtp(
  codeInput: string,
  otpInput: string,
  meta: { ip: string | null; userAgent: string | null },
  now = new Date(),
): Promise<LoginResult> {
  const customer = await findCustomerByCode(codeInput);
  if (!customer) {
    sameHash(hashOtp("tidak-ada", otpInput), hashOtp("tidak-ada", newOtpCode()));
    return { ok: false };
  }
  return db.transaction(async (tx): Promise<LoginResult> => {
    const [otp] = await tx
      .select()
      .from(portalOtps)
      .where(eq(portalOtps.customerId, customer.id))
      .orderBy(desc(portalOtps.createdAt))
      .limit(1)
      .for("update");
    if (!otp) return { ok: false };
    if (portalOtpState(otp, now) !== "ok_to_compare") return { ok: false };
    if (!sameHash(otp.codeHash, hashOtp(customer.id, otpInput))) {
      await tx.update(portalOtps).set({ attempts: otp.attempts + 1 }).where(eq(portalOtps.id, otp.id));
      if (otp.attempts + 1 >= PORTAL_OTP_MAX_ATTEMPTS) {
        await writeAudit(tx, portalActor(customer, meta), { action: "portal.otp_locked", entityType: "customer", entityId: customer.id, after: { otpId: otp.id } });
      }
      return { ok: false };
    }
    await tx.update(portalOtps).set({ consumedAt: now }).where(eq(portalOtps.id, otp.id));
    // Kode yang sudah dipakai dihapus dari log pesan supaya staf tidak melihat kode yang masih berguna
    await tx
      .update(messageOutbox)
      .set({ body: sql`replace(${messageOutbox.body}, ${otpInput}, '******')` })
      .where(and(eq(messageOutbox.refType, "portal_otp"), eq(messageOutbox.refId, otp.id)));
    const session = await createSession(tx, customer, "otp", meta, now);
    return { ok: true, token: session.token, customer, expiresAt: session.expiresAt };
  });
}

// ---------------------------------------------------------------------------
// Tautan login dari staf
// ---------------------------------------------------------------------------

export interface CreatedLink {
  id: string;
  token: string;
  url: string;
  expiresAt: Date;
}

/** Buat tautan login sekali pakai; tautan aktif sebelumnya milik pelanggan ini dicabut. Dipanggil di transaksi staf. */
export async function createLoginLink(tx: DbOrTx, customerId: string, staffUserId: string, now = new Date()): Promise<CreatedLink> {
  await tx
    .update(portalLoginLinks)
    .set({ revokedAt: now })
    .where(and(eq(portalLoginLinks.customerId, customerId), isNull(portalLoginLinks.usedAt), isNull(portalLoginLinks.revokedAt), gt(portalLoginLinks.expiresAt, now)));
  const token = newPortalToken();
  const [row] = await tx
    .insert(portalLoginLinks)
    .values({ customerId, tokenHash: hashPortalToken(token), expiresAt: portalLinkExpiry(now), createdBy: staffUserId })
    .returning();
  // Token di fragmen (#t=...): tidak ikut terkirim ke server/log proxy/Referer dan tidak dipanggil pratinjau tautan WhatsApp
  const origin = (webOrigins[0] ?? "").replace(/\/+$/, "");
  return { id: row!.id, token, url: `${origin}/portal/masuk#t=${token}`, expiresAt: row!.expiresAt };
}

/** Pakai tautan: sekali saja. Semua kegagalan { ok: false }. */
export async function consumeLoginLink(token: string, meta: { ip: string | null; userAgent: string | null }, now = new Date()): Promise<LoginResult> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { ok: false };
  return db.transaction(async (tx): Promise<LoginResult> => {
    const [link] = await tx.select().from(portalLoginLinks).where(eq(portalLoginLinks.tokenHash, hashPortalToken(token))).for("update");
    if (!link || portalLinkState(link, now) !== "ok") return { ok: false };
    const [customer] = await tx
      .select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone })
      .from(customers)
      .where(eq(customers.id, link.customerId));
    if (!customer) return { ok: false };
    await tx.update(portalLoginLinks).set({ usedAt: now }).where(eq(portalLoginLinks.id, link.id));
    // Tautan terpakai: token dihapus dari teks pesan di log supaya tidak tersisa di Pesan WhatsApp
    await tx
      .update(messageOutbox)
      .set({ body: sql`replace(${messageOutbox.body}, ${token}, '******')` })
      .where(and(eq(messageOutbox.refType, "portal_link"), eq(messageOutbox.refId, link.id)));
    const session = await createSession(tx, customer, "link", meta, now);
    return { ok: true, token: session.token, customer, expiresAt: session.expiresAt };
  });
}

// ---------------------------------------------------------------------------
// Sesi
// ---------------------------------------------------------------------------

async function createSession(
  tx: DbOrTx,
  customer: { id: string; code: string },
  method: "otp" | "link",
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newPortalToken();
  const expiresAt = portalSessionExpiry(now);
  const [row] = await tx
    .insert(portalSessions)
    .values({ customerId: customer.id, tokenHash: hashPortalToken(token), method, lastSeenAt: now, expiresAt, userAgent: meta.userAgent?.slice(0, 300) ?? null })
    .returning({ id: portalSessions.id });
  // Batasi jumlah sesi hidup: yang paling lama tidak dipakai dicabut
  const live = await tx
    .select({ id: portalSessions.id })
    .from(portalSessions)
    .where(and(eq(portalSessions.customerId, customer.id), isNull(portalSessions.revokedAt), gt(portalSessions.expiresAt, now)))
    .orderBy(desc(portalSessions.lastSeenAt), desc(portalSessions.createdAt));
  const surplus = live.slice(PORTAL_MAX_SESSIONS).map((s) => s.id);
  if (surplus.length) await tx.update(portalSessions).set({ revokedAt: now }).where(inArray(portalSessions.id, surplus));
  await writeAudit(tx, portalActor(customer, meta), {
    action: "portal.login",
    entityType: "customer",
    entityId: customer.id,
    after: { method, sessionId: row!.id },
  });
  return { token, expiresAt };
}

export interface PortalSessionInfo {
  sessionId: string;
  customerId: string;
  customerCode: string;
  /** Sesi diperpanjang pada permintaan ini: cookie perlu ditulis ulang dengan masa berlaku baru. */
  renewedUntil: Date | null;
}

/** Cari sesi dari token cookie; null bila tidak ada/dicabut/kedaluwarsa. Memperpanjang sesi (sliding). */
export async function authenticatePortalToken(token: string, now = new Date()): Promise<PortalSessionInfo | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [row] = await db
    .select({
      id: portalSessions.id,
      customerId: portalSessions.customerId,
      lastSeenAt: portalSessions.lastSeenAt,
      expiresAt: portalSessions.expiresAt,
      revokedAt: portalSessions.revokedAt,
      customerCode: customers.code,
    })
    .from(portalSessions)
    .innerJoin(customers, eq(customers.id, portalSessions.customerId))
    .where(eq(portalSessions.tokenHash, hashPortalToken(token)));
  if (!row || !portalSessionAlive(row, now)) return null;
  let renewedUntil: Date | null = null;
  if (portalSessionNeedsTouch(row.lastSeenAt, now)) {
    renewedUntil = portalSessionExpiry(now);
    await db.update(portalSessions).set({ lastSeenAt: now, expiresAt: renewedUntil }).where(eq(portalSessions.id, row.id));
  }
  return { sessionId: row.id, customerId: row.customerId, customerCode: row.customerCode, renewedUntil };
}

export async function revokeSession(session: { sessionId: string; customerId: string }, actor: AuditActor, now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(portalSessions).set({ revokedAt: now }).where(and(eq(portalSessions.id, session.sessionId), eq(portalSessions.customerId, session.customerId)));
    await writeAudit(tx, actor, { action: "portal.logout", entityType: "customer", entityId: session.customerId, after: { sessionId: session.sessionId } });
  });
}

/** Cabut semua sesi pelanggan ("Keluar dari semua perangkat" atau oleh staf). Mengembalikan jumlah yang dicabut. */
export async function revokeAllSessions(tx: DbOrTx, customerId: string, actor: AuditActor, now = new Date()): Promise<number> {
  const rows = await tx
    .update(portalSessions)
    .set({ revokedAt: now })
    .where(and(eq(portalSessions.customerId, customerId), isNull(portalSessions.revokedAt), gt(portalSessions.expiresAt, now)))
    .returning({ id: portalSessions.id });
  await writeAudit(tx, actor, { action: "portal.logout_all", entityType: "customer", entityId: customerId, after: { revoked: rows.length } });
  return rows.length;
}
