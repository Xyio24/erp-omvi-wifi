/**
 * Isolasi pembaca berkas Impor Data: proses anak tidak menerima rahasia API, anak yang menggantung atau menghabiskan
 * memori dihentikan tanpa menjatuhkan API, dan pembacaan berjalan satu per satu. Anak uji ada di test/parse-children.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { customerWorkbooks, workbookToXlsx } from "@omvi/sheet-import/testing";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv, ParseFailure, parseInChild, setChildOverride, setParseOverride } from "../src/services/sheet-import/parse-host";

const child = (name: string) => fileURLToPath(new URL(`./parse-children/${name}`, import.meta.url));
const NO_BYTES = new Uint8Array([1, 2, 3]);
const PID_FILE = join(tmpdir(), "omvi-impor-uji-gantung.pid");

afterEach(() => {
  setChildOverride(undefined);
  setParseOverride(undefined);
});

/** Pembacaan harus gagal sebagai ParseFailure; kembalikan galatnya. */
async function failure(promise: Promise<unknown>): Promise<ParseFailure> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(ParseFailure);
    return e as ParseFailure;
  }
  throw new Error("pembacaan seharusnya gagal");
}

async function gone(pid: number, withinMs: number): Promise<boolean> {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

describe("lingkungan proses anak", () => {
  it("childEnv membuang rahasia API dan hanya meneruskan yang dibutuhkan", () => {
    const env = childEnv({
      NODE_ENV: "production",
      SystemRoot: "C:\\Windows",
      DATABASE_URL: "postgres://rahasia",
      OMVI_ENCRYPTION_KEY: "rahasia",
      BETTER_AUTH_SECRET: "rahasia",
      WAHA_API_KEY: "rahasia",
      PATH: "/usr/bin",
    });
    expect(Object.keys(env).sort()).toEqual(["NODE_ENV", "SystemRoot"]);
  });

  it("anak sungguhan tidak menerima rahasia dari proses API", async () => {
    // Rahasia diletakkan di lingkungan proses ini lalu dipastikan tidak ikut ke anak
    const planted = { DATABASE_URL: process.env.DATABASE_URL, OMVI_ENCRYPTION_KEY: process.env.OMVI_ENCRYPTION_KEY, BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET };
    process.env.DATABASE_URL = process.env.DATABASE_URL ?? "postgres://uji-rahasia";
    process.env.OMVI_ENCRYPTION_KEY = process.env.OMVI_ENCRYPTION_KEY ?? "uji-rahasia";
    process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "uji-rahasia";
    try {
      setChildOverride({ file: child("env-probe.mjs"), timeoutMs: 15_000 });
      const f = await failure(parseInChild("x.xlsx", NO_BYTES));
      const names = JSON.parse(f.detail) as string[];
      for (const secret of ["DATABASE_URL", "OMVI_ENCRYPTION_KEY", "BETTER_AUTH_SECRET", "WAHA_API_KEY", "STORAGE_DIR"]) expect(names, secret).not.toContain(secret);
      expect(names).toContain("NODE_ENV");
    } finally {
      for (const [k, v] of Object.entries(planted)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 30_000);
});

describe("anak yang bermasalah", () => {
  it("anak yang menggantung dihentikan paksa setelah batas waktu, galatnya parse_aborted", async () => {
    rmSync(PID_FILE, { force: true });
    setChildOverride({ file: child("hang.mjs"), timeoutMs: 4000 });
    const started = Date.now();
    const f = await failure(parseInChild("x.xlsx", NO_BYTES));
    expect(f.code).toBe("parse_aborted");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(existsSync(PID_FILE)).toBe(true);
    const pid = Number(readFileSync(PID_FILE, "utf8"));
    expect(pid).toBeGreaterThan(0);
    expect(await gone(pid, 5000), "proses anak masih hidup setelah batas waktu").toBe(true);
    rmSync(PID_FILE, { force: true });
  }, 30_000);

  it("anak yang kehabisan memori mati, galatnya parse_aborted, dan pembacaan berikutnya tetap jalan", async () => {
    setChildOverride({ file: child("oom.mjs"), timeoutMs: 20_000 });
    const f = await failure(parseInChild("x.xlsx", NO_BYTES));
    expect(f.code).toBe("parse_aborted");

    // API tidak ikut terganggu: berkas yang wajar tetap terbaca oleh anak sungguhan
    setChildOverride(undefined);
    const bytes = workbookToXlsx(customerWorkbooks().das);
    const parsed = await parseInChild("DAS-uji.xlsx", bytes);
    expect(parsed.sheetNames.length).toBeGreaterThan(0);
    expect(parsed.cells).toBeGreaterThan(0);
  }, 60_000);

  it("pembacaan berjalan satu per satu: yang kedua mulai setelah yang pertama selesai", async () => {
    setChildOverride({ file: child("slow.mjs"), timeoutMs: 15_000 });
    const [a, b] = await Promise.all([parseInChild("a.xlsx", NO_BYTES), parseInChild("b.xlsx", NO_BYTES)]);
    const [aStart, aEnd] = a.sheetNames.map(Number) as [number, number];
    const [bStart, bEnd] = b.sheetNames.map(Number) as [number, number];
    expect(aEnd).toBeGreaterThanOrEqual(aStart + 250);
    expect(bStart).toBeGreaterThanOrEqual(aEnd);
    expect(bEnd).toBeGreaterThan(bStart);
  }, 30_000);

  it("antrean tetap jalan setelah satu pembacaan gagal", async () => {
    setChildOverride({ file: child("env-probe.mjs"), timeoutMs: 15_000 });
    await failure(parseInChild("a.xlsx", NO_BYTES));
    setChildOverride({ file: child("slow.mjs"), timeoutMs: 15_000 });
    expect((await parseInChild("b.xlsx", NO_BYTES)).sheetNames).toHaveLength(2);
  }, 30_000);
});
