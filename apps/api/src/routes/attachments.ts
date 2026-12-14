/**
 * Lampiran: foto lapangan RK/ODP, KTP, foto rumah, foto layanan, bukti transfer, foto work order.
 *
 * - File disimpan lewat StorageAdapter (disk lokal sekarang, S3-compatible nanti).
 * - Jenis file ditentukan dari MAGIC BYTES, bukan nama file / Content-Type kiriman klien.
 * - Akses per jenis pemilik (ownerType) mengikuti ATTACHMENT_OWNERS di @omvi/core.
 * - Link Google Drive hasil migrasi (externalUrl) hanya dikembalikan sebagai link:
 *   server TIDAK PERNAH mengambil atau mem-proxy URL eksternal.
 */
import {
  ATTACHMENT_DELETE_ROLES,
  ATTACHMENT_KIND_KEYS,
  ATTACHMENT_OWNER_TYPES,
  ATTACHMENT_OWNERS,
  attachmentFileName,
  detectFileType,
  isAttachmentKindAllowed,
  isAttachmentOwnerType,
  isImageMimeType,
  isUploadMimeType,
  leadAccess,
  leadScopeForRoles,
  restrictedKindRoles,
  safeExternalUrl,
  stripIdFromSubmission,
  UPLOAD_FILE_TYPES,
  uploadTypesLabel,
  woPermissions,
  type AttachmentOwnerType,
} from "@omvi/core";
import {
  and,
  asc,
  attachments,
  cashTransactions,
  customers,
  eq,
  getTableColumns,
  leads,
  odps,
  payments,
  rks,
  subscriptions,
  user as userTable,
  workOrderAssignees,
  tickets,
  workOrders,
  type DbOrTx,
} from "@omvi/db";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { env, webOrigins } from "../env";
import { deleteStoredFiles, storage } from "../lib/attachments";
import { audit } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import { idempotent } from "../middleware/idempotency";
import type { AuthedEnv, CurrentUser } from "../types";

const MAX_BYTES = Math.floor(env.MAX_UPLOAD_MB * 1024 * 1024);
/** Ruang untuk header multipart & field teks di luar isi file. */
const MULTIPART_OVERHEAD = 64 * 1024;
const TOO_LARGE = `Ukuran file melebihi batas ${env.MAX_UPLOAD_MB} MB`;

/** Semua role yang boleh upload ke salah satu jenis pemilik (saringan awal sebelum body dibaca). */
const ANY_UPLOAD_ROLE = [...new Set(Object.values(ATTACHMENT_OWNERS).flatMap((o) => o.roles))];

/** Tabel pemilik: lampiran hanya boleh menempel ke baris yang benar-benar ada. */
const OWNER_TABLES = {
  customer: customers,
  subscription: subscriptions,
  rk: rks,
  odp: odps,
  payment: payments,
  work_order: workOrders,
  lead: leads,
  cash_transaction: cashTransactions,
  ticket: tickets,
} as const satisfies Record<AttachmentOwnerType, unknown>;

/** Status WO yang masih boleh menerima unggahan lampiran dari teknisi. */
const WO_ATTACHMENT_UPLOAD_STATUSES: readonly string[] = ["assigned", "in_progress"];

/** CSP untuk gambar yang dibuka langsung di tab: tanpa skrip, tanpa konten lain. */
const IMAGE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const ownerTypeSchema = z.enum(ATTACHMENT_OWNER_TYPES, "Jenis pemilik lampiran tidak dikenal");
const ownerIdSchema = z.uuid("ID pemilik tidak valid");

const UploadForm = z
  .object({
    ownerType: ownerTypeSchema,
    ownerId: ownerIdSchema,
    kind: z.enum(ATTACHMENT_KIND_KEYS, "Jenis lampiran tidak dikenal"),
    // Instance Blob/File dari parser multipart; field ganda (array) ditolak
    file: z.custom<File>((f) => f instanceof Blob, "File wajib diisi (satu file per upload)"),
  })
  .refine((f) => isAttachmentKindAllowed(f.ownerType, f.kind), {
    message: "Jenis lampiran tidak sesuai untuk pemilik ini",
    path: ["kind"],
  });

