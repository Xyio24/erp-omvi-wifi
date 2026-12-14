/**
 * Aset ONT (pengganti tab "Bank", "ONT" & "Input ONT" di workbook STOCK BARANG):
 * model ONT + counter kode aset, perangkat per GPON SN, QC, status, dan kredensial superadmin.
 *
 * Hak akses (owner & super_admin selalu boleh):
 * - Baca model & perangkat: admin, noc. Kelola (daftar, QC, ubah status): admin.
 * - "Lihat kredensial" superadmin: owner, super_admin, noc; setiap pembukaan dicatat di audit log
 *   (aksi onu_device.reveal). Kredensial tidak pernah ikut di daftar/detail (cukup hasSuperadminCredentials).
 */
import {
  allowedOnuTransitions,
  escapeLikePattern,
  GPON_SN_HINT,
  MAX_BULK_ONU,
  normalizeAssetPrefix,
  ONU_STATUSES,
  parseBulkOnuInput,
  parseGponSn,
  type OnuStatus,
} from "@omvi/core";
import { and, asc, count, desc, eq, inArray, ne, sql, type SQL } from "@omvi/db";
import { customers, onuDevices, ontModels, packages, staff, subscriptions } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { isSet } from "../lib/secrets";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import {
  auditHistory,
  changeOnuStatus,
  decryptOnuCredentials,
  encryptCredential,
  installOnu,
  registerOnuDevices,
  type OnuDeviceRow,
} from "../services/inventory";
import type { AuthedEnv, StaffRole } from "../types";

/** Role yang boleh melihat model & aset ONT. */
export const ONU_READ_ROLES: readonly StaffRole[] = ["admin", "noc"];
const canRead = requireRole(...ONU_READ_ROLES);
const canManage = requireRole("admin");
/** Owner & super admin selalu lolos; selain itu hanya NOC (admin sengaja tidak). */
const canReveal = requireRole("noc");

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === "" ? null : s))
    .nullish();

const prefixInput = z.string().transform((s, ctx) => {
  try {
    return normalizeAssetPrefix(s);
  } catch (e) {
    ctx.addIssue({ code: "custom", message: (e as Error).message });
    return z.NEVER;
  }
});

const snInput = z
  .string()
  .max(64)
  .transform((s, ctx) => {
    const sn = parseGponSn(s);
    if (!sn) {
      ctx.addIssue({ code: "custom", message: GPON_SN_HINT });
      return z.NEVER;
    }
    return sn;
  });

/** Kredensial superadmin: undefined = tidak diubah, null/"" = dihapus. */
const credentialInput = z.string().max(64, "Maksimal 64 karakter").nullish();

const OntModelInput = z.object({
  name: z.string().trim().min(1, "Nama model wajib diisi").max(80),
  prefix: prefixInput,
  brand: optText(40),
  category: optText(60),
  /** Template config ONU di OLT; kosong = template bawaan. */
  provisioningTemplate: optText(20_000),
  /** Nomor terakhir yang sudah terpakai (lanjutan dari sheet lama). Hanya boleh naik. */
  lastNumber: z.number().int().min(0).max(999_999).optional(),
});

const OnuCreate = z.object({
  modelId: z.uuid("Model ONT wajib dipilih"),
  gponSn: snInput,
  superadminUser: credentialInput,
  superadminPassword: credentialInput,
  receivedAt: z.iso.date().nullish(),
  notes: optText(1000),
});

const OnuBulkCreate = z.object({
  modelId: z.uuid("Model ONT wajib dipilih"),
  /** Satu SN per baris; kolom opsional username & password superadmin (tab / titik koma). */
  text: z.string().max(50_000),
  /** Kredensial bawaan untuk baris yang tidak menyebut kredensial sendiri. */
  superadminUser: credentialInput,
  superadminPassword: credentialInput,
  receivedAt: z.iso.date().nullish(),
  notes: optText(1000),
  /** true = hanya cek (tidak menyimpan). */
  preview: z.boolean().default(false),
});

