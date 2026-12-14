/** Uji logika health check container (src/lib/healthcheck.ts). Server uji lokal di 127.0.0.1. */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkHeartbeat, checkUrl, healthTarget, runHealthCheck } from "../src/lib/healthcheck";

describe("healthTarget", () => {
  it("default: endpoint /api/health di port API", () => {
    expect(healthTarget({})).toEqual({ kind: "url", url: "http://127.0.0.1:3100/api/health" });
    expect(healthTarget({ API_PORT: "4100" })).toEqual({ kind: "url", url: "http://127.0.0.1:4100/api/health" });
    expect(healthTarget({ API_PORT: "bukan-angka" })).toEqual({ kind: "url", url: "http://127.0.0.1:3100/api/health" });
  });

  it("HEALTHCHECK_URL menimpa URL default", () => {
    expect(healthTarget({ API_PORT: "4100", HEALTHCHECK_URL: " http://127.0.0.1:9000/ready " })).toEqual({
      kind: "url",
      url: "http://127.0.0.1:9000/ready",
    });
  });

  it("HEALTHCHECK_FILE memilih mode heartbeat (untuk worker), batas umur default 120 detik", () => {
    expect(healthTarget({ HEALTHCHECK_FILE: "/tmp/worker.alive" })).toEqual({
      kind: "file",
      file: "/tmp/worker.alive",
      maxAgeSec: 120,
    });
    expect(healthTarget({ HEALTHCHECK_FILE: "/tmp/worker.alive", HEALTHCHECK_MAX_AGE_SEC: "30" })).toMatchObject({
      maxAgeSec: 30,
    });
    expect(healthTarget({ HEALTHCHECK_FILE: "/tmp/worker.alive", HEALTHCHECK_MAX_AGE_SEC: "-5" })).toMatchObject({
      maxAgeSec: 120,
    });
  });
});

describe("checkUrl", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.statusCode = req.url === "/sehat" ? 200 : 503;
      res.end(req.url === "/sehat" ? "ok" : "down");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("sehat bila status 2xx", async () => {
    expect(await checkUrl(`${base}/sehat`)).toEqual({ ok: true, detail: "HTTP 200" });
  });

  it("tidak sehat bila status bukan 2xx", async () => {
    expect(await checkUrl(`${base}/mati`)).toEqual({ ok: false, detail: "HTTP 503" });
  });

  it("tidak sehat bila server tidak bisa dihubungi", async () => {
    const port = (server.address() as AddressInfo).port;
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    expect(closedPort).not.toBe(port);
    const result = await checkUrl(`http://127.0.0.1:${closedPort}/api/health`, 2000);
    expect(result.ok).toBe(false);
  });

  it("menolak URL tidak valid atau protokol selain http/https", async () => {
    expect(await checkUrl("bukan url")).toMatchObject({ ok: false });
    expect(await checkUrl("file:///etc/passwd")).toEqual({ ok: false, detail: "protokol tidak didukung: file:" });
  });
});

describe("checkHeartbeat", () => {
  let dir: string;
  let file: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "omvi-heartbeat-"));
    file = join(dir, "worker.alive");
    writeFileSync(file, "");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("sehat bila file baru di-touch", async () => {
    expect(checkHeartbeat(file, 120).ok).toBe(true);
    expect(await runHealthCheck({ kind: "file", file, maxAgeSec: 120 })).toMatchObject({ ok: true });
  });

  it("tidak sehat bila heartbeat lebih tua dari batas", () => {
    const old = new Date(Date.now() - 300_000);
    utimesSync(file, old, old);
    const result = checkHeartbeat(file, 120);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("batas 120");
  });

  it("tidak sehat bila file tidak ada", () => {
    expect(checkHeartbeat(join(dir, "tidak-ada"), 120)).toEqual({
      ok: false,
      detail: `file heartbeat tidak ada: ${join(dir, "tidak-ada")}`,
    });
  });
});
