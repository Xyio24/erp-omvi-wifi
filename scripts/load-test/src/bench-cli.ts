/**
 * Ukur latensi endpoint berat API terhadap database yang sudah diisi generator.
 *
 *   corepack pnpm --filter @omvi/load-test bench --base http://127.0.0.1:3213 --origin http://localhost:3214 \
 *     --email owner@test.local --password '...' --label 2k --duration 8 --concurrency 1 --markdown out.md --json out.json
 *
 * API harus berjalan terhadap database *_load (bukan database kerja) dan origin harus termasuk WEB_ORIGIN API.
 * Hanya membaca (GET). Urutan: NOC dulu karena ringkasannya hanya melihat sampel segar.
 */
import { writeFileSync } from "node:fs";
import { getJson, login, measure, type BenchResult } from "./bench";
import { intFlag, parseFlags, strFlag } from "./args";
import { buildCatalog, type Discovered } from "./endpoints";
import { formatMs, P95_TARGET_MS } from "./stats";

async function main() {
  const { flags } = parseFlags(process.argv.slice(2));
  const base = (strFlag(flags, "base") ?? "http://127.0.0.1:3213").replace(/\/$/, "");
  const host = new URL(base).hostname;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) throw new Error("Pengukur hanya boleh menembak API lokal (127.0.0.1 / localhost)");
  const origin = strFlag(flags, "origin") ?? process.env.WEB_ORIGIN?.split(",")[0]?.trim();
  if (!origin) throw new Error("Isi --origin (salah satu WEB_ORIGIN API)");
  const email = strFlag(flags, "email") ?? process.env.LOAD_EMAIL;
  const password = strFlag(flags, "password") ?? process.env.LOAD_PASSWORD;
  if (!email || !password) throw new Error("Isi --email dan --password (atau LOAD_EMAIL / LOAD_PASSWORD)");
  const label = strFlag(flags, "label") ?? "uji";
  const only = strFlag(flags, "only");
  const durationMs = (intFlag(flags, "duration") ?? 8) * 1000;
  const concurrency = intFlag(flags, "concurrency") ?? 1;
  const warmup = intFlag(flags, "warmup") ?? 2;

  const cookie = await login(base, origin, email, password);
  const conn = { base, cookie, origin };
  const customers = await getJson<{ total: number; items: { main: { id: string } | null }[] }>(conn, "/api/customers?pageSize=5&status=active");
  const subscriptionId = customers.items.find((i) => i.main)?.main?.id;
  const areas = await getJson<{ id: string }[]>(conn, "/api/topology/areas");
  const reports = await getJson<{ reports: { id: string; tables: { key: string; paged: boolean }[] }[] }>(conn, "/api/reports");
  const odps = await getJson<{ id: string }[]>(conn, `/api/topology/odps/available?areaId=${areas[0]?.id}`).catch(() => []);
  if (!subscriptionId || !areas[0]) throw new Error("Database belum berisi data (jalankan generator dulu)");
  const discovered: Discovered = { subscriptionId, areaId: areas[0].id, odpId: odps[0]?.id ?? areas[0].id, reports: reports.reports };

  const catalog = buildCatalog(discovered).filter((e) => !only || e.name.toLowerCase().includes(only.toLowerCase()) || e.group.toLowerCase() === only.toLowerCase());
  console.error(`[bench] ${label}: ${customers.total} pelanggan aktif, ${catalog.length} endpoint, ${durationMs / 1000} dtk @ ${concurrency} paralel`);

  const results: { name: string; group: string; path: string; target: boolean; r: BenchResult }[] = [];
  for (const e of catalog) {
    const r = await measure({ base, cookie, origin, durationMs, concurrency, warmup }, e.path);
    results.push({ name: e.name, group: e.group, path: e.path, target: e.target ?? false, r });
    console.error(`[bench] ${e.name}: p50 ${formatMs(r.p50)} ms, p95 ${formatMs(r.p95)} ms, ${r.count} permintaan, ${r.errors} galat, status ${r.status}`);
  }

  const lines = [
    `| Kelompok | Endpoint | Status | p50 (ms) | p95 (ms) | p99 (ms) | Maks (ms) | Req/dtk | Ukuran (KB) | Galat |`,
    `|---|---|---|---:|---:|---:|---:|---:|---:|---:|`,
    ...results.map(({ name, group, target, r }) => {
      const over = target && r.p95 > P95_TARGET_MS ? " **>500**" : "";
      return `| ${group} | ${name} | ${r.status} | ${formatMs(r.p50)} | ${formatMs(r.p95)}${over} | ${formatMs(r.p99)} | ${formatMs(r.max)} | ${r.rps.toFixed(1)} | ${(r.bytes / 1024).toFixed(1)} | ${r.errors} |`;
    }),
  ];
  const md = lines.join("\n");
  console.log(md);
  const mdOut = strFlag(flags, "markdown");
  if (mdOut) writeFileSync(mdOut, `${md}\n`);
  const jsonOut = strFlag(flags, "json");
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ label, customers: customers.total, concurrency, durationMs, at: new Date().toISOString(), results }, null, 2));
  const slow = results.filter((x) => x.target && x.r.p95 > P95_TARGET_MS);
  if (slow.length) console.error(`[bench] ${slow.length} endpoint target melebihi p95 ${P95_TARGET_MS} ms: ${slow.map((s) => s.name).join(", ")}`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
