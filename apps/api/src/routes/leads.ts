/**
 * Lead & sales (pengganti sheet "F. Pem Baru" / Form AE) + cek coverage ODP.
 *
 * Hak akses (aturan murni di @omvi/core/leads):
 *  - admin (owner & super admin selalu lolos): semua lead
 *  - sales: hanya lead miliknya (closingByStaffId = data pegawai dirinya); boleh mengubah &
 *    membatalkan selama status masih "Baru"
 * Status "converted" hanya diset lewat POST /:id/convert (admin): pelanggan + layanan "Menunggu
 * pasang" + WO PSB dibuat dalam satu transaksi. Bila WO PSB itu dibatalkan, lead kembali
 * "Dijadwalkan" dan bisa dikonversi ulang (memakai data pelanggan yang sama).
 */
import {
  assertLeadTransition,
  BUSINESS_TIMEZONE,
  DEFAULT_COVERAGE_SETTINGS,
  defaultLeadSource,
  isInIndonesia,
  isLeadStatus,
  LEAD_SOURCES,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  leadAccess,
  leadScopeForRoles,
  LeadTransitionError,
  normalizeMsisdn,
  selectableLeadSources,
  type LatLng,
  type LeadScope,
  type LeadSource,
  type LeadStatus,
} from "@omvi/core";
import { and, count, desc, eq, gte, ilike, inArray, like, lte, or, sql, type DbOrTx, type SQL } from "@omvi/db";
import { auditLogs, leads, packages, staff, workOrders } from "@omvi/db/schema";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { deleteStoredFiles, removeOwnerAttachments } from "../lib/attachments";
import { audit } from "../lib/audit";
import { findNearestOdps } from "../lib/odp-queries";
import { latLngSchema, uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import { convertLeadToPsb, ConvertLeadInput } from "../services/lead-conversion";
import type { AuthedEnv } from "../types";
import { getSettingOrDefault } from "./settings";

/** Jumlah kartu per kolom di tampilan papan (kanban). */
export const BOARD_LIMIT = 50;

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

/** Teks opsional dari form: "" -> null, dengan batas panjang. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `maksimal ${max} karakter`)
    .transform((s) => (s === "" ? null : s))
    .nullish();

/** Nomor WhatsApp disimpan ternormalisasi (62812...). */
const phoneInput = z
  .string()
  .trim()
  .max(30)
  .transform((s, ctx) => {
    if (s === "") return null;
    const msisdn = normalizeMsisdn(s);
    if (!msisdn) {
      ctx.addIssue({ code: "custom", message: "Nomor WhatsApp tidak valid (contoh: 0812-0000-0001)" });
      return z.NEVER;
    }
    return msisdn;
  })
  .nullish();

const LeadFields = z.object({
  name: z.string().trim().min(1, "Nama wajib diisi").max(120, "maksimal 120 karakter"),
  phone: phoneInput,
  address: optText(500),
  location: latLngSchema.refine(isInIndonesia, "Koordinat berada di luar Indonesia (cek urutan lat/lng)").nullish(),
  locationRaw: optText(200),
  packageId: z.uuid("ID paket tidak valid").nullish(),
  packageInterest: optText(100),
  requestedInstallDate: z.iso.date("Format tanggal YYYY-MM-DD").nullish(),
  cashbackInfo: optText(200),
  notes: optText(2000),
  source: z.enum(LEAD_SOURCES).optional(),
  closingByStaffId: z.uuid("ID pegawai tidak valid").nullish(),
  closingByLabel: optText(60),
});
type LeadInput = z.infer<typeof LeadFields>;
type LeadPatchInput = Partial<LeadInput>;

const StatusInput = z.object({ status: z.enum(LEAD_STATUSES), note: optText(500) });

/** "new,scheduled" -> ["new", "scheduled"] */
const csvEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values)).min(1).optional());

const filterFields = {
  status: csvEnum(LEAD_STATUSES),
  source: csvEnum(LEAD_SOURCES),
  closingByStaffId: z.uuid("ID pegawai tidak valid").optional(),
  /** Rentang tanggal (YYYY-MM-DD, zona WIB) untuk tanggal masuk atau rencana pasang. */
  from: z.iso.date("Format tanggal YYYY-MM-DD").optional(),
  to: z.iso.date("Format tanggal YYYY-MM-DD").optional(),
  dateField: z.enum(["submitted", "install"]).default("submitted"),
  q: z.string().trim().max(100).optional(),
};
const dateOrder = <T extends { from?: string; to?: string }>(f: T) => !f.from || !f.to || f.from <= f.to;
const dateOrderError = { message: "Tanggal awal harus sebelum atau sama dengan tanggal akhir", path: ["to"] };

