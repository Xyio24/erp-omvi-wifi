/**
 * Query kapasitas ODP yang dipakai bersama: ODP tersedia (form PSB), ODP terdekat (peta)
 * dan cek coverage lead. Port dihitung terpakai bila ada layanan yang belum berhenti.
 */
import type { LatLng } from "@omvi/core";
import { sql, type DbOrTx } from "@omvi/db";
import { LATLNG, pointSql } from "./geo-sql";

/** Pemakaian port ODP alias `d`: jumlah port, port terpakai, dan nomor port yang masih kosong. */
const PORT_USAGE = sql`
  cross join lateral (
    select count(op.id)::int as total,
           count(s.id)::int as used,
           coalesce(json_agg(op.port_no order by op.port_no) filter (where s.id is null), '[]'::json) as free_ports
    from odp_ports op
    left join subscriptions s on s.odp_port_id = op.id and s.status <> 'terminated'
    where op.odp_id = d.id
  ) u`;

export type AvailableOdp = {
  id: string;
  code: string;
  rkId: string;
  rkCode: string;
  areaId: string;
  usedCount: number;
  freePorts: number[];
};

/** ODP aktif yang masih punya port kosong (untuk form PSB), urut kode. */
export async function listAvailableOdps(db: DbOrTx, opts: { areaId?: string } = {}): Promise<AvailableOdp[]> {
  const { rows } = await db.execute<AvailableOdp>(sql`
    select d.id, d.code, r.id as "rkId", r.code as "rkCode", r.area_id as "areaId",
           u.used as "usedCount", u.free_ports as "freePorts"
    from odps d
    join rk_ports rp on rp.id = d.rk_port_id
    join rks r on r.id = rp.rk_id
    ${PORT_USAGE}
    where d.status = 'active' and u.used < u.total ${opts.areaId ? sql`and r.area_id = ${opts.areaId}` : sql``}
    order by d.code`);
  return rows;
}

export type NearbyOdp = {
  id: string;
  code: string;
  location: LatLng;
  /** Jarak garis lurus (meter, dibulatkan); panjang kabel aktual biasanya lebih jauh. */
  distanceM: number;
  freeCount: number;
  freePorts: number[];
};

export interface NearestOdpOptions {
  point: LatLng;
  limit: number;
  /** Hanya ODP yang masih punya port kosong (bawaan: true). */
  onlyFree?: boolean;
  /** Batas radius dalam meter; tanpa batas bila tidak diisi. */
  maxDistanceM?: number;
}

/** Jumlah kandidat KNN (jarak derajat) yang diurutkan ulang dengan jarak meter. */
const KNN_CANDIDATES = 50;

/** ODP aktif berkoordinat terdekat dari sebuah titik (mis. rumah calon pelanggan), urut jarak. */
export async function findNearestOdps(db: DbOrTx, opts: NearestOdpOptions): Promise<NearbyOdp[]> {
  const point = pointSql(opts.point);
  const withinRadius =
    opts.maxDistanceM === undefined
      ? sql``
      : sql`and ST_DWithin(d.location::geography, ${point}::geography, ${opts.maxDistanceM}::float8)`;
  // Port kosong disaring SEBELUM batas kandidat: bila disaring sesudahnya, kerumunan ODP penuh
  // yang lebih dekat bisa menghabiskan jatah kandidat dan ODP berport kosong di belakangnya hilang.
  const freeOnly = opts.onlyFree === false ? sql`` : sql`and u.used < u.total`;
  // Kandidat diambil lewat indeks GiST (KNN <->), lalu diurutkan ulang dengan jarak meter.
  const { rows } = await db.execute<NearbyOdp>(sql`
    select * from (
      select d.id, d.code, ${LATLNG("d.location")} as location,
             round(ST_Distance(d.location::geography, ${point}::geography))::int as "distanceM",
             (u.total - u.used) as "freeCount", u.free_ports as "freePorts"
      from odps d
      ${PORT_USAGE}
      where d.location is not null and d.status = 'active' ${withinRadius} ${freeOnly}
      order by d.location <-> ${point}
      limit ${Math.max(KNN_CANDIDATES, opts.limit)}
    ) x
    order by x."distanceM", x.code
    limit ${opts.limit}`);
  return rows;
}
