import { describe, expect, it } from "vitest";
import { formatErrorForLog, safeErrorSummary, stripQueryParams } from "../src/safe-log";

/** Meniru DrizzleQueryError: pesan memuat nilai parameter, cause = error pg dengan detail berisi nilai kolom. */
function drizzleLikeError() {
  const pg = Object.assign(new Error('duplicate key value violates unique constraint "customers_code_unique"'), {
    code: "23505",
    constraint: "customers_code_unique",
    table: "customers",
    detail: "Key (phone)=(081200000001) already exists.",
  });
  return Object.assign(new Error("Failed query: insert into customers (name, phone) values ($1, $2)\nparams: Pelanggan Contoh,081200000001"), {
    name: "DrizzleQueryError",
    params: ["Pelanggan Contoh", "081200000001"],
    cause: pg,
  });
}

describe("safeErrorSummary", () => {
  it("membuang nilai parameter query dari pesan, params, dan detail pg", () => {
    const text = formatErrorForLog("[500] POST /api/customers", drizzleLikeError());
    expect(text).not.toContain("081200000001");
    expect(text).not.toContain("Pelanggan Contoh");
    expect(text).toContain("23505");
    expect(text).toContain("customers_code_unique");
    expect(text).toContain("Failed query: insert into customers");
  });

  it("stack hanya berisi baris 'at' (pesan di baris pertama stack tidak ikut)", () => {
    const e = drizzleLikeError();
    e.stack = `DrizzleQueryError: ${e.message}\n    at foo (file.ts:1:1)\n    at bar (file.ts:2:2)`;
    const s = safeErrorSummary(e);
    expect(s.stack).toEqual(["at foo (file.ts:1:1)", "at bar (file.ts:2:2)"]);
    expect(JSON.stringify(s)).not.toContain("Pelanggan Contoh");
  });

  it("nilai non-error dan cause berantai tidak membocorkan objek mentah", () => {
    expect(safeErrorSummary("rahasia-token-xyz").name).toBe("NonError");
    const loop: Record<string, unknown> = { name: "A", message: "satu" };
    loop.cause = loop;
    expect(JSON.stringify(safeErrorSummary(loop)).length).toBeLessThan(2000);
  });

  it("stripQueryParams memotong pesan panjang", () => {
    expect(stripQueryParams("x".repeat(1000)).length).toBeLessThanOrEqual(401);
    expect(stripQueryParams("a\nparams: 1,2,3")).toBe("a");
  });
});