const FilterQuery = z.object(filterFields).refine(dateOrder, dateOrderError);
const ListQuery = z
  .object({
    ...filterFields,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine(dateOrder, dateOrderError);
type LeadFilter = z.infer<typeof FilterQuery>;

// ---------------------------------------------------------------------------
// Akses & query
// ---------------------------------------------------------------------------

interface Actor {
  scope: LeadScope;
  staffId: string | null;
}

function actorOf(c: Context<AuthedEnv>): Actor {
  const user = c.get("user");
  const scope = leadScopeForRoles(user.roles);
  if (!scope) throw new HTTPException(403, { message: "Anda tidak punya akses untuk aksi ini" });
  if (scope === "own" && !user.staffId) throw new HTTPException(403, { message: "Akun ini belum terhubung ke data pegawai" });
  return { scope, staffId: user.staffId };
}

const leadColumns = {
  id: leads.id,
  source: leads.source,
  status: leads.status,
  name: leads.name,
  phone: leads.phone,
  address: leads.address,
  location: leads.location,
  locationRaw: leads.locationRaw,
  packageId: leads.packageId,
  packageName: packages.name,
  packageInterest: leads.packageInterest,
  requestedInstallDate: leads.requestedInstallDate,
  cashbackInfo: leads.cashbackInfo,
  notes: leads.notes,
  closingByStaffId: leads.closingByStaffId,
  closingByName: staff.name,
  closingByLabel: leads.closingByLabel,
  convertedCustomerId: leads.convertedCustomerId,
  submittedAt: leads.submittedAt,
  createdAt: leads.createdAt,
  updatedAt: leads.updatedAt,
};

function selectLeads(tx: DbOrTx = db) {
  return tx
    .select(leadColumns)
    .from(leads)
    .leftJoin(packages, eq(packages.id, leads.packageId))
    .leftJoin(staff, eq(staff.id, leads.closingByStaffId));
}

type LeadRow = Awaited<ReturnType<typeof selectLeads>>[number];

function toDto(row: LeadRow, actor: Actor) {
  return { ...row, access: leadAccess(actor.scope, actor.staffId, row) };
}

async function getLeadRow(tx: DbOrTx, id: string): Promise<LeadRow> {
  const [row] = await selectLeads(tx).where(eq(leads.id, id));
  if (!row) throw new HTTPException(404, { message: "Lead tidak ditemukan" });
  return row;
}

/** Lead milik orang lain dianggap tidak ada (404) supaya keberadaannya tidak bocor ke sales lain. */
async function loadVisibleLead(tx: DbOrTx, id: string, actor: Actor): Promise<LeadRow> {
  const row = await getLeadRow(tx, id);
  if (!leadAccess(actor.scope, actor.staffId, row).view) throw new HTTPException(404, { message: "Lead tidak ditemukan" });
  return row;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Kondisi filter (tanpa status) + pembatasan sales ke lead miliknya. */
function filterConditions(f: LeadFilter, actor: Actor): SQL[] {
  const conds: SQL[] = [];
  if (actor.scope === "own") conds.push(eq(leads.closingByStaffId, actor.staffId!));
  else if (f.closingByStaffId) conds.push(eq(leads.closingByStaffId, f.closingByStaffId));
  if (f.source) conds.push(inArray(leads.source, f.source));
  if (f.dateField === "install") {
    if (f.from) conds.push(gte(leads.requestedInstallDate, f.from));
    if (f.to) conds.push(lte(leads.requestedInstallDate, f.to));
  } else {
    // Tanggal lokal WIB: [from 00:00, to + 1 hari 00:00)
    if (f.from) conds.push(sql`${leads.submittedAt} >= (${f.from}::date)::timestamp at time zone ${BUSINESS_TIMEZONE}`);
    if (f.to) conds.push(sql`${leads.submittedAt} < (${f.to}::date + 1)::timestamp at time zone ${BUSINESS_TIMEZONE}`);
  }
  if (f.q) {
    const pattern = `%${escapeLike(f.q)}%`;
    const text = [ilike(leads.name, pattern), ilike(leads.address, pattern), ilike(leads.notes, pattern)];
    // Nomor disimpan 62812...: "0812-0000" juga dicari sebagai "62812 0000"
    const digits = f.q.replace(/\D/g, "");
    const phones =
      digits.length >= 4
        ? [digits, ...(digits.startsWith("0") ? [`62${digits.slice(1)}`] : [])].map((d) => like(leads.phone, `%${d}%`))
        : [];
    conds.push(or(...text, ...phones)!);
  }
  return conds;
}

async function statusCounts(where: SQL | undefined): Promise<Record<LeadStatus, number>> {
  const rows = await db.select({ status: leads.status, n: count() }).from(leads).where(where).groupBy(leads.status);
  const counts = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
  for (const r of rows) if (isLeadStatus(r.status)) counts[r.status] = r.n;
  return counts;
}

// ---------------------------------------------------------------------------
// Validasi isian lead (create/update)
// ---------------------------------------------------------------------------

type LeadValues = Partial<typeof leads.$inferInsert>;

async function leadValues(tx: DbOrTx, input: LeadPatchInput, actor: Actor, mode: "create" | "update"): Promise<LeadValues> {
  const { source, closingByStaffId, closingByLabel, ...fields } = input;
  const values: LeadValues = { ...fields };

  if (source !== undefined) {
    if (!selectableLeadSources(actor.scope).includes(source)) {
      throw new HTTPException(400, { message: "Sumber lead ini tidak bisa dipilih dari akun Anda" });
    }
    values.source = source;
  } else if (mode === "create") {
    values.source = defaultLeadSource(actor.scope);
  }

  if (actor.scope === "own") {
    // Sales selalu tercatat sebagai closing lead yang diinputnya
    if ((closingByStaffId && closingByStaffId !== actor.staffId) || closingByLabel) {
      throw new HTTPException(403, { message: "Sales hanya bisa menginput lead atas namanya sendiri" });
    }
    if (mode === "create") values.closingByStaffId = actor.staffId;
  } else {
    if (closingByStaffId) {
      const [s] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, closingByStaffId));
      if (!s) throw new HTTPException(400, { message: "Pegawai closing tidak ditemukan" });
    }
    if (closingByStaffId !== undefined) values.closingByStaffId = closingByStaffId;
    if (closingByLabel !== undefined) values.closingByLabel = closingByLabel;
  }

  if (fields.packageId) {
    const [p] = await tx.select({ id: packages.id }).from(packages).where(eq(packages.id, fields.packageId));
    if (!p) throw new HTTPException(400, { message: "Paket tidak ditemukan" });
  }
  return values;
}

// ---------------------------------------------------------------------------
// Cek coverage
// ---------------------------------------------------------------------------

/**
 * ODP aktif dengan port kosong dalam radius pengaturan "coverage", urut jarak.
 * Bila tidak ada, nearestOutside berisi ODP berport kosong terdekat di luar radius (sebagai info).
 */
export async function checkCoverage(point: LatLng) {
  const { maxDistanceM, maxResults } = await getSettingOrDefault("coverage", DEFAULT_COVERAGE_SETTINGS);
  const candidates = await findNearestOdps(db, { point, limit: maxResults, maxDistanceM });
  const nearestOutside = candidates.length ? null : ((await findNearestOdps(db, { point, limit: 1 }))[0] ?? null);
  return { point, covered: candidates.length > 0, maxDistanceM, maxResults, candidates, nearestOutside };
}

// ---------------------------------------------------------------------------
// Riwayat (dari audit log)
// ---------------------------------------------------------------------------

const HISTORY_FIELDS = [
  "name",
  "phone",
  "address",
  "location",
  "locationRaw",
  "packageId",
  "packageInterest",
  "requestedInstallDate",
  "cashbackInfo",
  "notes",
  "source",
  "closingByStaffId",
  "closingByLabel",
] as const;

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function historyEntry(log: { id: number; at: Date; actor: string | null; action: string; before: unknown; after: unknown }) {
  const before = asRecord(log.before);
  const after = asRecord(log.after);
  const base = { id: log.id, at: log.at, actor: log.actor };
  switch (log.action) {
    case "lead.create":
      return { ...base, kind: "create" as const };
    case "lead.update":
      return {
        ...base,
        kind: "update" as const,
        fields: HISTORY_FIELDS.filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)),
      };
    case "lead.status":
      return {
        ...base,
        kind: "status" as const,
        fromStatus: isLeadStatus(before.status) ? before.status : null,
        toStatus: isLeadStatus(after.status) ? after.status : null,
        note: typeof after.note === "string" ? after.note : null,
      };
    default:
      return { ...base, kind: "other" as const, action: log.action };
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const staleUpdate = () => new HTTPException(409, { message: "Lead baru saja diubah pengguna lain, muat ulang lalu coba lagi" });

export const leadRoutes = new Hono<AuthedEnv>()
  .use("*", requireRole("admin", "sales"))
  .get("/", v("query", ListQuery), async (c) => {
    const actor = actorOf(c);
    const f = c.req.valid("query");
    const base = filterConditions(f, actor);
    const where = and(...base, f.status ? inArray(leads.status, f.status) : undefined);
    const [items, totals, counts] = await Promise.all([
      selectLeads()
        .where(where)
        .orderBy(desc(leads.submittedAt), desc(leads.id))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ total: count() }).from(leads).where(where),
      statusCounts(and(...base)),
    ]);
    return c.json({
      items: items.map((r) => toDto(r, actor)),
      total: totals[0]?.total ?? 0,
      page: f.page,
      pageSize: f.pageSize,
      counts,
    });
  })
  /** Papan kanban: kolom per status (maks. BOARD_LIMIT kartu terbaru per kolom) + total per status. */
  .get("/board", v("query", FilterQuery), async (c) => {
    const actor = actorOf(c);
    const f = c.req.valid("query");
    const base = filterConditions(f, actor);
    const statuses = f.status ?? [...LEAD_STATUSES];
    const [counts, columns] = await Promise.all([
      statusCounts(and(...base)),
      Promise.all(
        statuses.map(async (status) => {
          const rows = await selectLeads()
            .where(and(...base, eq(leads.status, status)))
            .orderBy(desc(leads.submittedAt), desc(leads.id))
            .limit(BOARD_LIMIT);
          return { status, items: rows.map((r) => toDto(r, actor)) };
        }),
      ),
    ]);
    return c.json({ limit: BOARD_LIMIT, columns: columns.map((col) => ({ ...col, total: counts[col.status] })) });
  })
  .post("/coverage", v("json", latLngSchema), async (c) => c.json(await checkCoverage(c.req.valid("json"))))
  .get("/:id", v("param", uuidParam), async (c) => {
    const actor = actorOf(c);
    const row = await loadVisibleLead(db, c.req.valid("param").id, actor);
    const linked = await db
      .select({ id: workOrders.id, code: workOrders.code, type: workOrders.type, status: workOrders.status, scheduledDate: workOrders.scheduledDate, createdAt: workOrders.createdAt })
      .from(workOrders)
      .where(eq(workOrders.leadId, row.id))
      .orderBy(desc(workOrders.createdAt));
    return c.json({ ...toDto(row, actor), workOrders: linked, canConvert: actor.scope === "all" && (row.status === "new" || row.status === "scheduled") });
  })
  .get("/:id/history", v("param", uuidParam), async (c) => {
    const actor = actorOf(c);
    const { id } = c.req.valid("param");
    await loadVisibleLead(db, id, actor);
    const logs = await db
      .select({
        id: auditLogs.id,
        at: auditLogs.at,
        actor: auditLogs.actorLabel,
        action: auditLogs.action,
        before: auditLogs.before,
        after: auditLogs.after,
      })
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, "lead"), eq(auditLogs.entityId, id)))
      .orderBy(desc(auditLogs.at), desc(auditLogs.id));
    return c.json(logs.map(historyEntry));
  })
  .post("/", v("json", LeadFields), async (c) => {
    const actor = actorOf(c);
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const values = await leadValues(tx, input, actor, "create");
      const [created] = await tx
        .insert(leads)
        .values({ ...values, name: input.name, source: values.source as LeadSource, status: "new" })
        .returning({ id: leads.id });
      const full = await getLeadRow(tx, created!.id);
      await audit(c, tx, { action: "lead.create", entityType: "lead", entityId: full.id, after: full });
      return full;
    });
    const coverage = row.location ? await checkCoverage(row.location) : null;
    return c.json({ ...toDto(row, actor), coverage }, 201);
  })
  .patch("/:id", v("param", uuidParam), v("json", LeadFields.partial()), async (c) => {
    const actor = actorOf(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const before = await loadVisibleLead(tx, id, actor);
      if (!leadAccess(actor.scope, actor.staffId, before).edit) {
        if (actor.scope === "own") {
          throw new HTTPException(403, { message: "Lead yang sudah diproses admin tidak bisa diubah sales" });
        }
        throw new HTTPException(409, {
          message: `Lead berstatus "${LEAD_STATUS_LABELS[before.status]}" sudah final dan tidak bisa diubah`,
        });
      }
      const values = await leadValues(tx, input, actor, "update");
      if (Object.keys(values).length === 0) return before;
      const updated = await tx
        .update(leads)
        .set(values)
        .where(and(eq(leads.id, id), eq(leads.status, before.status)))
        .returning({ id: leads.id });
      if (!updated.length) throw staleUpdate();
      const after = await getLeadRow(tx, id);
      await audit(c, tx, { action: "lead.update", entityType: "lead", entityId: id, before, after });
      return after;
    });
    const coverage = row.location ? await checkCoverage(row.location) : null;
    return c.json({ ...toDto(row, actor), coverage });
  })
  .post("/:id/status", v("param", uuidParam), v("json", StatusInput), async (c) => {
    const actor = actorOf(c);
    const { id } = c.req.valid("param");
    const { status, note } = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const before = await loadVisibleLead(tx, id, actor);
      try {
        assertLeadTransition(before.status, status, "manual");
      } catch (e) {
        if (e instanceof LeadTransitionError) throw new HTTPException(400, { message: e.message });
        throw e;
      }
      if (!leadAccess(actor.scope, actor.staffId, before).transitions.includes(status)) {
        throw new HTTPException(403, {
          message:
            actor.scope === "own"
              ? "Sales hanya bisa membatalkan lead miliknya yang masih Baru; jadwal & penolakan diproses admin"
              : "Anda tidak punya akses untuk mengubah status lead ini",
        });
      }
      const updated = await tx
        .update(leads)
        .set({ status })
        .where(and(eq(leads.id, id), eq(leads.status, before.status)))
        .returning({ id: leads.id });
      if (!updated.length) throw staleUpdate();
      await audit(c, tx, {
        action: "lead.status",
        entityType: "lead",
        entityId: id,
        before: { status: before.status },
        after: { status, note: note ?? null },
      });
      return getLeadRow(tx, id);
    });
    return c.json(toDto(row, actor));
  })
  /**
   * Konversi lead -> pelanggan + layanan "Menunggu pasang" + WO PSB (ditugaskan & dikirim ke grup
   * teknisi). Satu transaksi: port sudah terpakai, paket nonaktif, atau teknisi tidak valid = batal semua.
   */
  .post("/:id/convert", requireRole("admin"), v("param", uuidParam), v("json", ConvertLeadInput), async (c) => {
    const actor = actorOf(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const result = await db.transaction(async (tx) => {
      await loadVisibleLead(tx, id, actor);
      return convertLeadToPsb(c, tx, id, input);
    });
    const row = await getLeadRow(db, id);
    return c.json(
      {
        lead: toDto(row, actor),
        customer: { id: result.customer.id, code: result.customer.code, name: result.customer.name },
        subscription: { id: result.subscription.id, status: result.subscription.status, pppoeUsername: result.subscription.pppoeUsername },
        workOrder: { id: result.workOrder.id, code: result.workOrder.code, status: result.workOrder.status },
        dispatch: result.dispatch,
        warnings: result.warnings,
      },
      201,
    );
  })
  .delete("/:id", requireRole("admin"), v("param", uuidParam), async (c) => {
    const actor = actorOf(c);
    const { id } = c.req.valid("param");
    const fileKeys = await db.transaction(async (tx) => {
      const before = await loadVisibleLead(tx, id, actor);
      if (!leadAccess(actor.scope, actor.staffId, before).delete) {
        throw new HTTPException(409, {
          message: `Lead berstatus "${LEAD_STATUS_LABELS[before.status]}" disimpan sebagai riwayat dan tidak bisa dihapus`,
        });
      }
      const [wo] = await tx.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.leadId, id)).limit(1);
      if (wo) throw new HTTPException(409, { message: "Lead sudah terhubung ke work order dan tidak bisa dihapus" });
      await tx.delete(leads).where(eq(leads.id, id));
      await audit(c, tx, { action: "lead.delete", entityType: "lead", entityId: id, before });
      // Foto rumah/KTP calon pelanggan ikut dihapus supaya tidak jadi lampiran yatim
      return removeOwnerAttachments(c, tx, "lead", id);
    });
    await deleteStoredFiles(fileKeys);
    return c.body(null, 204);
  });
