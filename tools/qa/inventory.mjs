#!/usr/bin/env node
/**
 * Inventaris statis elemen interaktif JSX di apps/web/src dan peta penutupan R-35 (rencana redesain 9.4).
 *
 *   node tools/qa/inventory.mjs [--out <folder>] [--evidence <evidence.json,...>] [--map tools/qa/closure-map.json]
 *                               [--check] [--files <regex>] [--list <kind>]
 *
 * Mendaftar setiap Button, button, Link, a, Dialog, Tabs dan setiap elemen lain yang punya onClick, lengkap dengan
 * berkas, baris, label literal dan props utama. Dengan --check, setiap entri HARUS terpetakan ke salah satu:
 *   - baris bukti crawler (evidence.json, hanya status "ok": nama kontrol yang sama bila label itu UNIK di inventaris,
 *     atau pemetaan manual per berkas:baris),
 *   - langkah E2E (spec dan baris; label literal pada getByRole/getByText/getByLabel/... bila label itu UNIK),
 *   - baris UAT pemilik bertanggal.
 * Entri tanpa pemetaan = GAGAL (kode keluar 1). Pemetaan manual ada di tools/qa/closure-map.json (lihat docs/qa-tampilan.md).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OPTIONS = {
    root: { type: "string", default: "apps/web/src" },
    out: { type: "string" },
    evidence: { type: "string" },
    map: { type: "string", default: "tools/qa/closure-map.json" },
    check: { type: "boolean", default: false },
    files: { type: "string" },
    list: { type: "string" },
    "no-e2e": { type: "boolean", default: false },
};
// Sebagai modul yang diimpor (uji), argumen proses pemanggil tidak diurai
const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const args = isMain ? parseArgs({ options: OPTIONS }).values : { root: "apps/web/src", map: "tools/qa/closure-map.json", "no-e2e": false };

/** Jenis yang selalu didaftar; elemen lain hanya bila punya onClick. */
const PRIMARY = new Set(["Button", "button", "Link", "a", "Dialog", "Tabs"]);

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) acc.push(p);
  }
  return acc;
}

/** Dari indeks setelah nama tag, cari akhir tag pembuka. Mengembalikan { end, selfClosing } atau null. */
function scanOpeningTag(src, start) {
  let depth = 0; // kurung kurawal
  let i = start;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'") {
      // string atribut; di dalam kurung kurawal string JS juga diproses sama
      const q = c;
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === "\\") i++;
        i++;
      }
    } else if (c === "`") {
      i++;
      while (i < src.length && src[i] !== "`") {
        if (src[i] === "\\") i++;
        else if (src[i] === "$" && src[i + 1] === "{") {
          // lewati ekspresi dalam template
          let d = 1;
          i += 2;
          while (i < src.length && d > 0) {
            if (src[i] === "{") d++;
            else if (src[i] === "}") d--;
            i++;
          }
          continue;
        }
        i++;
      }
    } else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === "/" && src[i + 1] === "/" && depth > 0) {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*" && depth > 0) {
      const e = src.indexOf("*/", i + 2);
      i = e < 0 ? src.length : e + 1;
    } else if (depth === 0 && c === "/" && src[i + 1] === ">") return { end: i + 2, selfClosing: true };
    else if (depth === 0 && c === ">" && src[i - 1] !== "=") return { end: i + 1, selfClosing: false };
    else if (depth === 0 && (c === ";" || c === "\n" && false)) return null;
    i++;
    if (i - start > 6000) return null;
  }
  return null;
}

