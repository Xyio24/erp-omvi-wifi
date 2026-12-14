/**
 * Topologi FTTH: OLT -> PON (1 PON = 1 area) -> splitter 1:2 -> RK (1..2, 1:8) -> ODP (1:8) -> pelanggan.
 * Kode RK/ODP dibuat otomatis dari aturan sheet lama (packages/core/topology).
 */
import {
  buildAreaPortCode,
  buildOdpCode,
  buildRkCode,
  formatPonCode,
  MAX_CUSTOMERS_PER_PON,
  normalizeAreaShortCode,
  ODP_PORT_COUNT,
  RK_PORT_COUNT,
} from "@omvi/core";
import { and, areas, asc, eq, odpPorts, odps, olts, ponPorts, rkPorts, rks, sql } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { deleteStoredFiles, removeOwnerAttachments } from "../lib/attachments";
import { audit } from "../lib/audit";
import { createSecretBox, isSet } from "../lib/secrets";
import { latLngSchema, optionalText, uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const canEditTopology = requireRole("admin", "noc");

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

/** undefined = tidak diubah, null/"" = dihapus, string = diganti. */
const secretInput = z.string().nullish();
function secretPatch(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  return v === null || v === "" ? null : box.encrypt(v);
}

const OltInput = z.object({
  name: z.string().trim().min(1).max(60),
  vendor: z.string().trim().min(1).default("ZTE"),
  model: z.string().trim().min(1).default("C320"),
  mgmtHost: optionalText,
  snmpVersion: z.enum(["2c", "3"]).default("2c"),
  snmpCommunity: secretInput,
  cliProtocol: z.enum(["telnet", "ssh"]).default("telnet"),
  cliPort: z.number().int().min(1).max(65535).nullish(),
  cliUsername: optionalText,
  cliPassword: secretInput,
  location: latLngSchema.nullish(),
  notes: optionalText,
});

const PonPortsInput = z.object({
  shelf: z.number().int().min(0).max(9),
  slot: z.number().int().min(0).max(30),
  ports: z.array(z.number().int().min(1).max(16)).min(1).max(16),
});

const AreaInput = z.object({
  name: z.string().trim().min(1).max(80),
  shortCode: z.string().transform((s, ctx) => {
    try {
      return normalizeAreaShortCode(s);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: (e as Error).message });
      return z.NEVER;
    }
  }),
  ponPortId: z.uuid().nullish(),
  openedAt: z.iso.date().nullish(),
  notes: optionalText,
});

const nodeFields = {
  status: z.enum(["planned", "active", "inactive"]).default("active"),
  location: latLngSchema.nullish(),
  locationRaw: optionalText,
  placement: optionalText,
  distanceM: z.number().min(0).nullish(),
  cableType: optionalText,
  cableUsedM: z.number().min(0).nullish(),
  inputPowerDbm: z.number().min(-50).max(10).nullish(),
  builtAt: z.iso.date().nullish(),
  picStaffId: z.uuid().nullish(),
  notes: optionalText,
};
const RkInput = z.object({ areaId: z.uuid(), rkNo: z.number().int().min(1).max(2), ...nodeFields });
const RkPatch = z.object(nodeFields).partial();
const OdpInput = z.object({
  rkId: z.uuid(),
  rkPort: z.number().int().min(1).max(RK_PORT_COUNT),
  parentOdpId: z.uuid().nullish(),
  cableNote: optionalText,
  ...nodeFields,
});
const OdpPatch = z.object({ ...nodeFields, cableNote: optionalText, parentOdpId: z.uuid().nullish() }).partial();
const PortPowerInput = z.object({ outputPowerDbm: z.number().min(-50).max(10).nullable() });

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

type OltRow = typeof olts.$inferSelect;
function oltPublic({ snmpCommunityEnc, cliPasswordEnc, ...rest }: OltRow) {
  return { ...rest, hasSnmpCommunity: isSet(snmpCommunityEnc), hasCliPassword: isSet(cliPasswordEnc) };
}

/** Lempar 400 dengan pesan dari aturan core (mis. nomor RK di luar 1..2). */
function rule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

