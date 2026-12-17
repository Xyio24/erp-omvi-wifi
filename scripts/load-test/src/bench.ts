/** Pengukur latensi HTTP sederhana (fetch + N pekerja paralel) tanpa dependensi. */
import { summarize, type LatencySummary } from "./stats";

export interface BenchOptions {
  base: string;
  cookie: string;
  origin: string;
  durationMs: number;
  concurrency: number;
  warmup: number;
}

export interface BenchResult extends LatencySummary {
  status: number;
  bytes: number;
}

export async function login(base: string, origin: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`Login gagal (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

export async function getJson<T>(opts: Pick<BenchOptions, "base" | "cookie" | "origin">, path: string): Promise<T> {
  const res = await fetch(`${opts.base}${path}`, { headers: { cookie: opts.cookie, origin: opts.origin } });
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

/** Ukur satu endpoint: pemanasan, lalu pekerja paralel menembak terus sampai durasi habis. */
export async function measure(opts: BenchOptions, path: string): Promise<BenchResult> {
  const headers = { cookie: opts.cookie, origin: opts.origin };
  let status = 0;
  let bytes = 0;
  for (let i = 0; i < opts.warmup; i++) {
    const r = await fetch(`${opts.base}${path}`, { headers });
    status = r.status;
    bytes = (await r.arrayBuffer()).byteLength;
  }
  const latencies: number[] = [];
  let errors = 0;
  const started = performance.now();
  const deadline = started + opts.durationMs;
  const worker = async () => {
    while (performance.now() < deadline) {
      const t0 = performance.now();
      try {
        const r = await fetch(`${opts.base}${path}`, { headers });
        await r.arrayBuffer();
        if (r.ok) latencies.push(performance.now() - t0);
        else errors++;
        status = r.status;
      } catch {
        errors++;
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency }, worker));
  return { ...summarize(latencies, errors, performance.now() - started), status, bytes };
}
