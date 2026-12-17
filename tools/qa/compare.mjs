#!/usr/bin/env node
/**
 * Perbandingan sebelum/sesudah (rencana redesain 9.3): membaca dua folder keluaran crawler dan menulis index.html
 * berisi gambar berdampingan per role, viewport dan halaman, plus rekap isu per jenis dari results.json kedua sisi.
 *
 *   node tools/qa/compare.mjs --before <folder-sebelum> --after <folder-sesudah> --out <folder-di-luar-repo>
 *
 * Gambar tidak disalin: index.html menautkan berkas lewat file://. Hasilnya berisi screenshot aplikasi dan HARUS
 * tetap di luar repo (repo publik); skrip menolak --out di dalam repo.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values: args } = parseArgs({ options: { before: { type: "string" }, after: { type: "string" }, out: { type: "string" } } });
const die = (m) => {
  console.error(m);
  process.exit(1);
};
if (!args.before || !args.after || !args.out) die("Wajib: --before <folder> --after <folder> --out <folder>");
const BEFORE = resolve(args.before);
const AFTER = resolve(args.after);
const OUT = resolve(args.out);
for (const d of [BEFORE, AFTER]) if (!existsSync(d)) die(`Folder tidak ada: ${d}`);
const rel = relative(REPO, OUT);
if (!rel.startsWith("..") && !isAbsolute(rel)) die(`--out berada di dalam repo (${OUT}); pilih folder di luar repo (repo publik).`);

/** Kumpulkan <role>/<viewport>/<berkas>.png dari satu folder. */
function collect(dir) {
  const map = new Map();
  for (const role of readdirSync(dir)) {
    const rd = join(dir, role);
    if (!statSync(rd).isDirectory()) continue;
    for (const vp of readdirSync(rd)) {
      const vd = join(rd, vp);
      if (!statSync(vd).isDirectory()) continue;
      for (const f of readdirSync(vd).filter((n) => n.endsWith(".png"))) map.set(`${role}/${vp}/${f}`, join(vd, f));
    }
  }
  return map;
}
const kindOf = (name) => (/__dialog/.test(name) ? "dialog" : /__laci/.test(name) ? "laci" : /__fold\.png$/.test(name) ? "fold" : "penuh");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const b = collect(BEFORE);
const a = collect(AFTER);
const keys = [...new Set([...b.keys(), ...a.keys()])].sort();

function issueTable(dir) {
  const f = join(dir, "results.json");
  if (!existsSync(f)) return null;
  const { results } = JSON.parse(readFileSync(f, "utf8"));
  const tally = new Map();
  for (const r of results) for (const i of r.issues) if (i.severity !== "info") tally.set(`${i.severity}|${i.kind}`, (tally.get(`${i.severity}|${i.kind}`) ?? 0) + 1);
  return { pages: results.length, tally };
}
const tb = issueTable(BEFORE);
const ta = issueTable(AFTER);
const kinds = [...new Set([...(tb?.tally.keys() ?? []), ...(ta?.tally.keys() ?? [])])].sort();
const rows = kinds.map((k) => `<tr><td>${esc(k.split("|")[0])}</td><td>${esc(k.split("|")[1])}</td><td>${tb?.tally.get(k) ?? 0}</td><td>${ta?.tally.get(k) ?? 0}</td></tr>`).join("");

const roles = [...new Set(keys.map((k) => k.split("/")[0]))];
const vps = [...new Set(keys.map((k) => k.split("/")[1]))];
const img = (p) => (p ? `<a href="${pathToFileURL(p).href}" target="_blank" rel="noopener"><img loading="lazy" src="${pathToFileURL(p).href}" alt=""></a>` : '<div class="kosong">Tidak ada gambar</div>');
const items = keys
  .map((k) => {
    const [role, vp, ...rest] = k.split("/");
    const name = rest.join("/");
    return `<section class="item" data-role="${esc(role)}" data-vp="${esc(vp)}" data-kind="${kindOf(name)}"><h3>${esc(role)} / ${esc(vp)} / ${esc(name.replace(/\.png$/, ""))}</h3><div class="pair"><figure><figcaption>Sebelum</figcaption>${img(b.get(k))}</figure><figure><figcaption>Sesudah</figcaption>${img(a.get(k))}</figure></div></section>`;
  })
  .join("\n");

const html = `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Perbandingan tampilan (jangan di-commit)</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:0;padding:16px;color:#111827;background:#fff}
h1{font-size:20px;margin:0 0 4px} h3{font-size:13px;margin:16px 0 6px;font-weight:600}
table{border-collapse:collapse;margin:8px 0 16px} td,th{border:1px solid #e5e7eb;padding:4px 10px;text-align:left}
.bar{position:sticky;top:0;background:#fff;padding:8px 0;border-bottom:1px solid #e5e7eb;display:flex;gap:12px;flex-wrap:wrap;align-items:center;z-index:2}
select{font:inherit;padding:4px 8px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start}
figure{margin:0;border:1px solid #e5e7eb;padding:6px} figcaption{font-weight:600;margin-bottom:4px}
img{max-width:100%;height:auto;display:block} .kosong{color:#6b7280;padding:24px}
.item[hidden]{display:none}
</style></head><body>
<h1>Perbandingan tampilan sebelum dan sesudah</h1>
<p>Sebelum: ${esc(BEFORE)}<br>Sesudah: ${esc(AFTER)}<br>Pasangan: ${keys.length}. Berkas ini berisi screenshot aplikasi: jangan dimasukkan ke repo.</p>
<table><thead><tr><th>Tingkat</th><th>Jenis isu</th><th>Sebelum (${tb?.pages ?? "-"} halaman)</th><th>Sesudah (${ta?.pages ?? "-"} halaman)</th></tr></thead><tbody>${rows || '<tr><td colspan="4">results.json tidak ada di salah satu sisi</td></tr>'}</tbody></table>
<div class="bar">
<label>Role <select id="role"><option value="">Semua</option>${roles.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
<label>Viewport <select id="vp"><option value="">Semua</option>${vps.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
<label>Jenis <select id="kind"><option value="">Semua</option><option value="penuh">Halaman penuh</option><option value="fold">Layar pertama</option><option value="dialog">Dialog</option><option value="laci">Laci menu</option></select></label>
<label>Cari <input id="q" type="search" placeholder="bagian dari nama halaman"></label>
<span id="count"></span>
</div>
${items}
<script>
const els=[...document.querySelectorAll('.item')];
const f={role:document.getElementById('role'),vp:document.getElementById('vp'),kind:document.getElementById('kind'),q:document.getElementById('q')};
function apply(){let n=0;for(const e of els){const ok=(!f.role.value||e.dataset.role===f.role.value)&&(!f.vp.value||e.dataset.vp===f.vp.value)&&(!f.kind.value||e.dataset.kind===f.kind.value)&&(!f.q.value||e.textContent.toLowerCase().includes(f.q.value.toLowerCase()));e.hidden=!ok;if(ok)n++;}document.getElementById('count').textContent=n+' dari '+els.length+' ditampilkan';}
for(const k of Object.values(f))k.addEventListener('input',apply);apply();
</script></body></html>`;
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "index.html"), html);
console.log(`Ditulis: ${join(OUT, "index.html")} (${keys.length} pasangan; sebelum ${b.size}, sesudah ${a.size} gambar)`);
