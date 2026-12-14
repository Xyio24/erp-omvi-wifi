/**
 * Jalur kabel di peta (cable_segments): daftar sebagai GeoJSON FeatureCollection, tambah, ubah, hapus.
 * Panjang dihitung server dengan PostGIS ST_Length(geography) bila tidak diisi manual; ujung kabel bisa
 * dikaitkan ke OLT/RK/ODP (from/to). Gambar & ubah: admin/noc; baca: semua pegawai yang login
 * (sama dengan layer kabel di /api/map/features).
 */
import {
  CABLE_EDIT_ROLES,
  CABLE_MAX_POINTS,
  CABLE_MIN_POINTS,
  CABLE_NODE_TYPES,
  validateCablePath,
  type CableNodeType,
  type GeoLineString,
} from "@omvi/core";
import { cableSegments, eq, sql, type DbOrTx, type SQL } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";

const canEditCables = requireRole(...CABLE_EDIT_ROLES);

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const PathInput = z
  .object({
    type: z.literal("LineString", "Jalur kabel harus berupa LineString"),
    coordinates: z
      .array(z.tuple([z.number(), z.number()], "Titik harus berupa [lng, lat]"))
      .min(CABLE_MIN_POINTS, `Jalur kabel minimal ${CABLE_MIN_POINTS} titik`)
      .max(CABLE_MAX_POINTS, `Jalur kabel maksimal ${CABLE_MAX_POINTS} titik`),
  })
  .superRefine((g, ctx) => {
    const msg = validateCablePath(g.coordinates);
    if (msg) ctx.addIssue({ code: "custom", message: msg, path: ["coordinates"] });
  })
  .transform((g): GeoLineString => ({ type: "LineString", coordinates: g.coordinates }));

/** Ujung kabel: OLT/RK/ODP yang sudah terdaftar (null = tidak dikaitkan). */
const NodeRef = z.object({ type: z.enum(CABLE_NODE_TYPES), id: z.uuid("ID titik tidak valid") }).nullish();
type NodeRefInput = z.infer<typeof NodeRef>;

/** Teks opsional berbatas panjang; "" -> null. */
const limitedText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} maksimal ${max} karakter`)
    .transform((s) => (s === "" ? null : s))
    .nullish();

const cableFields = {
  name: limitedText(120, "Nama"),
  cableType: limitedText(60, "Tipe kabel"),
  coreCount: z.number().int("Jumlah core harus bilangan bulat").min(1, "Jumlah core minimal 1").max(864, "Jumlah core maksimal 864").nullish(),
  /** Panjang aktual (m) bila diukur di lapangan; kosong/null = dihitung otomatis dari jalur di peta. */
  lengthM: z.number().min(0, "Panjang tidak boleh negatif").max(1_000_000, "Panjang maksimal 1.000 km").nullish(),
  from: NodeRef,
  to: NodeRef,
  notes: limitedText(2000, "Catatan"),
};
const CableInput = z.object({ path: PathInput, ...cableFields });
const CablePatch = z.object({ path: PathInput.optional(), ...cableFields });

// ---------------------------------------------------------------------------
// SQL bantu (nama kolom hanya dari kode, tidak pernah dari input pengguna)
// ---------------------------------------------------------------------------

/** Panjang jalur di permukaan bumi (meter, dibulatkan 0.1 m). */
const GEO_LENGTH = (geom: SQL) => sql`round(ST_Length((${geom})::geography)::numeric, 1)::float8`;
const geoJsonGeom = (path: GeoLineString) => sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(path)}::text), 4326)`;

/** Label titik ujung: nama OLT atau kode RK/ODP (null bila node sudah dihapus). */
const nodeLabel = (typeCol: string, idCol: string) =>
  sql.raw(`case ${typeCol}
      when 'olt' then (select o.name from olts o where o.id = ${idCol})
      when 'rk' then (select r.code from rks r where r.id = ${idCol})
      when 'odp' then (select d.code from odps d where d.id = ${idCol})
    end`);

/** RK pencatu titik ujung: RK itu sendiri, atau RK dari ODP (ODP terusan: RK dari ODP induknya). */
const nodeRk = (typeCol: string, idCol: string) =>
  sql.raw(`case ${typeCol}
      when 'rk' then (select r.id from rks r where r.id = ${idCol})
      when 'odp' then (select coalesce(rp.rk_id, prp.rk_id) from odps d
        left join rk_ports rp on rp.id = d.rk_port_id
        left join odps pd on pd.id = d.parent_odp_id
        left join rk_ports prp on prp.id = pd.rk_port_id
        where d.id = ${idCol})
    end`);

