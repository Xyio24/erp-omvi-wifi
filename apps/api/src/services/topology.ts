/**
 * Pembuatan simpul topologi (RK & ODP) yang dipakai ulang route /api/topology dan validasi work order
 * bangun RK/ODP: kode dibuat dari aturan sheet lama (packages/core/topology), port 1..8 dibuat otomatis,
 * dan perubahan dicatat di audit log pada transaksi pemanggil.
 */
import { buildOdpCode, buildRkCode, ODP_PORT_COUNT, RK_PORT_COUNT } from "@omvi/core";
import { and, areas, eq, odpPorts, odps, ponPorts, rkPorts, rks, type DbOrTx } from "@omvi/db";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { audit } from "../lib/audit";
import type { AuthedEnv } from "../types";

type NewRk = typeof rks.$inferInsert;
type NewOdp = typeof odps.$inferInsert;

/** Isian RK baru; kode & id dibuat server. outputPowerDbm = redaman output port 1..8 (index 0 = port 1). */
export type RkNodeInput = Omit<NewRk, "id" | "code" | "createdAt" | "updatedAt"> & { outputPowerDbm?: readonly (number | null)[] };
export type OdpNodeInput = Omit<NewOdp, "id" | "code" | "rkPortId" | "createdAt" | "updatedAt"> & {
  rkId: string;
  rkPort: number;
  outputPowerDbm?: readonly (number | null)[];
};

/** Lempar 400 dengan pesan dari aturan core (mis. nomor RK di luar 1..2). */
function rule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

/** Buat RK beserta 8 port-nya. Area dikunci supaya dua pembuatan bersamaan tidak berebut nomor RK. */
export async function createRkNode(c: Context<AuthedEnv>, tx: DbOrTx, input: RkNodeInput) {
  const { outputPowerDbm, ...fields } = input;
  const [area] = await tx
    .select({ shortCode: areas.shortCode, ponCode: ponPorts.code })
    .from(areas)
    .leftJoin(ponPorts, eq(ponPorts.id, areas.ponPortId))
    .where(eq(areas.id, fields.areaId))
    .for("update", { of: areas });
  if (!area) throw new HTTPException(404, { message: "Area tidak ditemukan" });
  if (!area.ponCode) throw new HTTPException(400, { message: "Area belum dihubungkan ke PON port OLT" });
  const code = rule(() => buildRkCode(area.shortCode, area.ponCode!, fields.rkNo));

  const [created] = await tx.insert(rks).values({ ...fields, code }).returning();
  const ports = await tx
    .insert(rkPorts)
    .values(Array.from({ length: RK_PORT_COUNT }, (_, i) => ({ rkId: created!.id, portNo: i + 1, outputPowerDbm: outputPowerDbm?.[i] ?? null })))
    .returning();
  await audit(c, tx, { action: "rk.create", entityType: "rk", entityId: created!.id, after: created });
  return { rk: created!, ports };
}

/** Buat ODP di port RK tertentu beserta 8 port-nya. */
export async function createOdpNode(c: Context<AuthedEnv>, tx: DbOrTx, input: OdpNodeInput) {
  const { rkId, rkPort, outputPowerDbm, ...fields } = input;
  const [rk] = await tx.select({ code: rks.code }).from(rks).where(eq(rks.id, rkId)).for("update");
  if (!rk) throw new HTTPException(404, { message: "RK tidak ditemukan" });
  const [port] = await tx
    .select({ id: rkPorts.id })
    .from(rkPorts)
    .where(and(eq(rkPorts.rkId, rkId), eq(rkPorts.portNo, rkPort)));
  if (!port) throw new HTTPException(400, { message: `Port RK ${rkPort} tidak ada` });
  const code = rule(() => buildOdpCode(rk.code, rkPort));

  const [created] = await tx.insert(odps).values({ ...fields, rkPortId: port.id, code }).returning();
  const ports = await tx
    .insert(odpPorts)
    .values(Array.from({ length: ODP_PORT_COUNT }, (_, i) => ({ odpId: created!.id, portNo: i + 1, outputPowerDbm: outputPowerDbm?.[i] ?? null })))
    .returning();
  await audit(c, tx, { action: "odp.create", entityType: "odp", entityId: created!.id, after: created });
  return { odp: created!, ports };
}
