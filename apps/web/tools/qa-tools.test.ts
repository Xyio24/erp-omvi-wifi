/**
 * Regresi alat QA (tools/qa): server statis tidak boleh mati atau keluar dari folder dist, mode klik tidak boleh
 * menghubungi host luar, dan penutupan R-35 tidak boleh dicapai lewat kecocokan label global atau bukti non-ok.
 * Modul .mjs dimuat dinamis supaya typecheck tidak butuh deklarasi tipe.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const QA = join(import.meta.dirname, "../../../tools/qa");
const load = (rel: string) => import(/* @vite-ignore */ pathToFileURL(join(QA, rel)).href);

function freePort(): Promise<number> {
  return new Promise((ok, bad) => {
    const s = net.createServer();
    s.once("error", bad).listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => ok(port));
    });
  });
}

function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((ok, bad) => {
    http
      .get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, body }));
      })
      .on("error", bad);
  });
}

describe("tools/qa/lib/serve.mjs", () => {
  let tmp = "";
  let port = 0;
  let server: { listen: () => Promise<void>; close: () => Promise<void> };
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), "omvi-serve-"));
    mkdirSync(join(tmp, "dist"));
    mkdirSync(join(tmp, "dist-baru"));
    writeFileSync(join(tmp, "dist", "index.html"), "<p>indeks</p>");
    writeFileSync(join(tmp, "dist-baru", "rahasia.txt"), "rahasia");
    port = await freePort();
    const { createDistServer } = await load("lib/serve.mjs");
    server = createDistServer({ root: () => join(tmp, "dist"), api: "http://127.0.0.1:1", port });
    await server.listen();
  });
  afterAll(async () => {
    await server?.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("menyajikan berkas di dalam dist dan cadangan SPA", async () => {
    expect((await rawGet(port, "/index.html")).body).toContain("indeks");
    expect((await rawGet(port, "/rute/apa-saja")).body).toContain("indeks");
  });

  it("menolak folder bersaudara berawalan sama (dist-baru) yang lolos pemeriksaan awalan string", async () => {
    const res = await rawGet(port, "/..%2fdist-baru/rahasia.txt");
    expect(res.status).toBe(403);
    expect(res.body).not.toContain("rahasia");
  });

  it("menjawab 400 untuk persen-encoding rusak dan proses tetap hidup", async () => {
    expect((await rawGet(port, "/%E0%A4%A")).status).toBe(400);
    expect((await rawGet(port, "/index.html")).status).toBe(200);
  });
});

describe("tools/qa/lib/context.mjs installRoutes", () => {
  type Handler = (route: unknown) => Promise<unknown>;
  async function run(flags: Record<string, unknown>, url: string) {
    const { installRoutes } = await load("lib/context.mjs");
    let handler: Handler = async () => undefined;
    const context = { route: async (_p: string, h: Handler) => (handler = h) };
    const state = { blockedExternal: new Set<string>(), blockedWrites: [], injected: [], blockWrites: false };
    await installRoutes(context, { base: "http://127.0.0.1:5999", flags, csp: null, stubs: null, state });
    const calls: string[] = [];
    const route = {
      request: () => ({ url: () => url, method: () => "GET", resourceType: () => "document" }),
      continue: async () => calls.push("continue"),
      abort: async () => calls.push("abort"),
      fulfill: async () => calls.push("fulfill"),
    };
    await handler(route);
    return { calls, state };
  }

  it("host luar diblokir pada mode klik walau --block-external tidak diberikan", async () => {
    const { calls, state } = await run({ click: "safe", blockExternal: false }, "https://wa.me/628120000001");
    expect(calls).toEqual(["abort"]);
    expect([...state.blockedExternal]).toEqual(["https://wa.me"]);
  });

  it("tanpa mode klik dan tanpa --block-external host luar diteruskan (perilaku lama)", async () => {
    expect((await run({ blockExternal: false }, "https://wa.me/628120000001")).calls).toEqual(["continue"]);
  });
});

