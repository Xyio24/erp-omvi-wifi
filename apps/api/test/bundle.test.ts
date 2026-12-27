/**
 * Uji build produksi (tools/bundle.mjs) persis seperti dipakai image Docker: bundle dibuat ke
 * folder sementara di luar repo (tanpa node_modules di atasnya), lalu dijalankan dengan `node`:
 * migrasi memakai folder migrasi yang ikut tersalin, server melayani /api/health, health check
 * container lolos, dan server berhenti rapi saat SIGTERM.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { isBuiltin } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseDatabaseUrl } from "./test-db";

const apiDir = fileURLToPath(new URL("..", import.meta.url));
const ENTRIES = ["index.mjs", "migrate.mjs", "seed.mjs", "create-admin.mjs", "healthcheck.mjs", "rotate-encryption-key.mjs", "sheet-parse-child.mjs"];
/** Modul opsional yang sengaja tidak dibundel (tidak dipasang, dimuat dalam try/catch / secara malas). */
const OPTIONAL_EXTERNALS = new Set(["pg-native", "@opentelemetry/api"]);

let outdir: string;

/** Argumen skrip "build" di package.json (node ../../tools/bundle.mjs ...) supaya konfigurasinya sama. */
function buildArgs(): string[] {
  const pkg = JSON.parse(readFileSync(join(apiDir, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const [cmd, ...args] = pkg.scripts.build!.trim().split(/\s+/);
  expect(cmd).toBe("node");
  return args;
}

function runBundle(file: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [join(outdir, file)], {
    cwd: outdir,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
}

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address() as AddressInfo;
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

async function waitForHealth(url: string, child: ChildProcess, timeoutMs = 20_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server berhenti sebelum siap (exit ${child.exitCode})`);
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // belum listen
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("server tidak siap dalam batas waktu");
}

function waitForExit(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

beforeAll(() => {
  baseDatabaseUrl(); // muat .env root bila ada: proses anak butuh secret auth & kunci enkripsi
  outdir = mkdtempSync(join(tmpdir(), "omvi-bundle-"));
  const r = spawnSync(process.execPath, [...buildArgs(), "--outdir", outdir], {
    cwd: apiDir,
    encoding: "utf8",
    timeout: 120_000,
  });
  expect(r.status, r.stderr || r.stdout).toBe(0);
}, 150_000);

afterAll(() => {
  if (outdir) rmSync(outdir, { recursive: true, force: true });
});

describe("bundle produksi API", () => {
  it("menghasilkan semua entry, source map, dan folder migrasi", () => {
    for (const file of [...ENTRIES, "index.mjs.map", "migrations/meta/_journal.json"]) {
      expect(existsSync(join(outdir, file)), file).toBe(true);
    }
  });

  it("mandiri: import yang tersisa hanya modul bawaan Node atau modul opsional", () => {
    for (const file of ENTRIES) {
      const code = readFileSync(join(outdir, file), "utf8");
      const staticImports = [...code.matchAll(/^import\s[^;]*?from\s*"([^"]+)";?$/gm)].map((m) => m[1]!);
      const dynamicImports = [...code.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1]!);
      const foreign = [...staticImports, ...dynamicImports].filter((s) => !isBuiltin(s) && !OPTIONAL_EXTERNALS.has(s));
      expect(foreign, file).toEqual([]);
      expect(code, file).not.toMatch(/from\s*"@omvi\//);
    }
  });

  it("migrasi dari bundle berjalan memakai folder migrasi yang ikut tersalin", () => {
    const r = runBundle("migrate.mjs");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Migrasi selesai.");
  });

  it("create-admin dari bundle bisa dimuat (tanpa argumen menampilkan cara pakai)", () => {
    const r = runBundle("create-admin.mjs");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Pemakaian: create-admin");
  });

  it("rotate-encryption-key dari bundle menolak jalan tanpa kunci baru", () => {
    const r = runBundle("rotate-encryption-key.mjs", { OMVI_ENCRYPTION_KEY_NEW: "" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("OMVI_ENCRYPTION_KEY_NEW wajib diisi");
  });

  it("server dari bundle melayani API, lolos health check, dan berhenti rapi saat SIGTERM", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, ["--enable-source-maps", join(outdir, "index.mjs")], {
      cwd: outdir,
      env: { ...process.env, NODE_ENV: "production", API_HOST: "127.0.0.1", API_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout!.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr!.on("data", (d: Buffer) => (output += d.toString()));

    try {
      const health = await waitForHealth(`http://127.0.0.1:${port}/api/health`, child);
      expect(await health.json()).toMatchObject({ ok: true });
      expect(output).toContain(`127.0.0.1:${port} (production)`);

      const me = await fetch(`http://127.0.0.1:${port}/api/me`);
      expect(me.status).toBe(401);

      const check = runBundle("healthcheck.mjs", { API_PORT: String(port) });
      expect(check.status, check.stderr).toBe(0);
    } finally {
      child.kill("SIGTERM");
    }

    const code = await waitForExit(child);
    // Di Windows SIGTERM berarti terminate paksa (handler tidak dipanggil), jadi exit rapi dicek di Linux/macOS
    if (process.platform !== "win32") {
      expect(code, output).toBe(0);
      expect(output).toContain("SIGTERM diterima");
    }

    const after = runBundle("healthcheck.mjs", { API_PORT: String(port) });
    expect(after.status).toBe(1);
    expect(after.stderr).toContain("Tidak sehat");
  }, 60_000);
});