/** Satu kabel sebagai GeoJSON Feature (properti kind = "cable", sama dengan layer peta). */
const FEATURE_SQL = sql`json_build_object(
  'type', 'Feature',
  'geometry', ST_AsGeoJSON(cs.path)::json,
  'properties', json_build_object(
    'kind', 'cable', 'id', cs.id, 'name', cs.name, 'cableType', cs.cable_type, 'coreCount', cs.core_count,
    'lengthM', cs.length_m, 'pathLengthM', ${GEO_LENGTH(sql`cs.path`)},
    'lengthAuto', (cs.length_m is null or cs.length_m = ${GEO_LENGTH(sql`cs.path`)}),
    'fromType', cs.from_type, 'fromId', cs.from_id, 'fromLabel', ${nodeLabel("cs.from_type", "cs.from_id")},
    'toType', cs.to_type, 'toId', cs.to_id, 'toLabel', ${nodeLabel("cs.to_type", "cs.to_id")},
    'notes', cs.notes, 'createdAt', cs.created_at, 'updatedAt', cs.updated_at))`;

async function getCableFeature(tx: DbOrTx, id: string): Promise<unknown> {
  const { rows } = await tx.execute<{ f: unknown }>(sql`select ${FEATURE_SQL} as f from cable_segments cs where cs.id = ${id}`);
  return rows[0]?.f ?? null;
}

async function geoLength(tx: DbOrTx, path: GeoLineString): Promise<number> {
  const { rows } = await tx.execute<{ m: number }>(sql`select ${GEO_LENGTH(geoJsonGeom(path))} as m`);
  return Number(rows[0]!.m);
}

const NODE_NAMES: Record<CableNodeType, string> = { olt: "OLT", rk: "RK", odp: "ODP" };

/** Pastikan node ujung kabel ada; pesan 400 menyebut ujung yang salah. */
async function assertNodeExists(tx: DbOrTx, ref: NonNullable<NodeRefInput>, end: "awal" | "akhir"): Promise<void> {
  const table = sql.raw({ olt: "olts", rk: "rks", odp: "odps" }[ref.type]);
  const { rows } = await tx.execute(sql`select 1 from ${table} where id = ${ref.id}`);
  if (!rows.length) throw new HTTPException(400, { message: `${NODE_NAMES[ref.type]} ujung ${end} kabel tidak ditemukan` });
}

async function assertNodeRefs(tx: DbOrTx, from: NodeRefInput, to: NodeRefInput): Promise<void> {
  if (from) await assertNodeExists(tx, from, "awal");
  if (to) await assertNodeExists(tx, to, "akhir");
  if (from && to && from.type === to.type && from.id === to.id) {
    throw new HTTPException(400, { message: "Ujung awal dan akhir kabel tidak boleh titik yang sama" });
  }
}

