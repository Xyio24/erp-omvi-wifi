/**
 * Kategori kas. Kategori sistem (systemKey terisi) dipakai modul lain lewat kuncinya, jadi tidak
 * bisa diubah, dinonaktifkan, maupun dihapus. Kategori yang sudah dipakai cukup dinonaktifkan.
 */
import { CATEGORY_DIRECTIONS, categoryAllowsManualEntry } from "@omvi/core";
import { asc, count, eq, sql } from "@omvi/db";
import { cashCategories, cashTransactions } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../../db";
import { audit } from "../../lib/audit";
import { uuidParam, v } from "../../lib/validate";
import type { AuthedEnv } from "../../types";
import { canManageFinance, canReadFinance, reqText } from "./shared";

// Skema dasar TANPA default: PATCH memakai .partial() dan default tidak boleh menimpa nilai yang tidak dikirim.
const CategoryBase = z.object({
  name: reqText(60, "Nama kategori wajib diisi"),
  direction: z.enum(CATEGORY_DIRECTIONS, "Arah kategori tidak dikenal"),
  excludeFromPnl: z.boolean(),
  active: z.boolean(),
});
const CategoryCreate = CategoryBase.extend({
  excludeFromPnl: CategoryBase.shape.excludeFromPnl.default(false),
  active: CategoryBase.shape.active.default(true),
});
const CategoryPatch = CategoryBase.partial();

export async function listCategories() {
  const rows = await db
    .select({
      id: cashCategories.id,
      name: cashCategories.name,
      direction: cashCategories.direction,
      system: cashCategories.system,
      systemKey: cashCategories.systemKey,
      excludeFromPnl: cashCategories.excludeFromPnl,
      active: cashCategories.active,
      // Kolom luar ditulis lengkap: query satu tabel merender ${cashCategories.id} sebagai "id" saja, yang di dalam
      // subquery terikat ke t.id sehingga hitungan selalu 0 dan "Hapus" ditawarkan untuk kategori yang sudah dipakai.
      txCount: sql<number>`(select count(*) from ${cashTransactions} t where t.category_id = cash_categories.id)::int`,
    })
    .from(cashCategories)
    .orderBy(asc(cashCategories.name));
  return rows.map((r) => ({ ...r, manualEntry: categoryAllowsManualEntry(r.systemKey) }));
}

export const categoryRoutes = new Hono<AuthedEnv>()
  .get("/", canReadFinance, async (c) => c.json(await listCategories()))

  .post("/", canManageFinance, v("json", CategoryCreate), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(cashCategories).values({ ...input, system: false }).returning();
      await audit(c, tx, { action: "cash_category.create", entityType: "cash_category", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })

  .patch("/:id", canManageFinance, v("param", uuidParam), v("json", CategoryPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(cashCategories).where(eq(cashCategories.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Kategori tidak ditemukan" });
      if (before.system) throw new HTTPException(400, { message: "Kategori sistem tidak bisa diubah" });
      if (input.direction && input.direction !== "both" && input.direction !== before.direction) {
        // Arah baru harus cocok dengan transaksi yang sudah memakai kategori ini
        const [{ n } = { n: 0 }] = await tx
          .select({ n: count() })
          .from(cashTransactions)
          .where(sql`${cashTransactions.categoryId} = ${id} and ${cashTransactions.direction} <> ${input.direction}`);
        if (n > 0) {
          throw new HTTPException(409, {
            message: `Arah tidak bisa diubah: sudah ada ${n} transaksi ${input.direction === "in" ? "keluar" : "masuk"} di kategori ini`,
          });
        }
      }
      const [updated] = await tx.update(cashCategories).set(input).where(eq(cashCategories.id, id)).returning();
      await audit(c, tx, { action: "cash_category.update", entityType: "cash_category", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })

  .delete("/:id", canManageFinance, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(cashCategories).where(eq(cashCategories.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Kategori tidak ditemukan" });
      if (before.system) throw new HTTPException(400, { message: "Kategori sistem tidak bisa dihapus" });
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(cashTransactions).where(eq(cashTransactions.categoryId, id));
      if (n > 0) throw new HTTPException(409, { message: `Kategori sudah dipakai ${n} transaksi; nonaktifkan saja` });
      await tx.delete(cashCategories).where(eq(cashCategories.id, id));
      await audit(c, tx, { action: "cash_category.delete", entityType: "cash_category", entityId: id, before });
    });
    return c.body(null, 204);
  });
