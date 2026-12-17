/**
 * Penulisan keluaran crawler: results.json, ringkasan.md (isu per halaman), evidence.json dan evidence.md (klik aman).
 * Semua berkas ditulis ke folder --out yang berada di luar repo.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const sevOrder = { fail: 0, warn: 1, info: 2 };

/** Tulis results.json dan ringkasan.md, kembalikan hitungan total. */
export function writeSummary(out, results, { flags, base, viewports }) {
  // Judul harus unik per rute (R-39): bandingkan hanya satu role/viewport agar tidak terhitung berulang
  const titleOwner = new Map();
  for (const r of results) {
    if (!r.facts || r.role !== "owner" || r.viewport !== viewports[0]) continue;
    const key = r.facts.title;
    const route = r.path.split("?")[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id");
    const list = titleOwner.get(key) ?? new Set();
    list.add(route);
    titleOwner.set(key, list);
  }
  const duplicateTitles = [...titleOwner.entries()].filter(([t, routes]) => t && routes.size > 1).map(([t, routes]) => ({ title: t, routes: [...routes] }));

  writeFileSync(join(out, "results.json"), JSON.stringify({ base, flags, viewports, duplicateTitles, results }, null, 2));

  let fail = 0;
  let warn = 0;
  const byKind = new Map();
  const lines = ["# Hasil crawl QA", "", `Base: ${base}`, `Halaman diperiksa: ${results.length}`, "", "Bendera: " + Object.entries(flags).filter(([, v]) => v).map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(", "), ""];
  const bad = [];
  for (const r of results) {
    const issues = [...r.issues].sort((a, b) => (sevOrder[a.severity] ?? 3) - (sevOrder[b.severity] ?? 3));
    const nFail = issues.filter((i) => i.severity === "fail").length + (r.consoleErrors?.length ?? 0) + (r.badResponses?.length ?? 0);
    const nWarn = issues.filter((i) => i.severity === "warn").length;
    fail += nFail;
    warn += nWarn;
    for (const i of issues) {
      if (i.severity === "info" && !/^(axe-incomplete|inject-|kaca-jumlah)/.test(i.kind)) continue;
      const k = `${i.severity}|${i.kind}`;
      byKind.set(k, (byKind.get(k) ?? 0) + 1);
    }
    if (nFail || nWarn) bad.push({ r, issues });
  }
  lines.push(`Isu berat: ${fail}; peringatan: ${warn}`, "", "## Rekap per jenis", "", "| Tingkat | Jenis | Halaman |", "| --- | --- | --- |");
  for (const [k, n] of [...byKind.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const [sev, kind] = k.split("|");
    lines.push(`| ${sev} | ${kind} | ${n} |`);
  }
  if (duplicateTitles.length) {
    lines.push("", "## Judul halaman tidak unik", "");
    for (const d of duplicateTitles) lines.push(`- "${d.title}": ${d.routes.join(", ")}`);
  }
  const metrics = results.filter((r) => r.metrics && (r.metrics.cls !== undefined || r.metrics.longTaskCount !== undefined));
  if (metrics.length) {
    const worst = [...metrics].sort((a, b) => (b.metrics.cls ?? 0) - (a.metrics.cls ?? 0)).slice(0, 5);
    const lt = metrics.reduce((a, r) => a + (r.metrics.longTaskCount ?? 0), 0);
    lines.push("", "## Metrik lab (bukan data lapangan)", "", `Halaman berukur: ${metrics.length}. CLS lab terburuk: ${worst.map((r) => `${r.metrics.cls} (${r.role}/${r.viewport}${r.path})`).join("; ")}. Total tugas panjang: ${lt}.`);
  }
  lines.push("", "## Per halaman", "");
  for (const { r, issues } of bad) {
    lines.push(`### ${r.role} / ${r.viewport} / ${r.path}${r.finalUrl && r.finalUrl !== r.path ? ` (menjadi ${r.finalUrl})` : ""}`);
    for (const i of issues) if (i.severity !== "info") lines.push(`- [${i.severity}] [${i.kind}] ${i.detail}`);
    for (const c of new Set(r.consoleErrors ?? [])) lines.push(`- [berat] [konsol] ${c}`);
    for (const b of new Set(r.badResponses ?? [])) lines.push(`- [berat] [http] ${b}`);
    lines.push("");
  }
  writeFileSync(join(out, "ringkasan.md"), lines.join("\n"));
  return { fail, warn, pages: results.length };
}

/** evidence.json dan evidence.md untuk mode klik aman. Baris "no-effect" menjadi daftar R-26. */
export function writeEvidence(out, evidence, { base }) {
  writeFileSync(join(out, "evidence.json"), JSON.stringify({ base, generatedFor: "R-35 / R-26", lines: evidence }, null, 2));
  const count = (s) => evidence.filter((e) => e.status === s).length;
  const lines = [
    "# Bukti klik (R-35)",
    "",
    `Base: ${base}`,
    `Baris bukti: ${evidence.length}; ok ${count("ok")}, peringatan ${count("warn")}, gagal ${count("fail")}, tanpa efek ${count("no-effect")}, dilewati ${count("skipped")}`,
    "",
    "Penulisan ke server (non-GET ke /api) selalu diblokir selama klik. Tombol destruktif hanya sampai dialog konfirmasi lalu \"Batal\".",
    "",
  ];
  const section = (title, rows) => {
    lines.push(`## ${title} (${rows.length})`, "");
    for (const e of rows) lines.push(`- ${e.role} / ${e.viewport} / ${e.path} / ${e.scope}: ${e.control.role} "${e.control.name}"${e.control.href ? ` -> ${e.control.href}` : ""}: ${e.effect}${e.detail ? ` [${e.detail}]` : ""}`);
    lines.push("");
  };
  section("Gagal", evidence.filter((e) => e.status === "fail"));
  section("Daftar R-26: kontrol tanpa efek yang teramati", evidence.filter((e) => e.status === "no-effect"));
  section("Peringatan", evidence.filter((e) => e.status === "warn"));
  section("Dilewati", evidence.filter((e) => e.status === "skipped"));
  lines.push("## Ok (ringkas per role dan viewport)", "", "| Role | Viewport | Ok |", "| --- | --- | --- |");
  const tally = new Map();
  for (const e of evidence.filter((x) => x.status === "ok")) tally.set(`${e.role}|${e.viewport}`, (tally.get(`${e.role}|${e.viewport}`) ?? 0) + 1);
  for (const [k, n] of [...tally.entries()].sort()) lines.push(`| ${k.split("|")[0]} | ${k.split("|")[1]} | ${n} |`);
  writeFileSync(join(out, "evidence.md"), lines.join("\n"));
}
