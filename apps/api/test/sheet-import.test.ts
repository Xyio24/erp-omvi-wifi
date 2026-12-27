/**
 * Menu Impor Data (API): akses, unggah, sesi, simulasi, laporan, dan kunci. Penyimpanan (apply) ada di
 * sheet-import-apply.test.ts. Semua data fiktif. Pembaca .xlsx dijalankan di proses anak sungguhan hanya di
 * blok "berkas jahat"; blok lain memakai pembaca yang sama di proses tes supaya cepat.
 */
import { count, eq, like, settings, sql } from "@omvi/db";
import { areas, auditLogs, odps } from "@omvi/db/schema";
import { SHEET_IMPORT_LIMITS, SHEET_IMPORT_LOCK_SETTING_KEY } from "@omvi/core";
import { parseWorkbookBytes } from "@omvi/sheet-import/parse";
import { hostileCases, workbookToXlsx, customerWorkbooks } from "@omvi/sheet-import/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { MemoryRateLimitStore, setRateLimitStore } from "../src/lib/rate-limit";
import { setParseOverride } from "../src/services/sheet-import/parse-host";
import { sessionStore, setSessionClock } from "../src/services/sheet-import/session-store";
import { invalidateStateMemo } from "../src/services/sheet-import/state";
import { inProcessParser, j, loadStep, makeImportUser, parkForeignFixtureArea, signIn, simulate, stepFiles, setLock, unparkForeignFixtureArea, type ImportUser, FIXTURE_TODAY } from "./sheet-import-helpers";

const L = SHEET_IMPORT_LIMITS;
const API = "/api/sheet-import";

let owner: ImportUser;
let superAdmin: ImportUser;
let admin: ImportUser;

beforeAll(async () => {
  // Area TSTM sisa berkas tes lain membuat simulasi topologi fixture tanpa tulisan: parkir selama berkas ini
  await parkForeignFixtureArea();
  owner = await makeImportUser("impor-owner@test.local", ["owner"]);
  superAdmin = await makeImportUser("impor-super@test.local", ["super_admin"]);
  admin = await makeImportUser("impor-admin@test.local", ["admin"]);
}, 120_000);

beforeEach(async () => {
  setRateLimitStore(new MemoryRateLimitStore());
  setSessionClock(undefined);
  sessionStore.reset();
  invalidateStateMemo();
  // Pembaca di proses tes (cepat); blok "berkas jahat" memakai proses anak sungguhan
  setParseOverride(inProcessParser);
  await db.delete(settings).where(eq(settings.key, SHEET_IMPORT_LOCK_SETTING_KEY));
});

afterAll(async () => {
  setParseOverride(undefined);
  setSessionClock(undefined);
  sessionStore.reset();
  await db.delete(settings).where(eq(settings.key, SHEET_IMPORT_LOCK_SETTING_KEY));
  await unparkForeignFixtureArea();
  await pool.end();
});

async function counts() {
  const [a] = await db.select({ n: count() }).from(areas);
  const [o] = await db.select({ n: count() }).from(odps);
  const [l] = await db.select({ n: count() }).from(auditLogs);
  return { areas: a!.n, odps: o!.n, audit: l!.n };
}

