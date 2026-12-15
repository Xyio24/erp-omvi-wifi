/**
 * Menjalankan & menghentikan proses server E2E: API (3211), worker (antrean omvi-e2e) dan web (5211).
 * Semua proses dijalankan langsung dengan `node` (tanpa pnpm di tengah) supaya mudah dimatikan,
 * dan hanya PID yang kita mulai sendiri yang pernah dihentikan.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { API_ORIGIN, API_PORT, REPO_ROOT, RUN_DIR, WEB_ORIGIN, WEB_PORT, serverEnv, type RunState } from "./env";

const PID_FILE = resolve(RUN_DIR, "pids.json");
const started: { name: string; child: ChildProcess }[] = [];

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Matikan satu proses beserta anaknya (Windows: taskkill /T). Hanya dipanggil untuk PID milik kita. */
function killTree(pid: number) {
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGTERM");
  } catch {
    /* sudah mati */
  }
}

/** Bersihkan sisa proses dari run sebelumnya yang crash (hanya PID yang tercatat di pids.json milik E2E). */
export function killLeftovers(): void {
  if (!existsSync(PID_FILE)) return;
  try {
    const pids = JSON.parse(readFileSync(PID_FILE, "utf8")) as { name: string; pid: number }[];
    for (const p of pids) killTree(p.pid);
  } catch {
    /* berkas rusak: abaikan */
  }
  rmSync(PID_FILE, { force: true });
}

async function portFree(port: number): Promise<boolean> {
  const net = await import("node:net");
  return new Promise((ok) => {
    const s = net.createServer();
    s.once("error", () => ok(false));
    s.once("listening", () => s.close(() => ok(true)));
    s.listen(port, "127.0.0.1");
  });
}

function launch(name: string, args: string[], cwd: string, env: Record<string, string>): ChildProcess {
  mkdirSync(RUN_DIR, { recursive: true });
  const log = openSync(resolve(RUN_DIR, `${name}.log`), "w");
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", log, log], windowsHide: true });
  closeSync(log);
  child.on("error", (e) => console.error(`[e2e] ${name} gagal dijalankan:`, e));
  started.push({ name, child });
  writeFileSync(PID_FILE, JSON.stringify(started.map((s) => ({ name: s.name, pid: s.child.pid })), null, 2));
  return child;
}

async function waitFor(name: string, url: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Proses ${name} berhenti (kode ${child.exitCode}); lihat apps/e2e/.run/${name}.log`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      /* belum siap */
    }
    await sleep(500);
  }
  throw new Error(`${name} tidak siap dalam ${timeoutMs / 1000} dtk (${url}); lihat apps/e2e/.run/${name}.log`);
}

/** Tunggu baris tertentu muncul di log proses (mis. worker siap). */
async function waitForLog(name: string, child: ChildProcess, needle: string, timeoutMs: number): Promise<void> {
  const file = resolve(RUN_DIR, `${name}.log`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Proses ${name} berhenti (kode ${child.exitCode}); lihat apps/e2e/.run/${name}.log`);
    if (existsSync(file) && readFileSync(file, "utf8").includes(needle)) return;
    await sleep(500);
  }
  throw new Error(`${name} tidak siap dalam ${timeoutMs / 1000} dtk; lihat apps/e2e/.run/${name}.log`);
}

export interface StartOptions {
  /** Lewati build web (pakai hasil build sebelumnya di .run/web-dist). */
  skipBuild?: boolean;
  /** "preview" (build produksi, bawaan) atau "dev" (vite dev server). */
  webMode?: "preview" | "dev";
}

export async function startServers(state: RunState, opts: StartOptions = {}): Promise<void> {
  killLeftovers();
  for (const [name, port] of [["API", API_PORT], ["web", WEB_PORT]] as const) {
    if (!(await portFree(port))) throw new Error(`Port ${port} (${name}) sudah dipakai proses lain; E2E tidak akan memakainya. Hentikan prosesnya atau ubah E2E_API_PORT / E2E_WEB_PORT.`);
  }
  const env = serverEnv(state);
  const apiDir = resolve(REPO_ROOT, "apps/api");
  const workerDir = resolve(REPO_ROOT, "apps/worker");
  const webDir = resolve(REPO_ROOT, "apps/web");

  const api = launch("api", ["--import", "tsx", "src/index.ts"], apiDir, env);
  await waitFor("api", `${API_ORIGIN}/api/health`, api, 90_000);

  const worker = launch("worker", ["--import", "tsx", "src/index.ts"], workerDir, env);
  await waitForLog("worker", worker, "OMVI worker berjalan", 90_000);

  const vite = resolve(webDir, "node_modules/vite/bin/vite.js");
  const webEnv = { OMVI_API_URL: API_ORIGIN };
  const mode = opts.webMode ?? "preview";
  if (mode === "preview") {
    const dist = resolve(RUN_DIR, "web-dist");
    if (!opts.skipBuild || !existsSync(resolve(dist, "index.html"))) {
      console.log("[e2e] Membangun web (vite build)...");
      const build = spawnSync(process.execPath, [vite, "build", "--outDir", dist, "--emptyOutDir"], { cwd: webDir, env: { ...process.env, ...webEnv }, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
      if (build.status !== 0) throw new Error(`Build web gagal:\n${build.stdout}\n${build.stderr}`);
    }
    const web = launch("web", [vite, "preview", "--outDir", dist, "--port", String(WEB_PORT), "--strictPort", "--host", "127.0.0.1"], webDir, webEnv);
    await waitFor("web", `${WEB_ORIGIN}/`, web, 60_000);
  } else {
    const web = launch("web", [vite, "--port", String(WEB_PORT), "--strictPort", "--host", "127.0.0.1"], webDir, webEnv);
    await waitFor("web", `${WEB_ORIGIN}/`, web, 60_000);
  }
}

export function stopServers(): void {
  for (const s of started.reverse()) if (s.child.pid) killTree(s.child.pid);
  started.length = 0;
  rmSync(PID_FILE, { force: true });
}
