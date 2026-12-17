/**
 * Penjaga keputusan #63: tidak ada kotak konfirmasi/prompt/alert bawaan browser di apps/web/src.
 * Gunakan useConfirm() (components/ui/confirm-dialog.tsx) untuk konfirmasi dan isian alasan, dan toast untuk pemberitahuan.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** apps/web/src */
const SRC = fileURLToPath(new URL("../src", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Pemanggilan bawaan browser: window./globalThis./self. + confirm|prompt|alert, atau alert( telanjang. */
export function findNativeDialogCalls(code: string): string[] {
  const clean = stripComments(code);
  const hits: string[] = [];
  const qualified = /\b(?:window|globalThis|self|top|parent)\s*(?:\.|\?\.|\[\s*["'])\s*(confirm|prompt|alert)\b/g;
  for (const m of clean.matchAll(qualified)) hits.push(m[0]);
  for (const m of clean.matchAll(/(?<![.\w$])alert\s*\(/g)) hits.push(m[0]);
  // confirm( / prompt( telanjang hanya sah dari useConfirm(); selain itu berarti memanggil bawaan browser
  if (!/\buseConfirm\b/.test(clean)) for (const m of clean.matchAll(/(?<![.\w$])(?:confirm|prompt)\s*\((?!\s*\)\s*:)/g)) hits.push(m[0]);
  return hits;
}

describe("tanpa kotak dialog bawaan browser", () => {
  it("tidak ada window.confirm/prompt/alert atau confirm(/prompt(/alert( di apps/web/src", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const hits = findNativeDialogCalls(readFileSync(file, "utf8"));
      if (hits.length) offenders.push(`${relative(SRC, file)}: ${hits.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("pemindai mengenali pola yang dilarang", () => {
    expect(findNativeDialogCalls('if (window.confirm("x")) go();')).toHaveLength(1);
    expect(findNativeDialogCalls('window.prompt("alasan")')).toHaveLength(1);
    expect(findNativeDialogCalls('globalThis.alert("x")')).toHaveLength(1);
    expect(findNativeDialogCalls('alert("x")')).toHaveLength(1);
    expect(findNativeDialogCalls('if (confirm("x")) go();')).toHaveLength(1);
    expect(findNativeDialogCalls('const r = prompt("x");')).toHaveLength(1);
  });

  it("pemindai membiarkan pemakaian sah", () => {
    expect(findNativeDialogCalls('const { confirm } = useConfirm(); await confirm({ title: "x" });')).toEqual([]);
    expect(findNativeDialogCalls("await install.prompt();")).toEqual([]);
    expect(findNativeDialogCalls("// window.confirm dilarang\nconst a = 1;")).toEqual([]);
    expect(findNativeDialogCalls("/* alert(1) */ const a = 1;")).toEqual([]);
  });
});
