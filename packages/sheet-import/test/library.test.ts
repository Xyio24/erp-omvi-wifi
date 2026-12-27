/**
 * Bagian pustaka yang tidak butuh database: digest, pemilihan berkas sumber, pengenalan berkas, periode compare,
 * teks wording, dan angka penting. Semua data sintetis.
 */
import { SHEET_IMPORT_CATALOG, SHEET_IMPORT_STEPS } from "@omvi/core";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  checkSources,
  CLI_WORDING,
  describeWorkbook,
  digestJson,
  ImportInputError,
  pickBooks,
  prepareStep,
  resolveCompareRange,
  WEB_WORDING,
  workbookFrom,
  type PrepareInput,
  type Workbook,
} from "../src";
import { figuresOf } from "../src/figures";
import { Issues } from "../src/issues";
import { extractCash } from "../src/cash/extract";
import { extractPayments } from "../src/payments/extract";
import { extractStock } from "../src/stock/extract";
import { cashWorkbook, customerWorkbooks, FINANCE_TODAY, ONT_PASS, ONT_USER, paymentWorkbook, stockWorkbook, TEST_REFERENCE } from "../src/testing";

const noDb = () => {
  throw new Error("database tidak boleh dipakai langkah ini");
};

describe("digest", () => {
  it("kanonik: urutan kunci, Map, Set, dan Date tidak mengubah hasil", () => {
    const a = { b: 1, a: [new Date("2026-06-15T00:00:00Z"), new Map([["y", 2], ["x", 1]]), new Set(["q", "p"])], z: undefined };
    const b = { a: [new Date("2026-06-15T00:00:00Z"), new Map([["x", 1], ["y", 2]]), new Set(["p", "q"])], b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(digestJson(a)).toBe(digestJson(b));
    expect(digestJson({ b: 2 })).not.toBe(digestJson({ b: 1 }));
  });

  it("planDigest berubah bila masukan simulasi berubah dan tetap bila tidak", async () => {
    const fx = customerWorkbooks();
    const input = (over: Partial<PrepareInput> = {}, books: Workbook[] = [fx.das, fx.dbAll]): PrepareInput => ({
      step: "topology",
      books,
      db: noDb,
      update: false,
      today: "2026-06-15",
      options: { mapCenter: TEST_REFERENCE },
      secrets: { encryptPppoePassword: null, encryptSecret: null },
      wording: WEB_WORDING,
      ...over,
    });
    const base = (await prepareStep(input())).planDigest;
    expect((await prepareStep(input())).planDigest).toBe(base);
    expect((await prepareStep(input({ update: true }))).planDigest).not.toBe(base);
    expect((await prepareStep(input({ today: "2026-06-16" }))).planDigest).not.toBe(base);
    expect((await prepareStep(input({ options: { mapCenter: { lat: -6.2, lng: 106.8 } } }))).planDigest).not.toBe(base);
    expect((await prepareStep(input({ options: { mapCenter: TEST_REFERENCE, oltName: "OLT Lain" } }))).planDigest).not.toBe(base);
    expect((await prepareStep(input({ secrets: { encryptPppoePassword: null, encryptSecret: (p) => p } }))).planDigest).not.toBe(base);

    // Isi sheet berubah: satu sel RK diganti
    const changed = customerWorkbooks({ odpOverrides: { "TSTM 1.2.3.1.1": { S: 7 } } });
    expect((await prepareStep(input({}, [changed.das, changed.dbAll]))).planDigest).not.toBe(base);
  });
});

describe("pickBooks dan checkSources", () => {
  const fx = customerWorkbooks();

  it("mengenali sumber lengkap dan melaporkan tab yang kurang", () => {
    expect(checkSources("topology", [fx.das, fx.dbAll]).ok).toBe(true);
    const missing = checkSources("topology", [fx.das]);
    expect(missing.ok).toBe(false);
    expect(missing.missing.map((m) => m.tab)).toEqual(expect.arrayContaining(["DB RK", "DB ODP"]));
    expect(() => pickBooks("topology", [fx.das])).toThrow(ImportInputError);
  });

  it("berkas ganda: ImportInputError ambiguous dengan pesan web tanpa petunjuk CLI", () => {
    const dup = { ...fx.dbAll, file: "salinan.xlsx" };
    try {
      pickBooks("topology", [fx.das, fx.dbAll, dup]);
      throw new Error("seharusnya gagal");
    } catch (e) {
      expect(e).toBeInstanceOf(ImportInputError);
      const err = e as ImportInputError;
      expect(err.kind).toBe("ambiguous");
      expect(err.message).toContain("Sisakan satu file");
      expect(err.webMessage).not.toContain("Sisakan satu file");
      expect(err.info.files).toContain("salinan.xlsx");
    }
    expect(checkSources("topology", [fx.das, fx.dbAll, dup]).ambiguous).toContain("ganda");
  });

  it("struktur kolom berubah: pesan CLI menyebut skrip, pesan web tidak", async () => {
    const broken = customerWorkbooks({ brokenActiveHeader: true });
    try {
      await prepareStep({
        step: "customers",
        books: [broken.das, broken.dbAll],
        db: () => ({ db: {} as never }),
        update: false,
        today: "2026-06-15",
        options: { mapCenter: TEST_REFERENCE, cycleDays: 30 },
        secrets: { encryptPppoePassword: null, encryptSecret: null },
        wording: WEB_WORDING,
      });
      throw new Error("seharusnya gagal");
    } catch (e) {
      const err = e as ImportInputError;
      expect(err).toBeInstanceOf(ImportInputError);
      expect(err.kind).toBe("structure");
      expect(err.message).toContain("skrip migrasi");
      expect(err.webMessage).not.toContain("skrip");
    }
  });

  it("compare: cukup satu sumber, dan tiap langkah tulis punya sumber di katalog", () => {
    expect(checkSources("compare", [cashWorkbook()]).ok).toBe(true);
    expect(checkSources("compare", []).ok).toBe(false);
    for (const step of SHEET_IMPORT_STEPS) expect(SHEET_IMPORT_CATALOG[step].sources.length).toBeGreaterThan(0);
  });

  it("describeWorkbook mengenali jenis export dari nama tab, bukan nama berkas", () => {
    const d = describeWorkbook(workbookFrom("apa-saja.xlsx", { CASH: [[1]], TRANSFER: [[1]], "Tab Lain": [[1], [2]] }));
    expect(d.kinds).toEqual(["LOG_UANG"]);
    expect(d.recognizedTabs).toEqual(["CASH", "TRANSFER"]);
    expect(d.tabs).toEqual([
      { name: "CASH", rows: 1 },
      { name: "TRANSFER", rows: 1 },
      { name: "Tab Lain", rows: 2 },
    ]);
    expect(describeWorkbook(workbookFrom("kosong.xlsx", { Lain: [[1]] })).kinds).toEqual([]);
  });
});

describe("periode compare", () => {
  const now = new Date("2026-06-15T05:00:00Z");

  it("bawaan 7 hari terakhir; from tanpa to berakhir di tanggal acuan", () => {
    const def = resolveCompareRange({}, now);
    expect(def).toMatchObject({ ok: true, today: "2026-06-15" });
    if (def.ok) expect(def.to).toBe("2026-06-15");
    const fromOnly = resolveCompareRange({ from: "2026-06-01" }, now);
    expect(fromOnly).toMatchObject({ ok: true, from: "2026-06-01", to: "2026-06-15" });
  });

  it("menolak tanggal salah dan from setelah to dengan nama bidang yang diminta", () => {
    expect(resolveCompareRange({ from: "kemarin" }, now)).toEqual({ ok: false, message: "--from harus berbentuk YYYY-MM-DD (nilai: kemarin)." });
    expect(resolveCompareRange({ from: "2026-06-10", to: "2026-06-01" }, now)).toEqual({ ok: false, message: "--from tidak boleh setelah --to." });
    const web = resolveCompareRange({ from: "2026-06-10", to: "2026-06-01" }, now, { today: "Tanggal acuan", from: "Dari", to: "Sampai" });
    expect(web).toEqual({ ok: false, message: "Dari tidak boleh setelah Sampai." });
  });
});

describe("wording", () => {
  const HINTS = [/--[a-z]/, /migrate:sheets/, /LEGACY_/, /OMVI_ENCRYPTION/, /VITE_/, /data\//, /corepack|pnpm/, /skrip/];

  function allStrings(w: typeof WEB_WORDING): string[] {
    const out: string[] = [w.storageAdvice, w.referenceSource, w.encryptionMissing, w.stockKeyIssue, w.missingModelAdvice, w.paymentDiffAdvice, w.stockStatusAdvice, w.oltChoice];
    out.push(w.pppoeReportLine(true), w.pppoeReportLine(false), w.failures.sourceErrors, w.failures.sourceErrorsCash, w.failures.write("x"), w.stockCredentialLine(true), w.stockCredentialLine(false));
    out.push(...Object.values(w.failures.blocked));
    for (const state of ["provided", "empty-shared", "unique"] as const) {
      const issue = w.pppoeIssue(state);
      if (issue) out.push(issue.message);
    }
    return out;
  }

  it("WEB_WORDING tidak memuat petunjuk CLI", () => {
    for (const text of allStrings(WEB_WORDING)) for (const re of HINTS) expect(text, text).not.toMatch(re);
  });

  it("CLI_WORDING mempertahankan teks lama (dikunci juga oleh tes golden CLI)", () => {
    expect(CLI_WORDING.storageAdvice).toBe("Simpan di folder `data/` saja, jangan di-commit.");
    expect(CLI_WORDING.oltChoice).toBe('Ada lebih dari satu OLT di database. Pilih tujuan dengan --olt "Nama OLT".');
    expect(CLI_WORDING.pppoeIssue("empty-shared")?.message).toContain("LEGACY_PPPOE_PASSWORD kosong");
  });
});

describe("angka penting", () => {
  it("pembayaran: total uang dalam rupiah, tanpa nama atau telepon", () => {
    const issues = new Issues();
    const plan = extractPayments(paymentWorkbook(), issues, { today: FINANCE_TODAY });
    const { figures } = figuresOf("payments", plan, null);
    const money = figures.filter((f) => f.kind === "money");
    expect(money.length).toBeGreaterThan(0);
    expect(JSON.stringify(figures)).not.toMatch(/0812|Ibu |Bapak /);
  });

  it("kas: angka rencana berupa uang, tanpa keterangan transaksi atau nama orang", () => {
    const issues = new Issues();
    const plan = extractCash(cashWorkbook(), issues, { today: FINANCE_TODAY });
    const { figures } = figuresOf("cash", plan, null);
    expect(figures.some((f) => f.kind === "money")).toBe(true);
    expect(JSON.stringify(figures)).not.toMatch(/Dewi|Fee PSB|dropcore/);
  });

  it("stok: tidak memuat kredensial superadmin ONT", () => {
    const issues = new Issues();
    const plan = extractStock(stockWorkbook(), issues);
    expect(JSON.stringify(figuresOf("stock", plan, null))).not.toContain(ONT_PASS);
    expect(JSON.stringify(figuresOf("stock", plan, null))).not.toContain(ONT_USER);
  });
});