/** Teks literal anak sampai penutup tag sejenis; ekspresi {...} dibuang kecuali string literal. */
function childrenText(src, from, name) {
  const open = new RegExp(`<${name.replace(".", "\\.")}(?=[\\s>/])`, "g");
  const close = `</${name}>`;
  let depth = 1;
  let i = from;
  let end = -1;
  while (i < src.length && i - from < 4000) {
    const nextClose = src.indexOf(close, i);
    if (nextClose < 0) break;
    open.lastIndex = i;
    const m = open.exec(src);
    if (m && m.index < nextClose) {
      depth++;
      i = m.index + 1;
    } else {
      depth--;
      if (depth === 0) {
        end = nextClose;
        break;
      }
      i = nextClose + close.length;
    }
  }
  if (end < 0) return "";
  const raw = src.slice(from, end);
  let out = "";
  let d = 0;
  let expr = "";
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k];
    if (c === "{") {
      d++;
      if (d === 1) expr = "";
      else expr += c;
    } else if (c === "}") {
      d--;
      if (d === 0) {
        const lit = expr.trim().match(/^["'`]([^"'`$]*)["'`]$/);
        out += lit ? lit[1] : "…";
      } else expr += c;
    } else if (d > 0) expr += c;
    else out += c;
  }
  return out.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

const attr = (attrs, name) => {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)'|\\{\\s*["'\`]([^"'\`$]*)["'\`]\\s*\\})`));
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};
const hasAttr = (attrs, name) => new RegExp(`(?:^|\\s)${name}(?:=|\\s|$)`).test(attrs);

/**
 * Komentar (// dan /* *\/, termasuk {/* *\/} di JSX) diganti spasi dengan baris baru tetap, supaya teks seperti
 * "tautan <a href>" atau "<Link>" di JSDoc tidak tercatat sebagai kontrol dan nomor baris tidak bergeser.
 * Isi string ('...', "...", `...`) dilewati. String ' dan " tidak melewati baris baru (JS tidak mengizinkannya),
 * jadi apostrof di teks JSX paling jauh mengacaukan satu baris. `//` hanya komentar bila tidak didahului ":"
 * (URL "https://..." di teks JSX).
 */
export function blankComments(src) {
  const out = src.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i += 2;
      else if (c === quote || (c === "\n" && quote !== "`")) {
        quote = null;
        i++;
      } else i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "/" && src[i + 1] === "/" && src[i - 1] !== ":") {
      const end = src.indexOf("\n", i);
      const stop = end < 0 ? src.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    i++;
  }
  return out.join("");
}

export function scanFile(file, original) {
  const src = blankComments(original);
  const entries = [];
  const lineAt = (idx) => src.slice(0, idx).split("\n").length;
  const tag = /<([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)?)(?=[\s>/])/g;
  let m;
  while ((m = tag.exec(src))) {
    const name = m[1];
    const startIdx = m.index;
    // Lewati generik TypeScript dan perbandingan: tag pembuka JSX didahului karakter pembuka ekspresi atau spasi/baris baru
    const prev = src.slice(Math.max(0, startIdx - 3), startIdx).replace(/\s+$/, "").slice(-1);
    if (prev && /[A-Za-z0-9_$\])]/.test(prev) && src[startIdx - 1] !== " " && src[startIdx - 1] !== "\n") continue;
    const scan = scanOpeningTag(src, startIdx + m[0].length);
    if (!scan) continue;
    const attrs = src.slice(startIdx + m[0].length, scan.end);
    const hasOnClick = /(?:^|\s)onClick=/.test(attrs);
    if (!PRIMARY.has(name) && !hasOnClick) continue;
    const label = attr(attrs, "aria-label") ?? attr(attrs, "title") ?? (scan.selfClosing ? "" : childrenText(src, scan.end, name)) ?? "";
    entries.push({
      file,
      line: lineAt(startIdx),
      kind: name,
      onClick: hasOnClick,
      label: (label || "").slice(0, 80),
      ariaLabel: attr(attrs, "aria-label"),
      to: attr(attrs, "to") ?? attr(attrs, "href"),
      variant: attr(attrs, "variant"),
      type: attr(attrs, "type"),
      disabled: hasAttr(attrs, "disabled"),
    });
    tag.lastIndex = startIdx + m[0].length;
  }
  return entries;
}

export function buildInventory(root = args.root) {
  const entries = [];
  const base = resolve(REPO, root);
  for (const f of walk(base)) {
    const rel = relative(REPO, f).replaceAll("\\", "/");
    if (args.files && !new RegExp(args.files).test(rel)) continue;
    entries.push(...scanFile(rel, readFileSync(f, "utf8")));
  }
  return entries;
}

/** Hitung onClick= mentah (bukan per elemen) untuk dibandingkan dengan hitungan rencana. */
function rawCounts(root) {
  const base = resolve(REPO, root);
  let onClick = 0;
  for (const f of walk(base)) onClick += (readFileSync(f, "utf8").match(/\sonClick=/g) ?? []).length;
  return { onClick };
}

// ---------------------------------------------------------------------------
// Pemetaan penutupan
// ---------------------------------------------------------------------------
const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Baris bukti yang boleh menutup entri: hanya status "ok" (fail, warn, no-effect dan skipped adalah temuan, bukan penutupan). */
export function evidenceByName(lines) {
  const byName = new Map();
  for (const l of lines) {
    if (l.status !== "ok") continue;
    const k = norm(l.control?.name);
    if (!k) continue;
    if (!byName.has(k)) byName.set(k, l);
  }
  return byName;
}