const ListQuery = z.object({ ownerType: ownerTypeSchema, ownerId: ownerIdSchema });

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

type AttachmentRow = typeof attachments.$inferSelect;

/** Jenis pemilik di luar daftar (data lama) hanya boleh dibuka owner/super admin. */
function canAccess(user: CurrentUser, ownerType: string): boolean {
  return hasRole(user, isAttachmentOwnerType(ownerType) ? ATTACHMENT_OWNERS[ownerType].roles : []);
}

function assertCanAccess(user: CurrentUser, ownerType: string): void {
  if (!canAccess(user, ownerType)) throw new HTTPException(403, { message: "Anda tidak punya akses ke lampiran ini" });
}

/** Jenis sensitif (mis. KTP): isinya hanya untuk role tertentu, walau role lain boleh mengunggah. */
function canViewContent(user: CurrentUser, ownerType: string, kind: string): boolean {
  const only = restrictedKindRoles(kind);
  return canAccess(user, ownerType) && (!only || hasRole(user, only));
}

/**
 * Cakupan pemilik: sales hanya boleh melihat/menambah lampiran lead MILIKNYA (sama dengan menu
 * Lead). Lead orang lain dijawab 404 supaya keberadaannya tidak bocor.
 */
async function assertOwnerInScope(user: CurrentUser, ownerType: string, ownerId: string, write = false): Promise<void> {
  if (ownerType === "work_order") return assertWorkOrderInScope(user, ownerId, write);
  if (ownerType !== "lead") return;
  const scope = leadScopeForRoles(user.roles);
  if (scope !== "own") return;
  const [lead] = await db
    .select({ status: leads.status, closingByStaffId: leads.closingByStaffId })
    .from(leads)
    .where(eq(leads.id, ownerId))
    .limit(1);
  if (!lead || !leadAccess(scope, user.staffId, lead).view) {
    throw new HTTPException(404, { message: "Lead tidak ditemukan" });
  }
}

/**
 * Teknisi hanya boleh melihat/menambah lampiran WO yang ditugaskan kepadanya (sama dengan menu Work Order).
 * Menambah lampiran (`write`) oleh non-admin hanya selama WO masih dikerjakan (ditugaskan/dikerjakan):
 * bukti WO yang sudah dikirim, tervalidasi, selesai atau dibatalkan tidak boleh berubah lagi.
 */
async function assertWorkOrderInScope(user: CurrentUser, workOrderId: string, write = false): Promise<void> {
  if (woPermissions(user.roles).viewAll) return;
  const rows = user.staffId
    ? await db
        .select({ staffId: workOrderAssignees.staffId, status: workOrders.status })
        .from(workOrderAssignees)
        .innerJoin(workOrders, eq(workOrders.id, workOrderAssignees.workOrderId))
        .where(and(eq(workOrderAssignees.workOrderId, workOrderId), eq(workOrderAssignees.staffId, user.staffId)))
        .limit(1)
    : [];
  const row = rows[0];
  if (!row) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
  if (write && !WO_ATTACHMENT_UPLOAD_STATUSES.includes(row.status)) {
    throw new HTTPException(409, { message: "Lampiran hanya bisa ditambah saat work order masih dikerjakan" });
  }
}

/**
 * Pastikan pemilik lampiran ada. Dengan `tx` (transaksi insert lampiran), baris pemilik dikunci
 * FOR KEY SHARE sampai commit: hapus pemilik yang berjalan bersamaan menunggu upload selesai lalu
 * ikut menghapus lampiran barunya (removeOwnerAttachments), atau pemilik sudah terhapus sehingga
 * upload dijawab 404. Tanpa kunci ini lampiran bisa menempel ke pemilik yang sudah dihapus (yatim).
 * Kunci KEY SHARE tidak menghalangi UPDATE biasa pada pemilik.
 */
async function assertOwnerExists(ownerType: AttachmentOwnerType, ownerId: string, tx?: DbOrTx): Promise<void> {
  const table = OWNER_TABLES[ownerType];
  const query = (tx ?? db).select({ id: table.id }).from(table).where(eq(table.id, ownerId)).limit(1);
  const rows = await (tx ? query.for("key share") : query);
  if (rows.length === 0) throw new HTTPException(404, { message: `${ATTACHMENT_OWNERS[ownerType].label} tidak ditemukan` });
}

