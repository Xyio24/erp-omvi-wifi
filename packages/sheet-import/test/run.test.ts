/**
 * Orkestrasi langkah impor (run.ts) terhadap PostgreSQL asli: urutan lengkap topologi sampai stok di satu
 * transaksi luar yang di-rollback (apply menjadi savepoint, persis seperti dijalankan API web), digest simulasi
 * sama dengan digest simpan, wording web tanpa petunjuk CLI, dan jalur CLI (runImportStep) sama dengan jalur web
 * (prepareStep lalu executeStep). Dilewati bila database tidak bisa dihubungi. Semua data fiktif.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { count, createDb, createSecretBox, eq, seedDatabase, type Db, type DbOrTx } from "@omvi/db";
import { areas, customers, olts } from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import {
  CLI_WORDING,
  executeStep,
  prepareStep,
  runImportStep,
  WEB_WORDING,
  type RunStepOutput,
  type Secrets,
  type StepId,
  type Workbook,
  type Wording,
} from "../src";
import { cashWorkbook, customerWorkbooks, leadWorkbook, paymentWorkbook, stockWorkbook, TEST_REFERENCE, woWorkbook } from "../src/testing";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const conn = process.env.DATABASE_URL ? createDb({ max: 2, applicationName: "omvi-sheet-import-run-test" }) : null;
const reachable = conn
  ? await conn.pool.query("select 1").then(
      () => true,
      () => false,
    )
  : false;
afterAll(() => conn?.pool.end());

class Rollback extends Error {}

/** Jalankan di transaksi yang selalu di-rollback; galat asli (mis. kegagalan assert) diteruskan apa adanya. */
async function inRollback(fn: (tx: DbOrTx) => Promise<void>) {
  try {
    await conn!.db.transaction(async (tx) => {
      await seedDatabase(tx as unknown as Db);
      await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

const TODAY = "2026-06-15";
const ORDER: Exclude<StepId, "compare">[] = ["topology", "customers", "leads", "work-orders", "payments", "cash", "stock"];

const box = createSecretBox(randomBytes(32).toString("base64"));
const secrets: Secrets = { encryptPppoePassword: () => box.encrypt("sandi-uji-fiktif"), encryptSecret: (p) => box.encrypt(p), pppoeState: "provided" };

function booksFor(step: StepId): Workbook[] {
  const base = customerWorkbooks();
  switch (step) {
    case "topology":
    case "customers":
      return [base.das, base.dbAll, ...(base.stock ? [base.stock] : [])];
    case "leads":
      return [leadWorkbook()];
    case "work-orders":
      return [woWorkbook()];
    case "payments": {
      // LOG Payment lengkap + tab DB Pelanggan Active (pasangan wajib langkah ini)
      const pay = paymentWorkbook();
      const active = base.dbAll.sheets.get("DB Pelanggan Active")!;
      return [{ ...pay, sheets: new Map([...pay.sheets, ["DB Pelanggan Active", active]]) }];
    }
    case "cash":
      return [cashWorkbook()];
    case "stock":
      return [stockWorkbook()];
    case "compare": {
      const noStock = customerWorkbooks({ withoutStock: true });
      return [noStock.das, noStock.dbAll, cashWorkbook(), stockWorkbook()];
    }
  }
}

const run = (tx: DbOrTx, step: StepId, apply: boolean, wording: Wording = CLI_WORDING, extra: { update?: boolean } = {}) =>
  runImportStep({
    step,
    books: booksFor(step),
    db: () => ({ db: tx }),
    update: extra.update ?? false,
    today: TODAY,
    options: { mapCenter: TEST_REFERENCE },
    secrets,
    wording,
    now: new Date("2026-06-15T05:00:00Z"),
    apply,
  });

const CLI_HINTS: [RegExp, string][] = [
  [/(^|\s)--[a-z]+/m, "flag --"],
  [/migrate:sheets/, "migrate:sheets"],
  [/LEGACY_/, "LEGACY_"],
  [/OMVI_ENCRYPTION/, "OMVI_ENCRYPTION"],
  [/VITE_/, "VITE_"],
  [/\bdata\//, "data/"],
  [/corepack|pnpm/, "corepack/pnpm"],
  [/skrip migrasi/, "skrip migrasi"],
];

function textsOf(out: RunStepOutput): string[] {
  return [out.summary, out.markdown(new Date("2026-06-15T05:00:00Z")), ...out.issues.list.map((i) => i.message), out.failure ?? ""];
}

describe.skipIf(!reachable)("runImportStep terhadap database", () => {
  it("urutan lengkap: simulasi, wording web tanpa petunjuk CLI, simpan, lalu ulang tanpa perubahan", async () => {
    await inRollback(async (tx) => {
      for (const step of ORDER) {
        const dry = await run(tx, step, false);
        expect(dry.failure, `${step} dry-run: ${dry.failure}`).toBeNull();
        expect(dry.hasResult).toBe(true);
        expect(dry.committed).toBe(false);
        expect(dry.digest).toMatch(/^[0-9a-f]{64}$/);

        // Wording web pada keadaan database yang sama: tidak boleh ada petunjuk CLI di teks mana pun
        const web = await run(tx, step, false, WEB_WORDING);
        expect(web.failure, `${step} web: ${web.failure}`).toBeNull();
        for (const text of textsOf(web)) for (const [re, label] of CLI_HINTS) expect(text, `${step} memuat ${label}`).not.toMatch(re);
        // Data yang sama, hanya kalimat yang berbeda (digest ikut memuat kalimat, jadi dibandingkan hitungannya)
        expect(web.counts).toEqual(dry.counts);
        expect(web.writes).toBe(dry.writes);
        expect(web.issues.list.map((i) => i.severity)).toEqual(dry.issues.list.map((i) => i.severity));

        const saved = await run(tx, step, true);
        expect(saved.failure, `${step} apply: ${saved.failure}`).toBeNull();
        expect(saved.committed).toBe(true);
        expect(saved.dryRun).toBe(false);
        // Simulasi dan simpan pada keadaan yang sama menghasilkan digest yang sama (dasar tombol Simpan)
        expect(saved.digest, `${step}: digest simulasi harus sama dengan digest simpan`).toBe(dry.digest);
        expect(saved.planDigest).toBe(dry.planDigest);
        expect(saved.writes).toBeGreaterThan(0);

        // Diulang: tidak ada yang baru
        const again = await run(tx, step, false);
        expect(again.counts.reduce((n, c) => n + c.created, 0), `${step} ulang`).toBe(0);
        // Tombol Simpan tidak boleh ditawarkan untuk data yang sudah ada: diulang tanpa perubahan = 0 tulisan
        expect(again.writes, `${step} ulang: jumlah tulisan`).toBe(0);
      }

      const cmp = await run(tx, "compare", false);
      expect(cmp.failure).toBeNull();
      expect(cmp.compare?.sections.length).toBe(5);
    });
  });

  it("jalur web (prepareStep lalu executeStep) sama dengan jalur CLI (runImportStep)", async () => {
    await inRollback(async (tx) => {
      const now = new Date("2026-06-15T05:00:00Z");
      for (const step of ORDER) {
        const viaCli = await run(tx, step, false);
        const prepared = await prepareStep({
          step,
          books: booksFor(step),
          db: () => ({ db: tx }),
          update: false,
          today: TODAY,
          options: { mapCenter: TEST_REFERENCE },
          secrets,
          wording: CLI_WORDING,
          now,
        });
        const viaWeb = await executeStep(prepared, { apply: false, db: () => ({ db: tx }), now });
        expect(viaWeb.summary).toBe(viaCli.summary);
        expect(viaWeb.markdown(now)).toBe(viaCli.markdown(now));
        expect(viaWeb.digest).toBe(viaCli.digest);
        expect(viaWeb.planDigest).toBe(viaCli.planDigest);
        expect(viaWeb.files).toEqual(viaCli.files);
        // Dipakai langkah berikutnya
        await run(tx, step, true);
      }
    });
  });

  it("simulasi tidak menyimpan; langkah yang diblokir isi database tidak menyimpan apa pun", async () => {
    await inRollback(async (tx) => {
      const before = (await tx.select({ n: count() }).from(customers))[0]!.n;
      // Pelanggan tanpa topologi: ODP belum ada, diblokir
      const blocked = await run(tx, "customers", true);
      expect(blocked.blocked).toBe(true);
      expect(blocked.committed).toBe(false);
      expect(blocked.failure).toBe(CLI_WORDING.failures.blocked.customers);
      expect((await tx.select({ n: count() }).from(customers))[0]!.n).toBe(before);

      // Simulasi topologi lalu simpan: hanya simpan yang meninggalkan baris
      const dry = await run(tx, "topology", false);
      expect(dry.dryRun).toBe(true);
      const areaCount = async () => (await tx.select({ n: count() }).from(areas).where(eq(areas.shortCode, "TSTM")))[0]!.n;
      expect(await areaCount()).toBe(0);
      const saved = await run(tx, "topology", true);
      expect(saved.committed).toBe(true);
      expect(await areaCount()).toBe(1);
    });
  });

  it("lebih dari satu OLT: CLI melaporkan galat tulis, web menjadikannya isu error dengan petunjuk di halaman", async () => {
    await inRollback(async (tx) => {
      await tx.insert(olts).values([
        { name: "OLT Uji A", vendor: "ZTE", model: "C320" },
        { name: "OLT Uji B", vendor: "ZTE", model: "C320" },
      ]);
      const cli = await run(tx, "topology", false, CLI_WORDING);
      expect(cli.failure).toBe(`Gagal menulis ke database: ${CLI_WORDING.oltChoice}. Tidak ada yang disimpan.`);
      expect(cli.hasResult).toBe(false);

      const web = await run(tx, "topology", false, WEB_WORDING);
      expect(web.failure).toBe(WEB_WORDING.failures.blocked.topology);
      expect(web.issues.list.some((i) => i.severity === "error" && i.message === WEB_WORDING.oltChoice)).toBe(true);
      expect(web.committed).toBe(false);
    });
  });
});

describe("galat tulis", () => {
  const failing = { transaction: async () => { throw new Error("detail rahasia 0812-0000-0000"); } } as unknown as DbOrTx;

  it("memakai formatError bila diberikan sehingga isi galat tidak ikut keluar", async () => {
    const prepared = await prepareStep({
      step: "topology",
      books: booksFor("topology"),
      db: () => ({ db: failing }),
      update: false,
      today: TODAY,
      options: { mapCenter: TEST_REFERENCE },
      secrets,
      wording: WEB_WORDING,
    });
    const safe = await executeStep(prepared, { apply: true, db: () => ({ db: failing }), formatError: () => "kesalahan internal" });
    expect(safe.failure).toBe("Gagal menulis ke database: kesalahan internal. Tidak ada yang disimpan.");
    expect(safe.committed).toBe(false);

    const prepared2 = await prepareStep({ step: "topology", books: booksFor("topology"), db: () => ({ db: failing }), update: false, today: TODAY, options: { mapCenter: TEST_REFERENCE }, secrets, wording: CLI_WORDING });
    const raw = await executeStep(prepared2, { apply: true, db: () => ({ db: failing }) });
    expect(raw.failure).toContain("detail rahasia");
  });
});