function loadEvidence(list) {
  const lines = [];
  for (const f of list) {
    const json = JSON.parse(readFileSync(resolve(f), "utf8"));
    lines.push(...(json.lines ?? []));
  }
  return evidenceByName(lines);
}

/** Label yang boleh dipakai pencocokan otomatis: tidak kosong, bukan ekspresi dinamis ("…") dan bukan satu karakter. */
const usableLabel = (label) => {
  const k = norm(label);
  return k.length >= 2 && k.replaceAll("…", "").trim().length >= 2 ? k : "";
};

/**
 * Label literal yang dipakai pemanggilan locator spec E2E: getByRole("...", { name: "X" }), getByText("X"),
 * getByLabel("X"), getByPlaceholder("X"), getByTitle("X"). `name: "X"` lepas (data fixture seperti
 * `name: "Pelanggan Contoh"`) TIDAK dihitung.
 */
export const E2E_LOCATOR = /(?:getByRole\(\s*"[^"]+"\s*,\s*\{[^}]*?\bname:\s*|getByText\(\s*|getByLabel\(\s*|getByPlaceholder\(\s*|getByTitle\(\s*)"([^"]{2,80})"/g;

export function e2eLabelsFromSource(file, text, map = new Map()) {
  text.split("\n").forEach((line, idx) => {
    for (const m of line.matchAll(E2E_LOCATOR)) {
      const k = norm(m[1]);
      if (!map.has(k)) map.set(k, `${file}:${idx + 1}`);
    }
  });
  return map;
}

function loadE2eLabels() {
  const dir = resolve(REPO, "apps/e2e/tests");
  const map = new Map();
  if (!existsSync(dir)) return map;
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".spec.ts"))) e2eLabelsFromSource(f, readFileSync(join(dir, f), "utf8"), map);
  return map;
}