describe("akses", () => {
  it("admin ditolak 403 di semua route; anonim 401", async () => {
    const routes: [string, string][] = [
      ["GET", "/state"],
      ["POST", "/simulate"],
      ["POST", "/apply"],
      ["PUT", "/lock"],
      ["DELETE", "/session"],
    ];
    for (const [method, path] of routes) {
      expect((await admin.call(API + path, { method, body: method === "GET" ? undefined : {} })).status, `${method} ${path}`).toBe(403);
      const anon = await app.request(API + path, { method, headers: { origin: (await import("../src/env")).webOrigins[0]!, "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
      expect(anon.status, `anonim ${method} ${path}`).toBe(401);
    }
    expect((await admin.upload("a.xlsx", new Uint8Array([1]))).status).toBe(403);
  });

  it("owner dan super admin boleh membuka menu", async () => {
    for (const u of [owner, superAdmin]) {
      const res = await u.call(`${API}/state`);
      expect(res.status).toBe(200);
      const body = await j(res);
      expect(body.session).toBeNull();
      expect(body.lock.applyEnabled).toBe(false);
      expect(body.steps.map((s: { step: string }) => s.step)).toEqual(["topology", "customers", "leads", "work-orders", "payments", "cash", "stock", "compare"]);
    }
  });

  it("kunci penyimpanan tersembunyi: tidak ada di GET /api/settings dan tidak bisa ditulis lewat PUT /api/settings/:key", async () => {
    expect((await setLock(owner, true)).status).toBe(200);
    const all = await j(owner.call("/api/settings"));
    expect(Object.keys(all)).not.toContain(SHEET_IMPORT_LOCK_SETTING_KEY);
    const put = await owner.call(`/api/settings/${SHEET_IMPORT_LOCK_SETTING_KEY}`, { method: "PUT", body: { applyEnabled: true } });
    expect(put.status).toBe(400);
    const [row] = await db.select().from(settings).where(eq(settings.key, SHEET_IMPORT_LOCK_SETTING_KEY));
    expect(row).toBeDefined();
  });
});

describe("unggah", () => {
  it("menerima .xlsx sintetis: berkas dikenali dari nama tab, tanpa isi sel di jawaban", async () => {
    const [das] = stepFiles("topology");
    const res = await owner.upload(das!.name, das!.bytes);
    expect(res.status).toBe(201);
    const body = await j(res);
    expect(body.file).toMatchObject({ name: das!.name, kinds: ["DAS"] });
    expect(body.file.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(body.file.tabs.length).toBeGreaterThan(0);
    expect(body.state.session.files).toHaveLength(1);
    const topology = body.state.steps.find((s: { step: string }) => s.step === "topology");
    expect(topology.source.ok).toBe(false);
    expect(topology.source.missing.length).toBeGreaterThan(0);
  });

  it("menolak: bukan multipart, tanpa kolom file, ekstensi bukan .xlsx", async () => {
    expect((await owner.call(`${API}/files`, { method: "POST", body: { file: "x" } })).status).toBe(415);
    const empty = await owner.upload("kosong.xlsx", new Uint8Array(0));
    expect([415, 422]).toContain(empty.status);
    expect((await j(empty)).code).toBeDefined();
    const [das] = stepFiles("topology");
    const wrongExt = await owner.upload("data.xls", das!.bytes);
    expect(wrongExt.status).toBe(415);
    expect((await j(wrongExt)).code).toBe("not_xlsx");
  });

  it("batas ukuran: berkas 5 MB lebih satu byte ditolak file_too_large, badan jauh lebih besar ditolak body_too_large", async () => {
    const tooBig = await owner.upload("besar.xlsx", new Uint8Array(L.maxFileBytes + 1));
    expect(tooBig.status).toBe(413);
    expect((await j(tooBig)).code).toBe("file_too_large");
    const huge = await owner.upload("raksasa.xlsx", new Uint8Array(L.maxFileBytes + L.multipartOverheadBytes + 4096));
    expect(huge.status).toBe(413);
    expect((await j(huge)).code).toBe("body_too_large");
    // Berkas yang ditolak tidak membuat sesi impor
    expect((await j(owner.call(`${API}/state`))).session).toBeNull();
  });

  it("nama sama menggantikan berkas lama; batas 8 berkas; anggaran sel sesi", async () => {
    const [das] = stepFiles("topology");
    expect((await owner.upload(das!.name, das!.bytes)).status).toBe(201);
    expect((await owner.upload(das!.name, das!.bytes)).status).toBe(201);
    expect((await j(owner.call(`${API}/state`))).session.files).toHaveLength(1);

    for (let i = 0; i < L.maxFiles - 1; i++) expect((await owner.upload(`salinan-${i}.xlsx`, das!.bytes)).status).toBe(201);
    const ninth = await owner.upload("kesembilan.xlsx", das!.bytes);
    expect(ninth.status).toBe(422);
    expect((await j(ninth)).code).toBe("too_many_files");

    // Anggaran sel: pembaca palsu yang melaporkan hampir semua jatah sesi
    const budget = await makeImportUser("impor-anggaran@test.local", ["owner"]);
    setParseOverride(async (name) => ({ workbook: { file: name, sheets: new Map() }, cells: L.maxCellsPerSession - 10, sheetNames: [] }));
    expect((await budget.upload("a.xlsx", das!.bytes)).status).toBe(201);
    const over = await budget.upload("b.xlsx", das!.bytes);
    expect(over.status).toBe(422);
    expect((await j(over)).code).toBe("session_budget");
  });

  it("hapus berkas dan akhiri sesi: 404 untuk id yang tidak ada, sesi hilang dari memori", async () => {
    const [das] = stepFiles("topology");
    const up = await j(owner.upload(das!.name, das!.bytes));
    const missing = await owner.call(`${API}/files/00000000-0000-4000-8000-000000000001`, { method: "DELETE" });
    expect(missing.status).toBe(404);
    expect((await j(missing)).code).toBe("file_not_found");
    expect((await owner.call(`${API}/files/bukan-uuid`, { method: "DELETE" })).status).toBe(400);
    const after = await j(owner.call(`${API}/files/${up.file.id}`, { method: "DELETE" }));
    expect(after.session.files).toHaveLength(0);
    const ended = await j(owner.call(`${API}/session`, { method: "DELETE" }));
    expect(ended.session).toBeNull();
    expect(sessionStore.size).toBe(0);
  });

  it("pembatas laju per pengguna: unggahan ke-11 dalam 10 menit dijawab 429 rate_limited dengan Retry-After", async () => {
    const [das] = stepFiles("topology");
    for (let i = 0; i < L.rateLimits.upload; i++) expect((await owner.upload("laju.xlsx", das!.bytes)).status).toBe(201);
    const res = await owner.upload("laju.xlsx", das!.bytes);
    expect(res.status).toBe(429);
    expect((await j(res)).code).toBe("rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // Pengguna lain tidak terkena
    expect((await superAdmin.upload("laju.xlsx", das!.bytes)).status).toBe(201);
  });
});

describe("sesi impor", () => {
  it("satu sesi per pengguna: login baru membuang sesi lama dan isinya, login lama tidak membuang sesi login yang lebih baru", async () => {
    const [das] = stepFiles("topology");
    expect((await owner.upload(das!.name, das!.bytes)).status).toBe(201);
    expect(sessionStore.size).toBe(1);

    // Permintaan pertama dari login baru milik pengguna yang sama membuang sesi login lama: tidak ada sisa di memori
    const again = await signIn(owner.email);
    expect((await j(again.call(`${API}/state`))).session).toBeNull();
    expect(sessionStore.size).toBe(0);
    expect((await again.upload(das!.name, das!.bytes)).status).toBe(201);
    expect(sessionStore.size).toBe(1);

    // Login lama (mis. tab yang basi) tidak melihat sesi baru dan tidak boleh menghapusnya, juga lewat DELETE /session
    expect((await j(owner.call(`${API}/state`))).session).toBeNull();
    expect((await j(owner.call(`${API}/session`, { method: "DELETE" }))).session).toBeNull();
    expect(sessionStore.size).toBe(1);
    expect((await j(again.call(`${API}/state`))).session.files).toHaveLength(1);

    // Unggahan dari login lama juga tidak membuang sesi login baru: ditolak, berkas login baru tetap ada
    const stale = await owner.upload(das!.name, das!.bytes);
    expect(stale.status).toBe(409);
    expect((await j(stale)).code).toBe("session_superseded");
    expect(sessionStore.size).toBe(1);
    expect((await j(again.call(`${API}/state`))).session.files).toHaveLength(1);
  });

  it("keluar lalu masuk lagi berulang kali tidak menghabiskan jatah dua sesi server", async () => {
    const [das] = stepFiles("topology");
    let login = owner;
    for (let i = 0; i < 4; i++) {
      if (i > 0) login = await signIn(owner.email);
      const res = await login.upload(das!.name, das!.bytes);
      expect(res.status, `login ke-${i + 1}: ${await res.clone().text()}`).toBe(201);
      expect(sessionStore.size).toBe(1);
    }
    // Pengguna lain tetap punya jatahnya (dua sesi server)
    expect((await superAdmin.upload(das!.name, das!.bytes)).status).toBe(201);
    expect(sessionStore.size).toBe(2);
  });

  it("jatah dua sesi server dibagi antar pengguna: pengguna ketiga ditolak", async () => {
    const [das] = stepFiles("topology");
    expect((await owner.upload(das!.name, das!.bytes)).status).toBe(201);
    expect((await superAdmin.upload(das!.name, das!.bytes)).status).toBe(201);
    const third = await makeImportUser("impor-ketiga@test.local", ["owner"]);
    const res = await third.upload(das!.name, das!.bytes);
    expect(res.status).toBe(409);
    expect((await j(res)).code).toBe("too_many_sessions");
    expect(sessionStore.size).toBe(2);
  });

  it("run yang sedang berjalan tidak hilang oleh login baru: sesi lama dipertahankan dan unggah dari login baru dijawab busy", async () => {
    const [das] = stepFiles("topology");
    expect((await owner.upload(das!.name, das!.bytes)).status).toBe(201);
    sessionStore.list()[0]!.activeRun = { runId: "x", step: "topology", mode: "simpan", startedAt: Date.now() };
    const again = await signIn(owner.email);
    expect((await j(again.call(`${API}/state`))).session).toBeNull();
    expect(sessionStore.size).toBe(1);
    const res = await again.upload(das!.name, das!.bytes);
    expect(res.status).toBe(409);
    expect((await j(res)).code).toBe("busy");
    expect(sessionStore.size).toBe(1);
    expect(sessionStore.list()[0]!.activeRun).not.toBeNull();
  });

  it("kedaluwarsa: idle 30 menit dan batas keras 2 jam; extend menunda idle tetapi bukan batas keras", async () => {
    let now = Date.parse("2026-06-15T05:00:00Z");
    setSessionClock(() => now);
    const [das] = stepFiles("topology");
    expect((await owner.upload(das!.name, das!.bytes)).status).toBe(201);
    now += 20 * 60_000;
    expect((await j(owner.call(`${API}/state`))).session).not.toBeNull();
    // GET /state tidak memperpanjang; extend memperpanjang
    now += 15 * 60_000;
    expect((await j(owner.call(`${API}/state`))).session).toBeNull();

    expect((await owner.upload(das!.name, das!.bytes)).status).toBe(201);
    for (let i = 0; i < 4; i++) {
      now += 25 * 60_000;
      const ext = await owner.call(`${API}/session/extend`, { method: "POST", body: {} });
      expect(ext.status, `extend ${i}`).toBe(200);
    }
    now += 25 * 60_000; // total 125 menit sejak mulai: lewat batas keras 2 jam
    expect((await j(owner.call(`${API}/state`))).session).toBeNull();
    expect((await owner.call(`${API}/session/extend`, { method: "POST", body: {} })).status).toBe(409);
  });
});

describe("simulasi", () => {
  it("tanpa berkas: no_session; berkas kurang: source_incomplete menyebut tab; berkas ganda: ambiguous_source", async () => {
    const none = await simulate(owner, "topology");
    expect(none.status).toBe(409);
    expect((await j(none)).code).toBe("no_session");

    const [das] = stepFiles("topology");
    await owner.upload(das!.name, das!.bytes);
    const incomplete = await simulate(owner, "topology");
    expect(incomplete.status).toBe(422);
    const body = await j(incomplete);
    expect(body.code).toBe("source_incomplete");
    expect(body.error).toContain("DB RK");

    const [, dbAll] = stepFiles("topology");
    await owner.upload(dbAll!.name, dbAll!.bytes);
    await owner.upload("DAS-salinan.xlsx", das!.bytes);
    const ambiguous = await simulate(owner, "topology");
    expect(ambiguous.status).toBe(422);
    expect((await j(ambiguous)).code).toBe("ambiguous_source");
  });

  it("badan ketat: kolom asing, tanggal tidak ada di kalender, langkah asing, timpa untuk compare/pelanggan ditolak", async () => {
    await loadStep(owner, "topology");
    const cases: [Record<string, unknown>, number][] = [
      [{ step: "topology", extra: 1 }, 400],
      [{ step: "topology", today: "2026-02-30" }, 400],
      [{ step: "bukan-langkah" }, 400],
      [{ step: "topology", oltName: "x".repeat(L.oltNameMax + 1) }, 400],
      [{ step: "compare", update: true }, 400],
      [{ step: "customers", update: true }, 400],
    ];
    for (const [body, status] of cases) {
      const res = await owner.call(`${API}/simulate`, { method: "POST", body });
      expect(res.status, JSON.stringify(body)).toBe(status);
    }
    const customersUpdate = await owner.call(`${API}/simulate`, { method: "POST", body: { step: "customers", update: true } });
    expect((await j(customersUpdate)).code).toBe("update_not_allowed");
    const tooBig = await owner.call(`${API}/simulate`, { method: "POST", body: { step: "topology", oltName: "y".repeat(L.jsonBodyBytes) } });
    expect(tooBig.status).toBe(413);
    expect((await j(tooBig)).code).toBe("body_too_large");
  });

  it("simulasi topologi tidak menyimpan data impor (hanya satu baris audit tanpa data) dan memberi review sekali pakai", async () => {
    await loadStep(owner, "topology");
    const before = await counts();
    const res = await simulate(owner, "topology");
    expect(res.status).toBe(200);
    const run = await j(res);
    expect(run).toMatchObject({ step: "topology", mode: "simulasi", committed: false, today: FIXTURE_TODAY });
    expect(run.writes).toBeGreaterThan(0);
    expect(run.canApply).toBe(true);
    expect(run.reviewId).toMatch(/^[0-9a-f-]{36}$/);
    expect(run.requiresOwner).toBe(false);
    expect(run.confirmPhrase).toBeNull();
    expect(run.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(run.files.map((f: { name: string }) => f.name).sort()).toEqual(["DAS-NAMA-BERKAS-UJI.xlsx", "DATABASE-ALL-NAMA-BERKAS-UJI.xlsx"]);
    const after = await counts();
    // Hanya baris audit simulasi yang boleh bertambah (tanpa data impor)
    expect({ ...after, audit: 0 }).toEqual({ ...before, audit: 0 });
    expect(after.audit).toBe(before.audit + 1);
    const [row] = await db.select().from(auditLogs).where(like(auditLogs.action, "sheet_import.simulate"));
    expect(JSON.stringify(row)).not.toContain("NAMA-BERKAS-UJI");
  });

  it("jumlah baris melebihi batas web: too_many_rows menunjuk CLI", async () => {
    const { leadWorkbook, leadRow } = await import("@omvi/sheet-import/testing");
    const rows = Array.from({ length: 2100 }, (_, i) =>
      leadRow(i + 1, { A: new Date(Date.UTC(2026, 5, 10, 2, 0, 0) + i * 60_000), E: `0813${String(i).padStart(8, "0")}` }),
    );
    await owner.call(`${API}/session`, { method: "DELETE" });
    const up = await owner.upload("DAS-banyak.xlsx", workbookToXlsx(leadWorkbook(rows)));
    expect(up.status, await up.clone().text()).toBe(201);
    const res = await simulate(owner, "leads");
    expect(res.status).toBe(422);
    const body = await j(res);
    expect(body.code).toBe("too_many_rows");
    expect(body.error).toContain("CLI");
  });

  it("perbandingan hanya membaca: hasil dibandingkan, tanpa review, laporan bisa diunduh", async () => {
    const noStock = customerWorkbooks({ withoutStock: true });
    await owner.upload("DAS-banding.xlsx", workbookToXlsx(noStock.das));
    await owner.upload("DATABASE-ALL-banding.xlsx", workbookToXlsx(noStock.dbAll));
    const before = await counts();
    const res = await simulate(owner, "compare", { from: "2026-06-01", to: "2026-06-15" });
    expect(res.status, await res.clone().text()).toBe(200);
    const run = await j(res);
    expect(run).toMatchObject({ step: "compare", outcome: "dibandingkan", canApply: false, reviewId: null, committed: false });
    expect(run.compare.sections.length).toBeGreaterThan(0);
    expect((await counts()).areas).toBe(before.areas);

    const report = await owner.call(`${API}/runs/${run.runId}/report`);
    expect(report.status).toBe(200);
    expect(report.headers.get("content-disposition")).toMatch(/^attachment; filename="perbandingan-parallel-run-2026-06-15\.md"$/);
    expect(report.headers.get("content-type")).toContain("text/markdown");
    expect((await report.text()).length).toBeGreaterThan(50);
    // Rentang tanggal terbalik: 400 bentuk validasi
    const bad = await simulate(owner, "compare", { from: "2026-06-15", to: "2026-06-01" });
    expect(bad.status).toBe(400);
  });

  it("laporan: id tidak dikenal 404 run_not_found; laporan sesi lain tidak bisa diambil", async () => {
    await loadStep(owner, "topology");
    const run = await j(simulate(owner, "topology"));
    expect((await owner.call(`${API}/runs/00000000-0000-4000-8000-000000000009/report`)).status).toBe(404);
    expect((await superAdmin.call(`${API}/runs/${run.runId}/report`)).status).toBe(404);
    expect((await owner.call(`${API}/runs/${run.runId}/report`)).status).toBe(200);
  });

  it("run kedua di sesi yang sama saat satu masih berjalan: busy", async () => {
    await loadStep(owner, "topology");
    sessionStore.list()[0]!.activeRun = { runId: "x", step: "topology", mode: "simulasi", startedAt: Date.now() };
    const res = await simulate(owner, "topology");
    expect(res.status).toBe(409);
    expect((await j(res)).code).toBe("busy");
  });

  it("kunci advisory dipegang proses lain: simulasi dijawab busy dan tidak menunggu", async () => {
    await loadStep(owner, "topology");
    const client = await pool.connect();
    try {
      await client.query("select pg_advisory_lock($1::bigint)", [7_204_002]);
      const started = Date.now();
      const res = await simulate(owner, "topology");
      expect(res.status).toBe(409);
      expect((await j(res)).code).toBe("busy");
      expect(Date.now() - started).toBeLessThan(2500);
    } finally {
      await client.query("select pg_advisory_unlock($1::bigint)", [7_204_002]);
      client.release();
    }
    expect((await simulate(owner, "topology")).status).toBe(200);
  });
});

describe("kunci penyimpanan", () => {
  it("tertutup bawaan, dibuka 4 jam lalu menutup sendiri, dan ditutup lagi oleh owner", async () => {
    let now = Date.parse("2026-06-15T05:00:00Z");
    setSessionClock(() => now);
    expect((await j(owner.call(`${API}/state`))).lock.applyEnabled).toBe(false);
    const open = await j(setLock(owner, true));
    expect(open.applyEnabled).toBe(true);
    expect(Date.parse(open.openUntil) - now).toBe(L.lockOpenMs);
    now += L.lockOpenMs - 1000;
    expect((await j(owner.call(`${API}/state`))).lock.applyEnabled).toBe(true);
    now += 2000;
    expect((await j(owner.call(`${API}/state`))).lock.applyEnabled).toBe(false);
    await setLock(owner, true);
    expect((await j(setLock(owner, false))).applyEnabled).toBe(false);
    expect((await owner.call(`${API}/lock`, { method: "PUT", body: { applyEnabled: "ya" } })).status).toBe(400);
    expect((await owner.call(`${API}/lock`, { method: "PUT", body: { applyEnabled: true, x: 1 } })).status).toBe(400);
  });

  it("hanya owner yang mengubah kunci: super admin ditolak 403 owner_only (membuka dan menutup), kunci tidak berubah, penolakan diaudit", async () => {
    const rejected = async () => (await db.select().from(auditLogs).where(eq(auditLogs.action, "sheet_import.lock_rejected"))).length;
    const before = await rejected();

    const open = await setLock(superAdmin, true);
    expect([open.status, (await j(open)).code]).toEqual([403, "owner_only"]);
    const [row] = await db.select().from(settings).where(eq(settings.key, SHEET_IMPORT_LOCK_SETTING_KEY));
    expect(row, "kunci tidak boleh tertulis oleh super admin").toBeUndefined();
    expect((await j(superAdmin.call(`${API}/state`))).lock.applyEnabled).toBe(false);

    // Owner membuka, super admin tidak bisa menutupnya: kunci tetap terbuka
    expect((await setLock(owner, true)).status).toBe(200);
    const close = await setLock(superAdmin, false);
    expect([close.status, (await j(close)).code]).toEqual([403, "owner_only"]);
    expect((await j(superAdmin.call(`${API}/state`))).lock.applyEnabled).toBe(true);

    const rows = (await db.select().from(auditLogs).where(eq(auditLogs.action, "sheet_import.lock_rejected"))).slice(before);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.after)).toEqual(expect.arrayContaining([{ code: "owner_only", applyEnabled: true }, { code: "owner_only", applyEnabled: false }]));
  });

  it("badan yang salah dijawab 400 lebih dulu dari pemeriksaan owner: probe kosong dari super admin tidak mendapat 403", async () => {
    for (const body of [{}, { applyEnabled: "ya" }, { applyEnabled: true, x: 1 }]) {
      const res = await superAdmin.call(`${API}/lock`, { method: "PUT", body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("membuka kunci butuh login owner kurang dari 8 jam, menutup kunci tidak", async () => {
    const ageLogin = (hours: number) => db.execute(sql`update session set created_at = now() - (${hours}::int * interval '1 hour') where user_id = (select id from "user" where email = ${owner.email})`);
    try {
      await ageLogin(9);
      const stale = await setLock(owner, true);
      expect([stale.status, (await j(stale)).code]).toEqual([403, "reauth_required"]);
      expect((await j(owner.call(`${API}/state`))).lock.applyEnabled).toBe(false);
      const [none] = await db.select().from(settings).where(eq(settings.key, SHEET_IMPORT_LOCK_SETTING_KEY));
      expect(none, "login lama tidak boleh menulis kunci").toBeUndefined();

      await ageLogin(7);
      expect((await j(setLock(owner, true))).applyEnabled).toBe(true);

      // Login sudah lama, kunci masih terbuka: owner tetap boleh menguncinya kembali
      await ageLogin(9);
      const closed = await setLock(owner, false);
      expect(closed.status).toBe(200);
      expect((await j(closed)).applyEnabled).toBe(false);
    } finally {
      await ageLogin(0);
    }
  });

  it("audit kunci memuat status, bukan data lain", async () => {
    await setLock(owner, true);
    const rows = await db.select().from(auditLogs).where(like(auditLogs.action, "sheet_import.lock"));
    expect(rows.length).toBeGreaterThan(0);
    expect(Object.keys(rows.at(-1)!.after as object).sort()).toEqual(["applyEnabled", "openUntil"]);
  });
});

describe("berkas jahat lewat proses anak sungguhan", () => {
  it("setiap kasus ditolak dengan kode yang tepat dan tidak membuat sesi", { timeout: 300_000 }, async () => {
    setParseOverride(undefined);
    const wrong: string[] = [];
    for (const c of hostileCases()) {
      setRateLimitStore(new MemoryRateLimitStore());
      const res = await owner.upload("jahat.xlsx", c.bytes);
      const body = await j(res);
      if (body.code !== c.expect) wrong.push(`${c.name}: ${res.status} ${body.code} (harus ${c.expect})`);
    }
    expect(wrong).toEqual([]);
    expect((await j(owner.call(`${API}/state`))).session).toBeNull();
  });

  it("berkas sintetis yang sah dibaca oleh proses anak dan hasilnya sama dengan pembaca di proses tes", { timeout: 60_000 }, async () => {
    const [das] = stepFiles("topology");
    setParseOverride(undefined);
    const viaChild = await j(owner.upload(das!.name, das!.bytes));
    expect(viaChild.file.kinds).toEqual(["DAS"]);
    const direct = await parseWorkbookBytes(das!.name, das!.bytes);
    expect(viaChild.file.tabs.map((t: { name: string }) => t.name)).toEqual([...direct.workbook.sheets.keys()]);
  });
});