const LATLNG = (col: string) =>
  sql.raw(`case when ${col} is null then null else json_build_object('lat', ST_Y(${col}), 'lng', ST_X(${col})) end`);

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const topologyRoutes = new Hono<AuthedEnv>()
  // ----- OLT & PON -----
  .get("/olts", async (c) => {
    const rows = await db.select().from(olts).orderBy(asc(olts.name));
    const pons = await db.select().from(ponPorts).orderBy(asc(ponPorts.shelf), asc(ponPorts.slot), asc(ponPorts.port));
    return c.json(rows.map((o) => ({ ...oltPublic(o), ponPorts: pons.filter((p) => p.oltId === o.id) })));
  })
  .post("/olts", canEditTopology, v("json", OltInput), async (c) => {
    const { snmpCommunity, cliPassword, ...input } = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(olts)
        .values({ ...input, snmpCommunityEnc: secretPatch(snmpCommunity), cliPasswordEnc: secretPatch(cliPassword) })
        .returning();
      await audit(c, tx, { action: "olt.create", entityType: "olt", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(oltPublic(row), 201);
  })
  .patch("/olts/:id", canEditTopology, v("param", uuidParam), v("json", OltInput.partial()), async (c) => {
    const { id } = c.req.valid("param");
    const { snmpCommunity, cliPassword, ...input } = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(olts).where(eq(olts.id, id));
      if (!before) throw new HTTPException(404, { message: "OLT tidak ditemukan" });
      const [updated] = await tx
        .update(olts)
        .set({ ...input, snmpCommunityEnc: secretPatch(snmpCommunity), cliPasswordEnc: secretPatch(cliPassword) })
        .where(eq(olts.id, id))
        .returning();
      await audit(c, tx, { action: "olt.update", entityType: "olt", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(oltPublic(row));
  })
  .post("/olts/:id/pon-ports", canEditTopology, v("param", uuidParam), v("json", PonPortsInput), async (c) => {
    const { id } = c.req.valid("param");
    const { shelf, slot, ports } = c.req.valid("json");
    const rows = await db.transaction(async (tx) => {
      const created = await tx
        .insert(ponPorts)
        .values(ports.map((port) => ({ oltId: id, shelf, slot, port, code: formatPonCode({ shelf, slot, port }) })))
        .onConflictDoNothing()
        .returning();
      await audit(c, tx, { action: "pon_port.create", entityType: "olt", entityId: id, after: created.map((p) => p.code) });
      return created;
    });
    return c.json(rows, 201);
  })

  // ----- Area -----
  .get("/areas", async (c) => {
    const { rows } = await db.execute(sql`
      select a.id, a.name, a.short_code as "shortCode", a.pon_port_id as "ponPortId", a.opened_at as "openedAt", a.notes,
             p.code as "ponCode", o.name as "oltName",
             case when p.code is null then null else a.short_code || ' ' || p.code end as "portCode",
             (select count(*)::int from rks r where r.area_id = a.id) as "rkCount",
             (select count(*)::int from odps d join rk_ports rp on rp.id = d.rk_port_id join rks r on r.id = rp.rk_id
               where r.area_id = a.id) as "odpCount",
             (select count(*)::int from subscriptions s join odp_ports op on op.id = s.odp_port_id
               join odps d on d.id = op.odp_id join rk_ports rp on rp.id = d.rk_port_id join rks r on r.id = rp.rk_id
               where r.area_id = a.id and s.status <> 'terminated') as "customerCount",
             ${MAX_CUSTOMERS_PER_PON}::int as "capacity",
             a.coverage is not null as "hasCoverage"
      from areas a
      left join pon_ports p on p.id = a.pon_port_id
      left join olts o on o.id = p.olt_id
      order by a.name`);
    return c.json(rows);
  })
  .post("/areas", canEditTopology, v("json", AreaInput), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(areas).values(input).returning();
      await audit(c, tx, { action: "area.create", entityType: "area", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })
  .patch("/areas/:id", canEditTopology, v("param", uuidParam), v("json", AreaInput.partial()), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(areas).where(eq(areas.id, id));
      if (!before) throw new HTTPException(404, { message: "Area tidak ditemukan" });
      const identityChanged =
        (input.shortCode !== undefined && input.shortCode !== before.shortCode) ||
        (input.ponPortId !== undefined && input.ponPortId !== before.ponPortId);
      if (identityChanged) {
        const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(rks).where(eq(rks.areaId, id))) as [{ n: number }];
        if (n > 0) {
          throw new HTTPException(409, {
            message: "Singkatan/PON area tidak bisa diubah karena sudah ada RK (kode RK/ODP & ID pelanggan bergantung padanya)",
          });
        }
      }
      const [updated] = await tx.update(areas).set(input).where(eq(areas.id, id)).returning();
      await audit(c, tx, { action: "area.update", entityType: "area", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })
  /** Pohon lengkap area: RK -> port RK -> ODP -> port ODP -> pelanggan. */
  .get("/areas/:id/tree", v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [area] = await db
      .select({ id: areas.id, name: areas.name, shortCode: areas.shortCode, ponCode: ponPorts.code })
      .from(areas)
      .leftJoin(ponPorts, eq(ponPorts.id, areas.ponPortId))
      .where(eq(areas.id, id));
    if (!area) throw new HTTPException(404, { message: "Area tidak ditemukan" });

    const { rows } = await db.execute<{ rks: unknown }>(sql`
      select coalesce(json_agg(t.rk order by t.rk_no), '[]'::json) as rks from (
        select r.rk_no, json_build_object(
          'id', r.id, 'rkNo', r.rk_no, 'code', r.code, 'status', r.status, 'location', ${LATLNG("r.location")},
          'placement', r.placement, 'inputPowerDbm', r.input_power_dbm, 'builtAt', r.built_at,
          'locationRaw', r.location_raw, 'distanceM', r.distance_m, 'cableType', r.cable_type,
          'cableUsedM', r.cable_used_m, 'notes', r.notes,
          'ports', (select json_agg(json_build_object(
              'id', rp.id, 'portNo', rp.port_no, 'outputPowerDbm', rp.output_power_dbm,
              'odp', (select json_build_object(
                  'id', d.id, 'code', d.code, 'status', d.status, 'location', ${LATLNG("d.location")},
                  'placement', d.placement, 'inputPowerDbm', d.input_power_dbm, 'parentOdpId', d.parent_odp_id,
                  'builtAt', d.built_at, 'locationRaw', d.location_raw, 'distanceM', d.distance_m,
                  'cableType', d.cable_type, 'cableUsedM', d.cable_used_m, 'cableNote', d.cable_note, 'notes', d.notes,
                  'ports', (select json_agg(json_build_object(
                      'id', op.id, 'portNo', op.port_no, 'outputPowerDbm', op.output_power_dbm,
                      'subscription', (select json_build_object(
                          'id', s.id, 'status', s.status, 'isFasum', s.is_fasum,
                          'customerId', cu.id, 'customerCode', cu.code, 'customerName', cu.name)
                        from subscriptions s join customers cu on cu.id = s.customer_id
                        where s.odp_port_id = op.id and s.status <> 'terminated' limit 1)
                    ) order by op.port_no) from odp_ports op where op.odp_id = d.id)
                ) from odps d where d.rk_port_id = rp.id)
            ) order by rp.port_no) from rk_ports rp where rp.rk_id = r.id)
        ) as rk
        from rks r where r.area_id = ${id}
      ) t`);
    return c.json({
      ...area,
      portCode: area.ponCode ? buildAreaPortCode(area.shortCode, area.ponCode) : null,
      rks: rows[0]?.rks ?? [],
    });
  })

  // ----- RK -----
  .post("/rks", canEditTopology, v("json", RkInput), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [area] = await tx
        .select({ shortCode: areas.shortCode, ponCode: ponPorts.code })
        .from(areas)
        .leftJoin(ponPorts, eq(ponPorts.id, areas.ponPortId))
        .where(eq(areas.id, input.areaId));
      if (!area) throw new HTTPException(404, { message: "Area tidak ditemukan" });
      if (!area.ponCode) throw new HTTPException(400, { message: "Area belum dihubungkan ke PON port OLT" });
      const code = rule(() => buildRkCode(area.shortCode, area.ponCode!, input.rkNo));

      const [created] = await tx.insert(rks).values({ ...input, code }).returning();
      await tx
        .insert(rkPorts)
        .values(Array.from({ length: RK_PORT_COUNT }, (_, i) => ({ rkId: created!.id, portNo: i + 1 })));
      await audit(c, tx, { action: "rk.create", entityType: "rk", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })
  .patch("/rks/:id", canEditTopology, v("param", uuidParam), v("json", RkPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(rks).where(eq(rks.id, id));
      if (!before) throw new HTTPException(404, { message: "RK tidak ditemukan" });
      const [updated] = await tx.update(rks).set(input).where(eq(rks.id, id)).returning();
      await audit(c, tx, { action: "rk.update", entityType: "rk", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })
  .delete("/rks/:id", requireRole("admin"), v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const fileKeys = await db.transaction(async (tx) => {
      const [before] = await tx.delete(rks).where(eq(rks.id, id)).returning();
      if (!before) throw new HTTPException(404, { message: "RK tidak ditemukan" });
      await audit(c, tx, { action: "rk.delete", entityType: "rk", entityId: id, before });
      // Foto RK (termasuk link hasil migrasi) ikut dihapus supaya tidak jadi lampiran yatim
      return removeOwnerAttachments(c, tx, "rk", id);
    });
    await deleteStoredFiles(fileKeys);
    return c.body(null, 204);
  })

  // ----- ODP -----
  .post("/odps", canEditTopology, v("json", OdpInput), async (c) => {
    const { rkId, rkPort, ...input } = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [rk] = await tx.select({ code: rks.code }).from(rks).where(eq(rks.id, rkId));
      if (!rk) throw new HTTPException(404, { message: "RK tidak ditemukan" });
      const [port] = await tx
        .select({ id: rkPorts.id })
        .from(rkPorts)
        .where(and(eq(rkPorts.rkId, rkId), eq(rkPorts.portNo, rkPort)));
      if (!port) throw new HTTPException(400, { message: `Port RK ${rkPort} tidak ada` });
      const code = rule(() => buildOdpCode(rk.code, rkPort));

      const [created] = await tx.insert(odps).values({ ...input, rkPortId: port.id, code }).returning();
      await tx
        .insert(odpPorts)
        .values(Array.from({ length: ODP_PORT_COUNT }, (_, i) => ({ odpId: created!.id, portNo: i + 1 })));
      await audit(c, tx, { action: "odp.create", entityType: "odp", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })
  .patch("/odps/:id", canEditTopology, v("param", uuidParam), v("json", OdpPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(odps).where(eq(odps.id, id));
      if (!before) throw new HTTPException(404, { message: "ODP tidak ditemukan" });
      const [updated] = await tx.update(odps).set(input).where(eq(odps.id, id)).returning();
      await audit(c, tx, { action: "odp.update", entityType: "odp", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })
  .delete("/odps/:id", requireRole("admin"), v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const fileKeys = await db.transaction(async (tx) => {
      const [before] = await tx.delete(odps).where(eq(odps.id, id)).returning();
      if (!before) throw new HTTPException(404, { message: "ODP tidak ditemukan" });
      await audit(c, tx, { action: "odp.delete", entityType: "odp", entityId: id, before });
      // Foto ODP (termasuk link hasil migrasi) ikut dihapus supaya tidak jadi lampiran yatim
      return removeOwnerAttachments(c, tx, "odp", id);
    });
    await deleteStoredFiles(fileKeys);
    return c.body(null, 204);
  })
  /** ODP yang masih punya port kosong (untuk form PSB). */
  .get("/odps/available", v("query", z.object({ areaId: z.uuid().optional() })), async (c) => {
    const { areaId } = c.req.valid("query");
    const { rows } = await db.execute(sql`
      select d.id, d.code, r.id as "rkId", r.code as "rkCode", r.area_id as "areaId",
             count(s.id)::int as "usedCount",
             coalesce(json_agg(op.port_no order by op.port_no) filter (where s.id is null), '[]'::json) as "freePorts"
      from odps d
      join rk_ports rp on rp.id = d.rk_port_id
      join rks r on r.id = rp.rk_id
      join odp_ports op on op.odp_id = d.id
      left join subscriptions s on s.odp_port_id = op.id and s.status <> 'terminated'
      where d.status = 'active' ${areaId ? sql`and r.area_id = ${areaId}` : sql``}
      group by d.id, r.id
      having count(s.id) < count(op.id)
      order by d.code`);
    return c.json(rows);
  })
  /** ODP terdekat dari sebuah titik (mis. rumah calon pelanggan), urut jarak. */
  .get(
    "/odps/nearest",
    v(
      "query",
      z.object({
        lat: z.coerce.number().min(-90).max(90),
        lng: z.coerce.number().min(-180).max(180),
        limit: z.coerce.number().int().min(1).max(20).default(5),
        onlyFree: z.enum(["0", "1"]).default("1"),
      }),
    ),
    async (c) => {
      const { lat, lng, limit, onlyFree } = c.req.valid("query");
      const point = sql`ST_SetSRID(ST_MakePoint(${lng}::float8, ${lat}::float8), 4326)`;
      const { rows } = await db.execute(sql`
        select * from (
          select d.id, d.code, ${LATLNG("d.location")} as location,
                 round(ST_Distance(d.location::geography, ${point}::geography))::int as "distanceM",
                 (select count(*)::int from odp_ports op
                   where op.odp_id = d.id and not exists (
                     select 1 from subscriptions s where s.odp_port_id = op.id and s.status <> 'terminated')) as "freeCount"
          from odps d
          where d.location is not null and d.status = 'active'
          order by d.location <-> ${point}
          limit 50
        ) x
        ${onlyFree === "1" ? sql`where x."freeCount" > 0` : sql``}
        order by x."distanceM"
        limit ${limit}`);
      return c.json(rows);
    },
  )

  // ----- Redaman per port -----
  .patch("/rk-ports/:id", canEditTopology, v("param", uuidParam), v("json", PortPowerInput), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db.update(rkPorts).set(c.req.valid("json")).where(eq(rkPorts.id, id)).returning();
    if (!row) throw new HTTPException(404, { message: "Port RK tidak ditemukan" });
    return c.json(row);
  })
  .patch("/odp-ports/:id", canEditTopology, v("param", uuidParam), v("json", PortPowerInput), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db.update(odpPorts).set(c.req.valid("json")).where(eq(odpPorts.id, id)).returning();
    if (!row) throw new HTTPException(404, { message: "Port ODP tidak ditemukan" });
    return c.json(row);
  });