const globToRegex = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}$`);

/**
 * Pemetaan otomatis lewat label hanya berlaku untuk label yang UNIK di seluruh inventaris. Label yang dipakai banyak
 * elemen ("Simpan", "Batal") tidak membuktikan elemen mana yang diuji; entri itu harus dipetakan per berkas:baris
 * (closure-map.json "entries") atau lewat aturan per berkas. Baris bukti non-ok tidak pernah menutup entri.
 */
export function applyMap(entries, evidence, e2e, mapFile, { noE2e = false, mapData = null, reportStale = false } = {}) {
  const labelCount = new Map();
  for (const e of entries) {
    const k = usableLabel(e.label);
    if (k) labelCount.set(k, (labelCount.get(k) ?? 0) + 1);
  }
  const map = mapData ?? (existsSync(resolve(REPO, mapFile)) ? JSON.parse(readFileSync(resolve(REPO, mapFile), "utf8")) : { rules: [], entries: {} });
  const rules = (map.rules ?? []).map((r) => ({ ...r, re: globToRegex(r.files) }));
  const problems = [];
  for (const r of map.rules ?? []) {
    if (!["crawler", "e2e", "uat"].includes(r.via)) problems.push(`aturan "${r.files}": via harus crawler, e2e atau uat`);
    if (!r.ref) problems.push(`aturan "${r.files}": ref (role dan keadaan yang mencapai kontrol) wajib`);
    if (r.via === "uat" && !/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? "")) problems.push(`aturan "${r.files}": baris UAT wajib bertanggal (YYYY-MM-DD)`);
  }
  const result = [];
  for (const e of entries) {
    const key = `${e.file}:${e.line}`;
    let m = null;
    const manual = map.entries?.[key];
    if (manual) m = { via: manual.via, ref: manual.ref, date: manual.date, source: "peta" };
    const label = usableLabel(e.label);
    const unique = label && labelCount.get(label) === 1;
    if (!m && unique) {
      const ev = evidence?.get(label);
      if (ev) m = { via: "crawler", ref: `${ev.role}/${ev.viewport}${ev.path} ${ev.control.role} "${ev.control.name}"`, source: "bukti" };
    }
    if (!m && unique && !noE2e) {
      const hit = e2e.get(label);
      if (hit) m = { via: "e2e", ref: hit, source: "spec" };
    }
    if (!m) {
      const rule = rules.find((r) => r.re.test(e.file));
      if (rule) m = { via: rule.via, ref: rule.ref, date: rule.date, source: "aturan" };
    }
    result.push({ ...e, mapped: m, ambiguousLabel: Boolean(label) && !unique });
  }
  // Kunci berkas:baris yang tidak menunjuk entri inventaris: baris bergeser, kontrol dihapus, atau kontrol yang
  // sengaja dicatat walau tidak dipindai (mis. "Coba lagi" di ErrorState). Dilaporkan untuk ditinjau, tidak menggagalkan
  // --check; tanpa daftar ini kunci lama diam saja sementara kontrolnya muncul lagi sebagai belum terpetakan.
  // reportStale: awalan akar yang dipindai penuh (mis. "apps/web/src"); kunci di luar akar itu tidak dinilai
  const stale = [];
  if (reportStale) {
    const live = new Set(entries.map((e) => `${e.file}:${e.line}`));
    const root = `${String(reportStale).replace(/\/+$/, "")}/`;
    for (const key of Object.keys(map.entries ?? {})) if (key.startsWith(root) && !live.has(key)) stale.push(key);
  }
  return { result, problems, stale };
}

// ---------------------------------------------------------------------------
if (isMain) {
  const entries = buildInventory();
  const kinds = new Map();
  for (const e of entries) kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1);
  const raw = rawCounts(args.root);
  const evidenceFiles = args.evidence ? args.evidence.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const evidence = evidenceFiles.length ? loadEvidence(evidenceFiles) : new Map();
  // Kunci basi hanya bisa dinilai bila seluruh akar dipindai (tanpa --files)
  const { result, problems, stale } = applyMap(entries, evidence, loadE2eLabels(), args.map, { noE2e: args["no-e2e"], reportStale: args.files ? false : args.root.replaceAll("\\", "/") });

  const lines = ["# Inventaris elemen interaktif dan peta penutupan R-35", "", `Akar: ${args.root}; entri: ${entries.length}; onClick mentah: ${raw.onClick}`, "", "| Jenis | Jumlah |", "| --- | --- |"];
  for (const [k, n] of [...kinds.entries()].sort((a, b) => b[1] - a[1])) lines.push(`| ${k} | ${n} |`);
  const bySource = new Map();
  for (const r of result) {
    const k = r.mapped ? `${r.mapped.via} (${r.mapped.source})` : "TIDAK TERPETAKAN";
    bySource.set(k, (bySource.get(k) ?? 0) + 1);
  }
  lines.push("", "## Pemetaan", "", "| Pemetaan | Jumlah |", "| --- | --- |");
  for (const [k, n] of [...bySource.entries()].sort()) lines.push(`| ${k} | ${n} |`);
  const ambiguous = result.filter((r) => !r.mapped && r.ambiguousLabel).length;
  if (ambiguous) lines.push("", `${ambiguous} entri belum terpetakan memakai label yang dipakai banyak elemen: pemetaan label otomatis hanya untuk label unik, petakan per berkas:baris di closure-map.json.`);
  for (const p of problems) lines.push("", `Masalah peta: ${p}`);
  const unmapped = result.filter((r) => !r.mapped);
  const byFile = new Map();
  for (const r of unmapped) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  lines.push("", `## Belum terpetakan (${unmapped.length})`, "");
  for (const [file, list] of [...byFile.entries()].sort()) lines.push(`- ${file} (${list.length}): ${list.slice(0, 12).map((r) => `${r.line} ${r.kind}${r.label ? ` "${r.label.slice(0, 24)}"` : ""}`).join(", ")}${list.length > 12 ? ", ..." : ""}`);
  lines.push("", `## Kunci peta tanpa entri inventaris (${stale.length})`, "");
  lines.push("Tinjau: baris bergeser atau kontrol dihapus (hapus atau pindahkan kuncinya), atau kontrol yang sengaja dicatat walau tidak dipindai.", "");
  for (const key of stale) lines.push(`- ${key}`);

  console.log(lines.slice(0, 20 + kinds.size).join("\n"));
  if (args.list) for (const r of result.filter((x) => x.kind === args.list)) console.log(`${r.file}:${r.line} ${r.kind} "${r.label}" ${r.mapped ? `-> ${r.mapped.via}` : "(belum)"}`);
  if (args.out) {
    mkdirSync(resolve(args.out), { recursive: true });
    writeFileSync(join(resolve(args.out), "inventory.json"), JSON.stringify({ counts: Object.fromEntries(kinds), rawOnClick: raw.onClick, entries: result }, null, 2));
    writeFileSync(join(resolve(args.out), "closure-report.md"), lines.join("\n"));
    console.log(`\nDitulis: ${join(resolve(args.out), "closure-report.md")}`);
  }
  if (args.check) {
    if (unmapped.length || problems.length) {
      console.error(`\nGAGAL: ${unmapped.length} entri tanpa pemetaan, ${problems.length} masalah peta.`);
      process.exit(1);
    }
    console.log("\nLULUS: semua entri terpetakan.");
  }
}
