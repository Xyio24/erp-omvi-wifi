import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHeartbeat } from "../src/heartbeat";

const dir = mkdtempSync(join(tmpdir(), "omvi-worker-heartbeat-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("createHeartbeat", () => {
  it("tanpa HEALTHCHECK_FILE tidak menulis apa pun", () => {
    expect(() => createHeartbeat(undefined).beat()).not.toThrow();
    expect(() => createHeartbeat("  ").beat()).not.toThrow();
  });

  it("menulis file saat beat pertama lalu dibatasi interval minimum", () => {
    const file = join(dir, "worker.alive");
    const hb = createHeartbeat(file, 30_000);
    hb.beat(1_000_000);
    const first = readFileSync(file, "utf8");
    expect(first).toContain(new Date(1_000_000).toISOString());

    hb.beat(1_010_000); // < 30 detik: dilewati
    expect(readFileSync(file, "utf8")).toBe(first);

    hb.beat(1_031_000); // >= 30 detik: ditulis ulang
    expect(readFileSync(file, "utf8")).toContain(new Date(1_031_000).toISOString());
    expect(statSync(file).mtimeMs).toBeGreaterThan(0);
  });

  it("gagal menulis (folder tidak ada) tidak melempar error", () => {
    const hb = createHeartbeat(join(dir, "tidak-ada", "worker.alive"));
    expect(() => hb.beat()).not.toThrow();
  });
});