const OnuPatch = z
  .object({
    gponSn: snInput,
    superadminUser: credentialInput,
    superadminPassword: credentialInput,
    receivedAt: z.iso.date().nullish(),
    notes: optText(1000),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, "Tidak ada perubahan");

const QcInput = z.object({
  staffId: z.uuid("Pegawai QC wajib dipilih"),
  /** Hasil singkat, mis. "OK", "Reset pabrik". */
  label: optText(40),
  note: optText(1000),
});

const StatusInput = z.object({
  status: z.enum(ONU_STATUSES),
  /** Wajib saat dipasang ke layanan pelanggan. */
  subscriptionId: z.uuid().nullish(),
  note: optText(500),
  /** QC sekaligus (mis. ONT tarikan kembali ke stok). */
  qc: QcInput.nullish(),
});

const ListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(ONU_STATUSES).optional(),
  modelId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/** Data ONT untuk klien: kolom terenkripsi dibuang, diganti tanda sudah diisi. */
function onuPublic({ superadminUserEnc, superadminPassEnc, ...rest }: OnuDeviceRow) {
  return {
    ...rest,
    hasSuperadminUser: isSet(superadminUserEnc),
    hasSuperadminPassword: isSet(superadminPassEnc),
    hasSuperadminCredentials: isSet(superadminUserEnc) || isSet(superadminPassEnc),
  };
}

/** Kolom aman untuk daftar ONT (tanpa …Enc). */
const ONU_LIST_COLUMNS = {
  id: onuDevices.id,
  assetCode: onuDevices.assetCode,
  gponSn: onuDevices.gponSn,
  status: onuDevices.status,
  modelId: onuDevices.modelId,
  modelName: ontModels.name,
  modelPrefix: ontModels.prefix,
  receivedAt: onuDevices.receivedAt,
  issuedAt: onuDevices.issuedAt,
  qcStaffId: onuDevices.qcStaffId,
  qcStaffName: staff.name,
  qcAt: onuDevices.qcAt,
  qcLabel: onuDevices.qcLabel,
  qcNote: onuDevices.qcNote,
  notes: onuDevices.notes,
  createdAt: onuDevices.createdAt,
  updatedAt: onuDevices.updatedAt,
  hasSuperadminCredentials: sql<boolean>`(${onuDevices.superadminUserEnc} is not null or ${onuDevices.superadminPassEnc} is not null)`,
  subscriptionId: subscriptions.id,
  subscriptionStatus: subscriptions.status,
  pppoeUsername: subscriptions.pppoeUsername,
  customerId: customers.id,
  customerCode: customers.code,
  customerName: customers.name,
};

/** Satu layanan per ONT: yang masih hidup dulu, lalu yang terbaru (data lama bisa menunjuk ONT yang sama). */
const SUBSCRIPTION_OF_DEVICE = and(
  eq(subscriptions.onuDeviceId, onuDevices.id),
  sql`${subscriptions.id} = (select s2.id from subscriptions s2 where s2.onu_device_id = ${onuDevices.id}
    order by (s2.status <> 'terminated') desc, s2.created_at desc limit 1)`,
);

async function loadDevice(id: string) {
  const [row] = await db
    .select({ device: onuDevices, modelName: ontModels.name, modelPrefix: ontModels.prefix, qcStaffName: staff.name })
    .from(onuDevices)
    .innerJoin(ontModels, eq(ontModels.id, onuDevices.modelId))
    .leftJoin(staff, eq(staff.id, onuDevices.qcStaffId))
    .where(eq(onuDevices.id, id));
  if (!row) throw new HTTPException(404, { message: "ONT tidak ditemukan" });
  const [sub] = await db
    .select({
      id: subscriptions.id,
      status: subscriptions.status,
      pppoeUsername: subscriptions.pppoeUsername,
      customerId: customers.id,
      customerCode: customers.code,
      customerName: customers.name,
      packageName: packages.name,
    })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .leftJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(eq(subscriptions.onuDeviceId, id))
    .orderBy(sql`(${subscriptions.status} <> 'terminated') desc`, desc(subscriptions.createdAt))
    .limit(1);
  return {
    ...onuPublic(row.device),
    modelName: row.modelName,
    modelPrefix: row.modelPrefix,
    qcStaffName: row.qcStaffName,
    subscription: sub ?? null,
    allowedTransitions: allowedOnuTransitions(row.device.status),
  };
}

async function requireModel(modelId: string) {
  const [model] = await db.select({ id: ontModels.id }).from(ontModels).where(eq(ontModels.id, modelId));
  if (!model) throw new HTTPException(404, { message: "Model ONT tidak ditemukan" });
}

// ---------------------------------------------------------------------------
// Routes: /api/inventory (ont-models, onu-devices)
// ---------------------------------------------------------------------------

export const onuAssetRoutes = new Hono<AuthedEnv>()
  // ----- Model ONT -----
  .get("/ont-models", canRead, async (c) => {
    const rows = await db
      .select({
        model: ontModels,
        deviceCount: sql<number>`(select count(*)::int from onu_devices d where d.model_id = ${ontModels.id})`,
        stockCount: sql<number>`(select count(*)::int from onu_devices d where d.model_id = ${ontModels.id} and d.status = 'stock')`,
        installedCount: sql<number>`(select count(*)::int from onu_devices d where d.model_id = ${ontModels.id} and d.status = 'installed')`,
      })
      .from(ontModels)
      .orderBy(asc(ontModels.name));
    return c.json(rows.map((r) => ({ ...r.model, deviceCount: r.deviceCount, stockCount: r.stockCount, installedCount: r.installedCount })));
  })
  .post("/ont-models", canManage, v("json", OntModelInput), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(ontModels).values(input).returning();
      await audit(c, tx, { action: "ont_model.create", entityType: "ont_model", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })
  .patch("/ont-models/:id", canManage, v("param", uuidParam), v("json", OntModelInput.partial()), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(ontModels).where(eq(ontModels.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Model ONT tidak ditemukan" });
      if (input.prefix !== undefined && input.prefix !== before.prefix) {
        const [used] = await tx.select({ n: count() }).from(onuDevices).where(eq(onuDevices.modelId, id));
        if (used && used.n > 0) {
          throw new HTTPException(409, { message: "Prefix tidak bisa diubah karena sudah ada ONT dengan kode aset model ini" });
        }
      }
      if (input.lastNumber !== undefined && input.lastNumber < before.lastNumber) {
        throw new HTTPException(400, { message: `Nomor terakhir tidak boleh turun (sekarang ${before.lastNumber})` });
      }
      const [updated] = await tx.update(ontModels).set(input).where(eq(ontModels.id, id)).returning();
      await audit(c, tx, { action: "ont_model.update", entityType: "ont_model", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })
  .delete("/ont-models/:id", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.delete(ontModels).where(eq(ontModels.id, id)).returning();
      if (!before) throw new HTTPException(404, { message: "Model ONT tidak ditemukan" });
      await audit(c, tx, { action: "ont_model.delete", entityType: "ont_model", entityId: id, before });
    });
    return c.body(null, 204);
  })

  // ----- Perangkat ONT -----
  .get("/onu-devices", canRead, v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const conds: SQL[] = [];
    if (f.q) {
      const like = `%${escapeLikePattern(f.q.replace(/\s+/g, ""))}%`;
      conds.push(sql`(${onuDevices.gponSn} ilike ${like} or ${onuDevices.assetCode} ilike ${like} or ${customers.code} ilike ${like})`);
    }
    if (f.status) conds.push(eq(onuDevices.status, f.status));
    if (f.modelId) conds.push(eq(onuDevices.modelId, f.modelId));
    const where = conds.length ? and(...conds) : undefined;

    const base = () =>
      db
        .select(ONU_LIST_COLUMNS)
        .from(onuDevices)
        .innerJoin(ontModels, eq(ontModels.id, onuDevices.modelId))
        .leftJoin(staff, eq(staff.id, onuDevices.qcStaffId))
        .leftJoin(subscriptions, SUBSCRIPTION_OF_DEVICE)
        .leftJoin(customers, eq(customers.id, subscriptions.customerId));
    const [[total], rows, statusCounts] = await Promise.all([
      db
        .select({ n: count() })
        .from(onuDevices)
        .leftJoin(subscriptions, SUBSCRIPTION_OF_DEVICE)
        .leftJoin(customers, eq(customers.id, subscriptions.customerId))
        .where(where),
      base()
        .where(where)
        .orderBy(desc(onuDevices.createdAt), asc(onuDevices.assetCode))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ status: onuDevices.status, n: count() }).from(onuDevices).groupBy(onuDevices.status),
    ]);
    return c.json({
      items: rows,
      total: total?.n ?? 0,
      page: f.page,
      pageSize: f.pageSize,
      statusCounts: Object.fromEntries(ONU_STATUSES.map((s) => [s, statusCounts.find((r) => r.status === s)?.n ?? 0])) as Record<OnuStatus, number>,
    });
  })
  /** Layanan hidup yang belum punya ONT (pilihan saat memasang ONT). */
  .get("/onu-devices/subscription-options", canManage, v("query", z.object({ q: z.string().trim().max(100).optional() })), async (c) => {
    const { q } = c.req.valid("query");
    const conds: SQL[] = [ne(subscriptions.status, "terminated"), sql`${subscriptions.onuDeviceId} is null`];
    if (q) {
      const like = `%${escapeLikePattern(q)}%`;
      conds.push(sql`(${customers.code} ilike ${like} or ${customers.name} ilike ${like} or ${subscriptions.pppoeUsername} ilike ${like})`);
    }
    const rows = await db
      .select({
        id: subscriptions.id,
        status: subscriptions.status,
        pppoeUsername: subscriptions.pppoeUsername,
        customerId: customers.id,
        customerCode: customers.code,
        customerName: customers.name,
        packageName: packages.name,
      })
      .from(subscriptions)
      .innerJoin(customers, eq(customers.id, subscriptions.customerId))
      .leftJoin(packages, eq(packages.id, subscriptions.packageId))
      .where(and(...conds))
      .orderBy(asc(customers.code))
      .limit(20);
    return c.json(rows);
  })
  .get("/onu-devices/:id", canRead, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const device = await loadDevice(id);
    return c.json({ ...device, history: await auditHistory(db, "onu_device", id) });
  })
  .post("/onu-devices", canManage, v("json", OnuCreate), async (c) => {
    const { modelId, ...d } = c.req.valid("json");
    await requireModel(modelId);
    const [created] = await db.transaction((tx) => registerOnuDevices(tx, { modelId, devices: [d] }, { c }));
    return c.json(await loadDevice(created!.id), 201);
  })
  /** Daftar massal dari daftar SN yang ditempel. Semua baris harus valid (atomik). */
  .post("/onu-devices/bulk", canManage, v("json", OnuBulkCreate), async (c) => {
    const input = c.req.valid("json");
    await requireModel(input.modelId);
    const parsed = parseBulkOnuInput(input.text);
    const sns = parsed.rows.map((r) => r.gponSn);
    const existing = sns.length
      ? (await db.select({ gponSn: onuDevices.gponSn, assetCode: onuDevices.assetCode }).from(onuDevices).where(inArray(onuDevices.gponSn, sns)))
      : [];
    const existingBySn = new Map(existing.map((e) => [e.gponSn, e.assetCode]));
    const errors = [
      ...parsed.errors,
      ...parsed.rows.flatMap((r) =>
        existingBySn.has(r.gponSn) ? [{ line: r.line, message: `SN ${r.gponSn} sudah terdaftar (${existingBySn.get(r.gponSn)})` }] : [],
      ),
    ].sort((a, b) => a.line - b.line);
    if (!parsed.rows.length && !errors.length) errors.push({ line: 0, message: "Tempel minimal satu SN ONT" });

    const devices = parsed.rows.map((r) => ({
      gponSn: r.gponSn,
      superadminUser: r.superadminUser ?? input.superadminUser ?? null,
      superadminPassword: r.superadminPassword ?? input.superadminPassword ?? null,
      receivedAt: input.receivedAt ?? null,
      notes: input.notes ?? null,
    }));
    if (input.preview || errors.length) {
      return c.json(
        {
          ...(errors.length ? { error: "Daftar SN belum valid" } : {}),
          preview: true,
          max: MAX_BULK_ONU,
          rows: parsed.rows.map((r, i) => ({
            line: r.line,
            gponSn: r.gponSn,
            hasCredentials: Boolean(devices[i]!.superadminUser || devices[i]!.superadminPassword),
            exists: existingBySn.has(r.gponSn),
          })),
          errors,
        },
        errors.length && !input.preview ? 400 : 200,
      );
    }
    const created = await db.transaction((tx) => registerOnuDevices(tx, { modelId: input.modelId, devices }, { c }));
    return c.json({ created: created.map((d) => ({ id: d.id, assetCode: d.assetCode, gponSn: d.gponSn })) }, 201);
  })
  .patch("/onu-devices/:id", canManage, v("param", uuidParam), v("json", OnuPatch), async (c) => {
    const { id } = c.req.valid("param");
    const { superadminUser, superadminPassword, ...input } = c.req.valid("json");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(onuDevices).where(eq(onuDevices.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "ONT tidak ditemukan" });
      const [updated] = await tx
        .update(onuDevices)
        .set({
          ...input,
          superadminUserEnc: encryptCredential(superadminUser),
          superadminPassEnc: encryptCredential(superadminPassword),
        })
        .where(eq(onuDevices.id, id))
        .returning();
      await audit(c, tx, {
        action: "onu_device.update",
        entityType: "onu_device",
        entityId: id,
        before,
        after: {
          ...updated,
          credentialsChanged: superadminUser !== undefined || superadminPassword !== undefined,
        },
      });
    });
    return c.json(await loadDevice(id));
  })
  .post("/onu-devices/:id/qc", canManage, v("param", uuidParam), v("json", QcInput), async (c) => {
    const { id } = c.req.valid("param");
    const qc = c.req.valid("json");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(onuDevices).where(eq(onuDevices.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "ONT tidak ditemukan" });
      if (before.status === "lost") throw new HTTPException(400, { message: "ONT hilang tidak bisa di-QC" });
      await tx
        .update(onuDevices)
        .set({ qcStaffId: qc.staffId, qcAt: new Date(), qcLabel: qc.label ?? null, qcNote: qc.note ?? null })
        .where(eq(onuDevices.id, id));
      await audit(c, tx, {
        action: "onu_device.qc",
        entityType: "onu_device",
        entityId: id,
        before: { qcStaffId: before.qcStaffId, qcLabel: before.qcLabel, qcNote: before.qcNote },
        after: { ...qc, status: before.status },
      });
    });
    return c.json(await loadDevice(id));
  })
  .post("/onu-devices/:id/status", canManage, v("param", uuidParam), v("json", StatusInput), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    await db.transaction(async (tx) => {
      if (input.status === "installed") {
        if (!input.subscriptionId) throw new HTTPException(400, { message: "Pilih layanan pelanggan tempat ONT dipasang" });
        await installOnu(tx, { onuDeviceId: id, subscriptionId: input.subscriptionId, note: input.note }, { c });
      } else {
        await changeOnuStatus(tx, { onuDeviceId: id, status: input.status, note: input.note, qc: input.qc }, { c });
      }
    });
    return c.json(await loadDevice(id));
  })
  /** Buka kredensial superadmin. Selalu dicatat di audit log (tanpa isi kredensialnya). */
  .post("/onu-devices/:id/credentials/reveal", canReveal, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const creds = await db.transaction(async (tx) => {
      const [device] = await tx.select().from(onuDevices).where(eq(onuDevices.id, id));
      if (!device) throw new HTTPException(404, { message: "ONT tidak ditemukan" });
      if (!isSet(device.superadminUserEnc) && !isSet(device.superadminPassEnc)) {
        throw new HTTPException(404, { message: "ONT ini belum punya kredensial superadmin" });
      }
      await audit(c, tx, {
        action: "onu_device.reveal",
        entityType: "onu_device",
        entityId: id,
        after: { assetCode: device.assetCode, gponSn: device.gponSn, fields: ["superadminUser", "superadminPassword"] },
      });
      return decryptOnuCredentials(device);
    });
    c.header("Cache-Control", "no-store");
    return c.json(creds);
  })
  .delete("/onu-devices/:id", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(onuDevices).where(eq(onuDevices.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "ONT tidak ditemukan" });
      const [linked] = await tx.select({ n: count() }).from(subscriptions).where(eq(subscriptions.onuDeviceId, id));
      // ONT yang pernah dipasang (issuedAt terisi) tetap disimpan sebagai riwayat aset
      if (before.status !== "stock" || before.issuedAt || (linked && linked.n > 0)) {
        throw new HTTPException(409, { message: "Hanya ONT berstatus stok yang belum pernah dipasang yang bisa dihapus" });
      }
      await tx.delete(onuDevices).where(eq(onuDevices.id, id));
      await audit(c, tx, { action: "onu_device.delete", entityType: "onu_device", entityId: id, before });
    });
    return c.body(null, 204);
  });
