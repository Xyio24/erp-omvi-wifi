/**
 * Data peta jaringan (GeoJSON) untuk MapLibre: area, OLT, RK, ODP, pelanggan,
 * garis topologi RK->ODP->rumah, dan jalur kabel.
 */
import { Hono } from "hono";
import { CUSTOMER_READ_ROLES } from "@omvi/core";
import { sql, type SQL } from "@omvi/db";
import { z } from "zod";
import { db } from "../db";
import { createTtlCache } from "../lib/ttl-cache";
import { v } from "../lib/validate";
import { hasRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";

export const MAP_LAYERS = ["areas", "olts", "rks", "odps", "customers", "links", "cables"] as const;
type Layer = (typeof MAP_LAYERS)[number];

const LIVE_SUB = sql.raw(`s.status <> 'terminated'`);

const LAYER_SQL: Record<Exclude<Layer, "customers">, SQL> = {
  areas: sql`
    select ST_AsGeoJSON(a.coverage, 6)::json as geometry,
           json_build_object('kind', 'area', 'id', a.id, 'name', a.name, 'shortCode', a.short_code) as properties
    from areas a where a.coverage is not null`,
  olts: sql`
    select ST_AsGeoJSON(o.location, 6)::json, json_build_object('kind', 'olt', 'id', o.id, 'name', o.name, 'model', o.model)
    from olts o where o.location is not null`,
  rks: sql`
    select ST_AsGeoJSON(r.location, 6)::json,
           json_build_object('kind', 'rk', 'id', r.id, 'code', r.code, 'status', r.status, 'areaId', r.area_id,
             'odpCount', (select count(*)::int from odps d join rk_ports rp on rp.id = d.rk_port_id where rp.rk_id = r.id))
    from rks r where r.location is not null`,
  odps: sql`
    select ST_AsGeoJSON(d.location, 6)::json,
           json_build_object('kind', 'odp', 'id', d.id, 'code', d.code, 'status', d.status,
             'usedCount', u.used, 'freeCount', u.total - u.used, 'totalPorts', u.total)
    from odps d
    cross join lateral (
      select count(*)::int as total,
             count(*) filter (where exists (select 1 from subscriptions s where s.odp_port_id = op.id and ${LIVE_SUB}))::int as used
      from odp_ports op where op.odp_id = d.id
    ) u
    where d.location is not null`,
  links: sql`
    select ST_AsGeoJSON(ST_MakeLine(r.location, d.location), 6)::json,
           json_build_object('kind', 'link', 'level', 'rk-odp', 'fromId', r.id, 'toId', d.id)
    from odps d join rk_ports rp on rp.id = d.rk_port_id join rks r on r.id = rp.rk_id
    where r.location is not null and d.location is not null
    union all
    select ST_AsGeoJSON(ST_MakeLine(d.location, cu.location), 6)::json,
           json_build_object('kind', 'link', 'level', 'odp-customer', 'fromId', d.id, 'toId', cu.id)
    from subscriptions s
    join odp_ports op on op.id = s.odp_port_id join odps d on d.id = op.odp_id
    join customers cu on cu.id = s.customer_id
    where ${LIVE_SUB} and d.location is not null and cu.location is not null`,
  cables: sql`
    select ST_AsGeoJSON(cs.path, 6)::json,
           json_build_object('kind', 'cable', 'id', cs.id, 'name', cs.name, 'cableType', cs.cable_type,
             'coreCount', cs.core_count, 'lengthM', cs.length_m)
    from cable_segments cs`,
};

/**
 * Rumah pelanggan (warna = status layanan utama). Identitas (ID, nama, paket, jatuh tempo) hanya untuk
 * role yang boleh membaca data pelanggan (termasuk sales); pengguna tanpa hak baca hanya melihat titik, status & ODP.
 */
function customersLayer(showIdentity: boolean): SQL {
  const ident = (expr: SQL) => (showIdentity ? expr : sql`null`);
  return sql`
    select ST_AsGeoJSON(cu.location, 6)::json,
           json_build_object('kind', 'customer', 'id', cu.id, 'code', ${ident(sql`cu.code`)}, 'name', ${ident(sql`cu.name`)},
             'status', coalesce(s.status::text, 'none'), 'isFasum', coalesce(s.is_fasum, false),
             'nextDueDate', ${ident(sql`s.next_due_date`)}, 'packageName', ${ident(sql`p.name`)}, 'odpCode', d.code, 'odpPort', op.port_no)
    from customers cu
    -- Layanan utama = layanan hidup paling awal (sama dengan daftar & profil pelanggan)
    left join lateral (
      select * from subscriptions s where s.customer_id = cu.id order by (${LIVE_SUB}) desc, s.created_at asc limit 1
    ) s on true
    left join packages p on p.id = s.package_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps d on d.id = op.odp_id
    where cu.location is not null`;
}

const MapQuery = z.object({
  layers: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").map((x) => x.trim()) : [...MAP_LAYERS]))
    .pipe(z.array(z.enum(MAP_LAYERS)).min(1)),
});

/**
 * Peta memuat seluruh jaringan sekaligus (puluhan ribu fitur pada 10.000 pelanggan). Hasil dikirim sebagai teks JSON
 * yang dibangun Postgres (tanpa di-parse lalu di-stringify ulang di Node), dan dipakai ulang beberapa detik karena
 * peta dibuka banyak orang sedangkan data topologi jarang berubah. Koordinat dibulatkan 6 desimal (~10 cm).
 */
const mapCache = createTtlCache<string>(process.env.VITEST ? 0 : 15_000);
const EMPTY_FC = '{"type":"FeatureCollection","features":[]}';

export const mapRoutes = new Hono<AuthedEnv>().get("/features", v("query", MapQuery), async (c) => {
  const { layers } = c.req.valid("query");
  const showIdentity = hasRole(c.get("user"), CUSTOMER_READ_ROLES);
  const body = await mapCache.get(`${[...layers].sort().join(",")}:${showIdentity}`, async () => {
    const union = sql.join(
      layers.map((l) => sql`(${l === "customers" ? customersLayer(showIdentity) : LAYER_SQL[l]})`),
      sql` union all `,
    );
    const { rows } = await db.execute<{ fc: string }>(sql`
      select json_build_object(
        'type', 'FeatureCollection',
        'features', coalesce(json_agg(json_build_object('type', 'Feature', 'geometry', f.geometry, 'properties', f.properties)), '[]'::json)
      )::text as fc
      from (${union}) as f(geometry, properties)`);
    return rows[0]?.fc ?? EMPTY_FC;
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=UTF-8" });
});
