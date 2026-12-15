import { asc, eq, packages } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { patchSchema, uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";

const PackageInput = z.object({
  name: z.string().trim().min(1).max(50),
  speedMbps: z.number().int().positive().max(10_000),
  price: z.number().int().min(0),
  mikrotikProfile: z.string().trim().min(1).max(64),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

export const packageRoutes = new Hono<AuthedEnv>()
  .get("/", async (c) => {
    const rows = await db.select().from(packages).orderBy(asc(packages.sortOrder), asc(packages.speedMbps));
    return c.json(rows);
  })
  .post("/", requireRole("admin"), v("json", PackageInput), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(packages).values(input).returning();
      await audit(c, tx, { action: "package.create", entityType: "package", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })
  .patch("/:id", requireRole("admin"), v("param", uuidParam), v("json", patchSchema(PackageInput)), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(packages).where(eq(packages.id, id));
      if (!before) throw new HTTPException(404, { message: "Paket tidak ditemukan" });
      const [updated] = await tx.update(packages).set(input).where(eq(packages.id, id)).returning();
      await audit(c, tx, { action: "package.update", entityType: "package", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  });
