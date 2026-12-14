/** Plugin build: sw.js dihasilkan dengan daftar precache dari isi dist; manifest & ikon PWA valid. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { serviceWorkerPlugin } from "./sw-plugin";

const ROOT = resolve(import.meta.dirname, "..");
const out = mkdtempSync(join(tmpdir(), "omvi-sw-test-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("plugin service worker", () => {
  it("menulis dist/sw.js dengan daftar precache dan ID build", async () => {
    mkdirSync(join(out, "assets"), { recursive: true });
    writeFileSync(join(out, "index.html"), "<!doctype html>");
    writeFileSync(join(out, "assets", "index-abc123.js"), "console.log(1)");
    writeFileSync(join(out, "assets", "index-abc123.js.map"), "{}");
    writeFileSync(join(out, "assets", "finance-def456.js"), "console.log(2)");
    writeFileSync(join(out, "icon-192.png"), "png");

    const plugin = serviceWorkerPlugin();
    const hook = (name: "configResolved" | "closeBundle") => {
      const h = plugin[name] as unknown;
      return typeof h === "function" ? h : (h as { handler: (...a: unknown[]) => unknown }).handler;
    };
    (hook("configResolved") as (c: unknown) => void)({ root: ROOT, build: { outDir: out } });
    await (hook("closeBundle") as () => Promise<void>).call({});

    const sw = readFileSync(join(out, "sw.js"), "utf8");
    expect(sw).toContain("/index.html");
    expect(sw).toContain("/assets/index-abc123.js");
    expect(sw).toContain("/icon-192.png");
    expect(sw).not.toContain("index-abc123.js.map");
    expect(sw).not.toContain("finance-def456"); // chunk desktop berat tidak di-precache
    expect(sw).not.toMatch(/__PRECACHE__|__BUILD_ID__/);
    // Kebijakan cache ikut terbundel: daftar putih data teknisi dan penolakan no-store
    expect(sw).toContain("work-orders");
    expect(sw).toContain("no-store");
  });
});

describe("manifest PWA", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "public", "manifest.webmanifest"), "utf8")) as {
    name: string;
    start_url: string;
    scope: string;
    display: string;
    theme_color: string;
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };

  it("nama, start_url, mode standalone, dan warna tema", () => {
    expect(manifest.name).toBe("OMVI Teknisi");
    expect(manifest.start_url).toBe("/teknisi");
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.start_url.startsWith(manifest.scope.replace(/\/$/, ""))).toBe(true);
  });

  it("ikon 192/512 dan maskable ada di public dan berupa PNG", () => {
    const sizes = new Set(manifest.icons.filter((i) => i.type === "image/png").map((i) => i.sizes));
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons.filter((i) => i.type === "image/png")) {
      const file = join(ROOT, "public", icon.src);
      expect(statSync(file).size).toBeGreaterThan(100);
      expect([...readFileSync(file).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    }
  });

  it("index.html menautkan manifest", () => {
    const html = readFileSync(join(ROOT, "index.html"), "utf8");
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
  });
});