/** Kolom from/to dari input (undefined = tidak diubah, null = dilepas). */
function refColumns(prefix: "from" | "to", ref: NodeRefInput) {
  if (ref === undefined) return {};
  return prefix === "from" ? { fromType: ref?.type ?? null, fromId: ref?.id ?? null } : { toType: ref?.type ?? null, toId: ref?.id ?? null };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const cableRoutes = new Hono<AuthedEnv>()
  .get("/", async (c) => {
    const { rows } = await db.execute<{ fc: unknown }>(sql`
      select json_build_object('type', 'FeatureCollection',
        'features', coalesce(json_agg(${FEATURE_SQL} order by cs.created_at, cs.id), '[]'::json)) as fc
      from cable_segments cs`);
    return c.json(rows[0]?.fc ?? { type: "FeatureCollection", features: [] });
  })
  /**
   * Total panjang kabel per area & per RK. Kabel dikaitkan ke RK lewat ujung akhirnya (lalu ujung awal):
   * RK itu sendiri atau RK pencatu ODP. Kabel tanpa RK masuk ke area yang cakupannya memuat titik tengah jalur.
   * Panjang = panjang manual bila diisi, selain itu panjang jalur di peta.
   */
  .get("/summary", async (c) => {
    const { rows } = await db.execute<{ areas: unknown; rks: unknown; unassigned: unknown }>(sql`
      with c1 as (
        select cs.id, coalesce(cs.length_m, ST_Length(cs.path::geography)) as len, cs.path,
               coalesce(${nodeRk("cs.to_type", "cs.to_id")}, ${nodeRk("cs.from_type", "cs.from_id")}) as rk_id
        from cable_segments cs
      ), c2 as (
        select c1.id, c1.len, c1.rk_id,
               coalesce(r.area_id, (select a.id from areas a
                 where a.coverage is not null and ST_Intersects(a.coverage, ST_LineInterpolatePoint(c1.path, 0.5))
                 order by a.name limit 1)) as area_id
        from c1 left join rks r on r.id = c1.rk_id
      )
      select
        (select coalesce(json_agg(json_build_object('areaId', x.area_id, 'count', x.n, 'totalM', x.total) order by x.area_id), '[]'::json)
           from (select area_id, count(*)::int as n, round(sum(len)::numeric, 1)::float8 as total from c2
                 where area_id is not null group by area_id) x) as areas,
        (select coalesce(json_agg(json_build_object('rkId', x.rk_id, 'count', x.n, 'totalM', x.total) order by x.rk_id), '[]'::json)
           from (select rk_id, count(*)::int as n, round(sum(len)::numeric, 1)::float8 as total from c2
                 where rk_id is not null group by rk_id) x) as rks,
        (select json_build_object('count', count(*)::int, 'totalM', coalesce(round(sum(len)::numeric, 1)::float8, 0))
           from c2 where area_id is null) as unassigned`);
    const r = rows[0]!;
    return c.json({ areas: r.areas, rks: r.rks, unassigned: r.unassigned });
  })
  .get("/:id", v("param", uuidParam), async (c) => {
    const feature = await getCableFeature(db, c.req.valid("param").id);
    if (!feature) throw new HTTPException(404, { message: "Jalur kabel tidak ditemukan" });
    return c.json(feature);
  })
  .post("/", canEditCables, v("json", CableInput), async (c) => {
    const { path, from, to, lengthM, ...input } = c.req.valid("json");
    const feature = await db.transaction(async (tx) => {
      await assertNodeRefs(tx, from, to);
      const [created] = await tx
        .insert(cableSegments)
        .values({
          ...input,
          path,
          lengthM: lengthM ?? (await geoLength(tx, path)),
          ...refColumns("from", from),
          ...refColumns("to", to),
        })
        .returning();
      await audit(c, tx, { action: "cable.create", entityType: "cable", entityId: created!.id, after: created });
      return getCableFeature(tx, created!.id);
    });
    return c.json(feature, 201);
  })
  .patch("/:id", canEditCables, v("param", uuidParam), v("json", CablePatch), async (c) => {
    const { id } = c.req.valid("param");
    const { path, from, to, lengthM, ...input } = c.req.valid("json");
    const feature = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(cableSegments).where(eq(cableSegments.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Jalur kabel tidak ditemukan" });

      // Ujung yang tidak dikirim tetap; cek keberadaan hanya untuk ujung yang diubah, cek "sama" untuk hasil akhirnya
      const nextFrom = from !== undefined ? from : before.fromType && before.fromId ? { type: before.fromType as CableNodeType, id: before.fromId } : null;
      const nextTo = to !== undefined ? to : before.toType && before.toId ? { type: before.toType as CableNodeType, id: before.toId } : null;
      if (from) await assertNodeExists(tx, from, "awal");
      if (to) await assertNodeExists(tx, to, "akhir");
      if (nextFrom && nextTo && nextFrom.type === nextTo.type && nextFrom.id === nextTo.id) {
        throw new HTTPException(400, { message: "Ujung awal dan akhir kabel tidak boleh titik yang sama" });
      }

      // Panjang: null = kembali dihitung otomatis; jalur berubah tanpa panjang baru = ikut dihitung ulang
      // bila sebelumnya otomatis (panjang manual dari lapangan dipertahankan).
      let nextLength: number | undefined = lengthM ?? undefined;
      if (lengthM === null) {
        nextLength = await geoLength(tx, path ?? before.path);
      } else if (lengthM === undefined && path) {
        const { rows } = await tx.execute<{ auto: boolean }>(
          sql`select (cs.length_m is null or cs.length_m = ${GEO_LENGTH(sql`cs.path`)}) as auto from cable_segments cs where cs.id = ${id}`,
        );
        if (rows[0]?.auto) nextLength = await geoLength(tx, path);
      }

      const [updated] = await tx
        .update(cableSegments)
        .set({
          ...input,
          ...(path ? { path } : {}),
          ...(nextLength !== undefined ? { lengthM: nextLength } : {}),
          ...refColumns("from", from),
          ...refColumns("to", to),
        })
        .where(eq(cableSegments.id, id))
        .returning();
      await audit(c, tx, { action: "cable.update", entityType: "cable", entityId: id, before, after: updated });
      return getCableFeature(tx, id);
    });
    return c.json(feature);
  })
  .delete("/:id", canEditCables, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.delete(cableSegments).where(eq(cableSegments.id, id)).returning();
      if (!before) throw new HTTPException(404, { message: "Jalur kabel tidak ditemukan" });
      await audit(c, tx, { action: "cable.delete", entityType: "cable", entityId: id, before });
    });
    return c.body(null, 204);
  });