describe("tools/qa/inventory.mjs penutupan R-35", () => {
  const entry = (file: string, line: number, label: string) => ({ file, line, kind: "Button", label });
  const ev = (status: string, name: string) => ({ status, role: "owner", viewport: "desktop", path: "/x", control: { role: "button", name } });

  it("hanya bukti berstatus ok yang menutup entri", async () => {
    const { applyMap, evidenceByName } = await load("inventory.mjs");
    const evidence = evidenceByName([ev("fail", "Hapus Unik"), ev("no-effect", "Ubah Unik"), ev("warn", "Kirim Unik"), ev("ok", "Buka Unik")]);
    const entries = ["Hapus Unik", "Ubah Unik", "Kirim Unik", "Buka Unik"].map((l, i) => entry("a.tsx", i + 1, l));
    const { result } = applyMap(entries, evidence, new Map(), "x", { mapData: { rules: [], entries: {} } });
    expect(result.map((r: { mapped: unknown }) => Boolean(r.mapped))).toEqual([false, false, false, true]);
  });

  it("label yang dipakai banyak elemen tidak ditutup oleh satu bukti atau satu langkah spec", async () => {
    const { applyMap, evidenceByName } = await load("inventory.mjs");
    const evidence = evidenceByName([ev("ok", "Simpan")]);
    const e2e = new Map([["simpan", "01.spec.ts:10"]]);
    const entries = [entry("a.tsx", 1, "Simpan"), entry("b.tsx", 2, "Simpan")];
    const { result } = applyMap(entries, evidence, e2e, "x", { mapData: { rules: [], entries: {} } });
    expect(result.every((r: { mapped: unknown }) => r.mapped === null)).toBe(true);
    expect(result.every((r: { ambiguousLabel: boolean }) => r.ambiguousLabel)).toBe(true);
  });

  it("entri ambigu tetap bisa ditutup per berkas:baris lewat peta manual", async () => {
    const { applyMap } = await load("inventory.mjs");
    const mapData = { rules: [], entries: { "a.tsx:1": { via: "e2e", ref: "05.spec.ts:44" } } };
    const { result } = applyMap([entry("a.tsx", 1, "Simpan"), entry("b.tsx", 2, "Simpan")], new Map(), new Map(), "x", { mapData });
    expect(result[0].mapped?.via).toBe("e2e");
    expect(result[1].mapped).toBeNull();
  });

  it("teks seperti tag di komentar tidak tercatat sebagai kontrol, nomor baris tetap", async () => {
    const { scanFile } = await load("inventory.mjs");
    const src = [
      "/**",
      " * Tautan unduh tetap <a href> dan kartu memakai <Link> ke detail.",
      " */",
      "// <button onClick={x}>Bukan kontrol</button>",
      'const url = "https://contoh.test/a"; // <a href>',
      "export const X = () => (",
      "  <div>",
      "    {/* <Button>Juga bukan</Button> */}",
      '    <p>Buka https://contoh.test di tab baru</p> <Button onClick={go}>Simpan</Button>',
      "  </div>",
      ");",
    ].join("\n");
    const found = scanFile("x.tsx", src) as { line: number; kind: string; label: string }[];
    expect(found.map((e) => `${e.line} ${e.kind} ${e.label}`)).toEqual(["9 Button Simpan"]);
  });

  it("kunci peta yang tidak menunjuk kontrol dilaporkan sebagai masalah (hanya di dalam akar yang dipindai)", async () => {
    const { applyMap } = await load("inventory.mjs");
    const mapData = {
      rules: [],
      entries: {
        "apps/web/src/a.tsx:1": { via: "e2e", ref: "01.spec.ts:1" },
        "apps/web/src/a.tsx:55": { via: "e2e", ref: "01.spec.ts:2" },
        "apps/other/b.tsx:3": { via: "e2e", ref: "01.spec.ts:3" },
      },
    };
    const { problems } = applyMap([entry("apps/web/src/a.tsx", 1, "Simpan")], new Map(), new Map(), "x", { mapData, reportStale: "apps/web/src" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("apps/web/src/a.tsx:55");
    expect(applyMap([entry("apps/web/src/a.tsx", 1, "Simpan")], new Map(), new Map(), "x", { mapData }).problems).toEqual([]);
  });

  it("label E2E hanya dari locator, bukan dari name: lepas pada data fixture", async () => {
    const { e2eLabelsFromSource } = await load("inventory.mjs");
    const src = [
      'const c = { name: "Pelanggan Contoh", phone: "0812" };',
      'await page.getByRole("button", { name: "Tambah Pelanggan" }).click();',
      'await page.getByText("Tersimpan").waitFor();',
    ].join("\n");
    const map = e2eLabelsFromSource("t.spec.ts", src) as Map<string, string>;
    expect([...map.keys()].sort()).toEqual(["tambah pelanggan", "tersimpan"]);
    expect(map.get("tambah pelanggan")).toBe("t.spec.ts:2");
  });
});

describe("tools/qa/lib/context.mjs isPageQuery", () => {
  it("kueri lencana kerangka tidak dihitung sebagai data halaman, kecuali di halamannya sendiri", async () => {
    const { isPageQuery } = await load("lib/context.mjs");
    expect(isPageQuery("/api/tickets/summary", "/bantuan")).toBe(false);
    expect(isPageQuery("/api/system/status", "/settings")).toBe(false);
    expect(isPageQuery("/api/system/status", "/system")).toBe(true);
    expect(isPageQuery("/api/tickets/summary", "/tickets/abc")).toBe(true);
    expect(isPageQuery("/api/customers", "/customers")).toBe(true);
  });
});