/**
 * Bentuk respons: storageKey (path internal) tidak pernah dikirim ke klien.
 * viewable=false (jenis sensitif): lampiran tetap terdaftar, tapi tanpa link ke isinya.
 */
function toPublic(r: AttachmentRow & { uploadedByName: string | null }, viewable: boolean) {
  const uploaded = Boolean(r.storageKey);
  return {
    id: r.id,
    ownerType: r.ownerType,
    ownerId: r.ownerId,
    kind: r.kind,
    source: uploaded ? ("upload" as const) : ("external" as const),
    restricted: !viewable,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    isImage: viewable && uploaded && isImageMimeType(r.mimeType),
    fileUrl: viewable && uploaded ? `/api/attachments/${r.id}/file` : null,
    externalUrl: viewable && !uploaded ? safeExternalUrl(r.externalUrl) : null,
    uploadedByName: r.uploadedByName,
    createdAt: r.createdAt,
  };
}

/**
 * Foto yang dihapus tidak boleh tersisa sebagai rujukan di hasil kerja WO (checklist menghitung ID foto):
 * ID-nya dibuang dari submission dalam transaksi yang sama. WO dikunci supaya tidak bentrok dengan simpan hasil.
 */
async function stripDeletedPhotoFromSubmission(c: Context<AuthedEnv>, tx: DbOrTx, workOrderId: string, attachmentId: string): Promise<void> {
  const [wo] = await tx
    .select({ id: workOrders.id, submission: workOrders.submission })
    .from(workOrders)
    .where(eq(workOrders.id, workOrderId))
    .for("update");
  if (!wo?.submission) return;
  const cleaned = stripIdFromSubmission(wo.submission, attachmentId);
  if (cleaned === wo.submission) return;
  await tx.update(workOrders).set({ submission: cleaned as Record<string, unknown> }).where(eq(workOrders.id, workOrderId));
  await audit(c, tx, {
    action: "work_order.submission_photo_removed",
    entityType: "work_order",
    entityId: workOrderId,
    before: { attachmentId },
  });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const attachmentRoutes = new Hono<AuthedEnv>()
  /** Batas upload untuk ditampilkan & dicek lebih dulu di browser. */
  .get("/limits", (c) => c.json({ maxBytes: MAX_BYTES, maxMb: env.MAX_UPLOAD_MB, mimeTypes: Object.keys(UPLOAD_FILE_TYPES) }))

  .get("/", v("query", ListQuery), async (c) => {
    const { ownerType, ownerId } = c.req.valid("query");
    const user = c.get("user");
    assertCanAccess(user, ownerType);
    await assertOwnerInScope(user, ownerType, ownerId);
    const rows = await db
      .select({ ...getTableColumns(attachments), uploadedByName: userTable.name })
      .from(attachments)
      .leftJoin(userTable, eq(userTable.id, attachments.uploadedBy))
      .where(and(eq(attachments.ownerType, ownerType), eq(attachments.ownerId, ownerId)))
      .orderBy(asc(attachments.createdAt), asc(attachments.id));
    return c.json(rows.map((r) => toPublic(r, canViewContent(user, r.ownerType, r.kind))));
  })

  .post(
    "/",
    // multipart/form-data tidak memicu preflight CORS: tolak kiriman dari origin lain
    csrf({ origin: webOrigins }),
    requireRole(...ANY_UPLOAD_ROLE),
    // Batas ukuran SEBELUM idempotent(): sidik jari isi membaca seluruh body
    bodyLimit({ maxSize: MAX_BYTES + MULTIPART_OVERHEAD, onError: (c) => c.json({ error: TOO_LARGE }, 413) }),
    // Unggahan yang diulang PWA (Idempotency-Key sama) mengembalikan lampiran pertama, tanpa file ganda
    idempotent(),
    v("form", UploadForm),
    async (c) => {
      const { ownerType, ownerId, kind, file } = c.req.valid("form");
      const user = c.get("user");
      assertCanAccess(user, ownerType);
      await assertOwnerInScope(user, ownerType, ownerId, true);
      if (file.size === 0) throw new HTTPException(400, { message: "File kosong" });
      if (file.size > MAX_BYTES) throw new HTTPException(413, { message: TOO_LARGE });

      const data = new Uint8Array(await file.arrayBuffer());
      const type = detectFileType(data);
      if (!type) throw new HTTPException(415, { message: `Jenis file tidak didukung. Gunakan ${uploadTypesLabel()}.` });
      // Cek awal supaya file tidak ditulis untuk pemilik yang tidak ada; dicek ulang dengan kunci di transaksi
      await assertOwnerExists(ownerType, ownerId);

      const stored = await storage.put(data, { ext: type.ext, contentType: type.mime });
      try {
        const row = await db.transaction(async (tx) => {
          await assertOwnerExists(ownerType, ownerId, tx);
          const [created] = await tx
            .insert(attachments)
            .values({ ownerType, ownerId, kind, storageKey: stored.key, mimeType: type.mime, sizeBytes: stored.size, uploadedBy: user.id })
            .returning();
          await audit(c, tx, { action: "attachment.create", entityType: "attachment", entityId: created!.id, after: created });
          return created!;
        });
        return c.json(toPublic({ ...row, uploadedByName: user.name }, canViewContent(user, ownerType, kind)), 201);
      } catch (e) {
        // Jangan tinggalkan file tanpa baris database
        await storage.delete(stored.key).catch(() => undefined);
        throw e;
      }
    },
  )

  .get("/:id/file", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db.select().from(attachments).where(eq(attachments.id, id));
    if (!row) throw new HTTPException(404, { message: "Lampiran tidak ditemukan" });
    const user = c.get("user");
    assertCanAccess(user, row.ownerType);
    await assertOwnerInScope(user, row.ownerType, row.ownerId);
    if (!canViewContent(user, row.ownerType, row.kind)) {
      throw new HTTPException(403, { message: "Lampiran ini berisi data pribadi dan hanya bisa dibuka admin" });
    }
    if (!row.storageKey) {
      throw new HTTPException(404, { message: "Lampiran ini berupa link eksternal; buka lewat link-nya" });
    }

    const file = await storage.stream(row.storageKey);
    if (!file) throw new HTTPException(404, { message: "File lampiran tidak ditemukan di penyimpanan" });

    const mime = isUploadMimeType(row.mimeType) ? row.mimeType : "application/octet-stream";
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Content-Length": String(file.size),
      "Content-Disposition": `${mime === "application/octet-stream" ? "attachment" : "inline"}; filename="${attachmentFileName(row)}"`,
      "X-Content-Type-Options": "nosniff",
      // File tidak pernah ditimpa (nama acak), jadi aman di-cache, tapi hanya di browser pengguna.
      // Data pribadi (KTP) tidak disimpan di cache supaya tidak terbuka bagi pengguna lain di PC bersama.
      "Cache-Control": restrictedKindRoles(row.kind) ? "private, no-store" : "private, max-age=86400",
    };
    if (isImageMimeType(mime)) headers["Content-Security-Policy"] = IMAGE_CSP;

    if (c.req.method === "HEAD") {
      await file.body.cancel();
      return c.body(null, 200, headers);
    }
    return c.body(file.body, 200, headers);
  })

  .delete("/:id", requireRole(...ATTACHMENT_DELETE_ROLES), v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const before = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(attachments).where(eq(attachments.id, id)).for("update");
      if (!row) throw new HTTPException(404, { message: "Lampiran tidak ditemukan" });
      assertCanAccess(c.get("user"), row.ownerType);
      await tx.delete(attachments).where(eq(attachments.id, id));
      await audit(c, tx, { action: "attachment.delete", entityType: "attachment", entityId: id, before: row });
      if (row.ownerType === "work_order") await stripDeletedPhotoFromSubmission(c, tx, row.ownerId, id);
      return row;
    });
    // File dihapus setelah commit: bila gagal, yang tersisa hanya file yatim (bukan baris tanpa file)
    if (before.storageKey) await deleteStoredFiles([before.storageKey]);
    return c.body(null, 204);
  });
