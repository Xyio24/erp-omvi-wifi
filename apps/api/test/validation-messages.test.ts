/** Pesan validasi yang sampai ke pengguna harus berbahasa Indonesia (locale zod diatur di lib/validate.ts). */
import { Hono } from "hono";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import { v } from "../src/lib/validate";

const app = new Hono().post(
  "/uji",
  v("json", z.object({ nama: z.string().min(3), umur: z.number().int().min(17), email: z.email() })),
  (c) => c.json({ ok: true }),
);

describe("pesan validasi berbahasa Indonesia", () => {
  it("tipe salah, terlalu pendek/kecil, dan format email memakai kalimat Indonesia", async () => {
    const res = await app.request("/uji", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nama: "ab", umur: 3, email: "bukan-email" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: Array<{ path: string; message: string }> };
    expect(body.error).toBe("Data tidak valid");
    expect(body.issues.map((i) => i.path).sort()).toEqual(["email", "nama", "umur"]);
    const text = body.issues.map((i) => i.message).join(" | ");
    expect(text).not.toMatch(/Invalid|expected|received|Too (small|big)|at least/i);
    expect(text).toMatch(/karakter/);
    expect(text).toMatch(/email/i);
  });

  it("kolom wajib yang kosong (undefined) juga berbahasa Indonesia", async () => {
    const res = await app.request("/uji", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const body = (await res.json()) as { issues: Array<{ message: string }> };
    expect(body.issues.length).toBe(3);
    expect(body.issues.map((i) => i.message).join(" ")).not.toMatch(/Invalid|expected|received/i);
  });
});
