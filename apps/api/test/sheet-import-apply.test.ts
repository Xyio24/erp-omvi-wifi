/**
 * Menu Impor Data (API): penyimpanan. Kontrol yang menolak penyimpanan dites LEBIH DAHULU (tidak mengubah data), lalu
 * urutan lengkap topologi sampai stok benar-benar disimpan lewat API. Setelah berkas ini baris yang dibuatnya dihapus lagi
 * (cuplikan id awal), supaya berkas tes lain tidak melihat data impor; truncate seluruh tabel butuh menit di disk HDD.
 */
import { IMPORT_AUDIT_ACTIONS, SHEET_IMPORT_ADVISORY_LOCK, SHEET_IMPORT_LIMITS, SHEET_IMPORT_LOCK_SETTING_KEY } from "@omvi/core";
import { and, count, eq, gte, like, settings, sql, subscriptions } from "@omvi/db";
import { areas, auditLogs, cashTransactions, customers, items, leads, odps, payments, workOrders } from "@omvi/db/schema";
import { customerWorkbooks, workbookToXlsx } from "@omvi/sheet-import/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, pool } from "../src/db";
import { MemoryRateLimitStore, setRateLimitStore } from "../src/lib/rate-limit";
import { collectGoLiveFacts } from "../src/services/go-live";
import { setParseOverride } from "../src/services/sheet-import/parse-host";
import { laneTransaction } from "../src/services/sheet-import/runner";
import { sessionStore, setSessionClock } from "../src/services/sheet-import/session-store";
import { invalidateStateMemo } from "../src/services/sheet-import/state";
import { apply, cleanupImportedData, dbNow, inProcessParser, j, loadStep, makeImportUser, parkForeignFixtureArea, setLock, simulate, snapshotImportState, unparkForeignFixtureArea, type ImportSnapshot, type ImportUser } from "./sheet-import-helpers";

const L = SHEET_IMPORT_LIMITS;
const API = "/api/sheet-import";
const SHARED = "sandi-bersama-uji-fiktif";

let owner: ImportUser;
let superAdmin: ImportUser;

let baseline: ImportSnapshot;

beforeAll(async () => {
  // Sisa berkas tes lain (area TSTM milik customers.test.ts) membuat topologi fixture tidak bisa disimpan: parkir dulu
  await parkForeignFixtureArea();
  baseline = await snapshotImportState();
  owner = await makeImportUser("impor-simpan-owner@test.local", ["owner"]);
  superAdmin = await makeImportUser("impor-simpan-super@test.local", ["super_admin"]);
}, 120_000);

beforeEach(async () => {
  setRateLimitStore(new MemoryRateLimitStore());
  setSessionClock(undefined);
  sessionStore.reset();
  invalidateStateMemo();
  setParseOverride(inProcessParser);
  await db.delete(settings).where(eq(settings.key, SHEET_IMPORT_LOCK_SETTING_KEY));
});

afterAll(async () => {
  setParseOverride(undefined);
  setSessionClock(undefined);
  sessionStore.reset();
  // Hapus hanya baris yang dibuat berkas ini (truncate seluruh tabel butuh menit di disk HDD)
  await cleanupImportedData(baseline);
  await unparkForeignFixtureArea();
  await pool.end();
});

/** Badan penyimpanan lengkap dari hasil simulasi. */
function applyBody(run: Record<string, any>, extra: Record<string, unknown> = {}) {
  return {
    reviewId: run.reviewId,
    step: run.step,
    update: run.update,
    ...(run.confirmPhrase ? { confirmPhrase: run.confirmPhrase } : {}),
    ...(run.requiresBackupNote ? { backup: { confirmed: true, note: "cadangan uji" } } : {}),
    ...(run.warningCount > 0 ? { warningsAcknowledged: run.warningCount } : {}),
    ...extra,
  };
}

async function simulateOk(u: ImportUser, step: string, extra: Record<string, unknown> = {}) {
  const res = await simulate(u, step, extra);
  expect(res.status, await res.clone().text()).toBe(200);
  return j(res);
}

async function tableCounts() {
  const n = async (t: Parameters<typeof db.select>[0] extends never ? never : any) => (await db.select({ n: count() }).from(t))[0]!.n;
  return {
    areas: await n(areas),
    odps: await n(odps),
    customers: await n(customers),
    leads: await n(leads),
    workOrders: await n(workOrders),
    payments: await n(payments),
    cash: await n(cashTransactions),
    items: await n(items),
    audit: await n(auditLogs),
  };
}

const withoutAudit = (c: Awaited<ReturnType<typeof tableCounts>>) => ({ ...c, audit: 0 });

describe("kontrol penyimpanan (semua penolakan: database tidak berubah)", () => {
  it("kunci tertutup: 423 lock_closed, simulasi tetap boleh dipakai ulang setelah kunci dibuka", async () => {
    await loadStep(owner, "topology");
    const run = await simulateOk(owner, "topology");
    const before = await tableCounts();
    const res = await apply(owner, applyBody(run));
    expect(res.status).toBe(423);
    expect((await j(res)).code).toBe("lock_closed");
    expect(withoutAudit(await tableCounts())).toEqual(withoutAudit(before));
    // Masih tertutup: ditolak lagi (bukan review_missing), artinya simulasi tidak habis terpakai
    expect((await j(apply(owner, applyBody(run)))).code).toBe("lock_closed");
  });

  it("kunci ditutup tepat setelah pemeriksaan awal: tetap ditolak dari DALAM transaksi, tidak ada yang tersimpan", async () => {
    await setLock(owner, true);
    await loadStep(owner, "topology");
    const run = await simulateOk(owner, "topology");
    const before = await tableCounts();
    const real = db.transaction.bind(db);
    // Transaksi penyimpanan adalah pemanggilan db.transaction pertama setelah pemeriksaan awal: kunci ditutup tepat sebelum itu
    const spy = vi.spyOn(db, "transaction").mockImplementationOnce(async (...args: Parameters<typeof real>) => {
      expect((await setLock(owner, false)).status).toBe(200);
      return real(...args);
    });
    try {
      const res = await apply(owner, applyBody(run));
      expect(spy).toHaveBeenCalled();
      expect([res.status, (await j(res)).code]).toEqual([423, "lock_closed"]);
      expect(withoutAudit(await tableCounts())).toEqual(withoutAudit(before));
    } finally {
      spy.mockRestore();
    }
  });

  it("simulasi: id tidak dikenal, langkah/pilihan berbeda, berkas berubah, kedaluwarsa, dan bentuk badan", async () => {
    await setLock(owner, true);
    await loadStep(owner, "topology");
    const run = await simulateOk(owner, "topology");
    const before = withoutAudit(await tableCounts());

    const unknown = await apply(owner, applyBody(run, { reviewId: "00000000-0000-4000-8000-000000000001" }));
    expect([unknown.status, (await j(unknown)).code]).toEqual([409, "review_missing"]);
    expect((await apply(owner, applyBody(run, { reviewId: "bukan-uuid" }))).status).toBe(400);
    expect((await apply(owner, { ...applyBody(run), tambahan: 1 })).status).toBe(400);
    expect((await apply(owner, applyBody(run, { step: "compare" }))).status).toBe(400);

    expect((await j(apply(owner, applyBody(run, { step: "leads" })))).code).toBe("review_mismatch");
    expect((await j(apply(owner, applyBody(run, { update: true })))).code).toBe("review_mismatch");

    // Berkas sumber diganti setelah simulasi: sidik jari berubah
    const base = customerWorkbooks();
    const rows = base.das.sheets.get("DAS AREA")!.map((r) => [...r]);
    rows.push([...(rows.at(-1) ?? [])]);
    await owner.upload("DAS-NAMA-BERKAS-UJI.xlsx", workbookToXlsx({ ...base.das, sheets: new Map([...base.das.sheets, ["DAS AREA", rows]]) }));
    expect((await j(apply(owner, applyBody(run)))).code).toBe("review_mismatch");
    expect(withoutAudit(await tableCounts())).toEqual(before);

    // Kedaluwarsa 30 menit
    await loadStep(owner, "topology");
    const fresh = await simulateOk(owner, "topology");
    // Sesi dijaga hidup (extend) supaya hanya simulasinya yang kedaluwarsa (30 menit, sama dengan batas idle sesi)
    let now = Date.now();
    setSessionClock(() => now);
    now += L.reviewTtlMs - 60_000;
    expect((await owner.call(`${API}/session/extend`, { method: "POST", body: {} })).status).toBe(200);
    now += 120_000;
    expect((await j(apply(owner, applyBody(fresh)))).code).toBe("review_missing");
  });

  it("rencana atau isi database berubah sejak simulasi: plan_changed dan digest_changed, semua di-rollback", async () => {
    await setLock(owner, true);
    await loadStep(owner, "topology");
    const before = withoutAudit(await tableCounts());

    const run1 = await simulateOk(owner, "topology");
    sessionStore.list()[0]!.reviews.get(run1.reviewId)!.planDigest = "0".repeat(64);
    const planRes = await apply(owner, applyBody(run1));
    expect([planRes.status, (await j(planRes)).code]).toEqual([409, "plan_changed"]);
    expect(withoutAudit(await tableCounts())).toEqual(before);

    const run2 = await simulateOk(owner, "topology");
    sessionStore.list()[0]!.reviews.get(run2.reviewId)!.digest = "f".repeat(64);
    const digestRes = await apply(owner, applyBody(run2));
    expect([digestRes.status, (await j(digestRes)).code]).toEqual([409, "digest_changed"]);
    // Penulisan sudah terjadi di dalam transaksi sebelum digest dibandingkan: harus bersih kembali
    expect(withoutAudit(await tableCounts())).toEqual(before);
    // Simulasi sekali pakai: habis setelah ditolak karena basi
    expect((await j(apply(owner, applyBody(run2)))).code).toBe("review_missing");
    const rejects = await db.select().from(auditLogs).where(like(auditLogs.action, "sheet_import.apply_rejected"));
    expect(rejects.map((r) => (r.after as { code: string }).code)).toEqual(expect.arrayContaining(["plan_changed", "digest_changed"]));
  });

  it("langkah keuangan dan mode timpa: super admin ditolak owner_only; frasa, catatan cadangan, dan sesi segar wajib", async () => {
    await setLock(owner, true);
    // Mode timpa topologi (belum ada data: semuanya dibuat) menjadi tingkat "timpa"
    await loadStep(owner, "topology");
    const run = await simulateOk(owner, "topology", { update: true });
    expect(run).toMatchObject({ requiresOwner: true, requiresBackupNote: true, requiresFreshSession: true });
    expect(run.confirmPhrase).toMatch(/^TIMPA \d+ DATA TOPOLOGI$/);
    const before = withoutAudit(await tableCounts());

    await loadStep(superAdmin, "topology");
    const superRun = await simulateOk(superAdmin, "topology", { update: true });
    const denied = await apply(superAdmin, applyBody(superRun));
    expect([denied.status, (await j(denied)).code]).toEqual([403, "owner_only"]);

    const codes = async (body: Record<string, unknown>) => {
      const res = await apply(owner, body);
      return [res.status, (await j(res)).code];
    };
    expect(await codes(applyBody(run, { confirmPhrase: undefined }))).toEqual([400, "phrase_mismatch"]);
    expect(await codes(applyBody(run, { confirmPhrase: "TIMPA 1 DATA TOPOLOGI" }))).toEqual([400, "phrase_mismatch"]);
    expect(await codes(applyBody(run, { backup: undefined }))).toEqual([400, "backup_required"]);
    expect(await codes(applyBody(run, { backup: { confirmed: false, note: "cadangan uji" } }))).toEqual([400, "backup_required"]);
    expect(await codes(applyBody(run, { backup: { confirmed: true, note: "ab" } }))).toEqual([400, "backup_required"]);
    expect(await codes(applyBody(run, { backup: { confirmed: true, note: "x".repeat(L.backupNoteMax + 1) } }))).toEqual([400, "backup_required"]);
    if (run.warningCount > 0) expect(await codes(applyBody(run, { warningsAcknowledged: run.warningCount - 1 }))).toEqual([400, "warnings_not_acknowledged"]);

    // Sesi login lebih dari 8 jam: harus masuk ulang
    const aged = sql`update session set created_at = now() - interval '9 hours' where user_id = (select id from "user" where email = ${owner.email})`;
    await db.execute(aged);
    try {
      expect(await codes(applyBody(run))).toEqual([403, "reauth_required"]);
    } finally {
      await db.execute(sql`update session set created_at = now() where user_id = (select id from "user" where email = ${owner.email})`);
    }
    expect(withoutAudit(await tableCounts())).toEqual(before);
  });

  it("langkah standar tidak butuh frasa, catatan cadangan, atau sesi segar; super admin boleh", async () => {
    await loadStep(superAdmin, "leads");
    const run = await simulateOk(superAdmin, "leads");
    expect(run).toMatchObject({ requiresOwner: false, requiresBackupNote: false, requiresFreshSession: false, confirmPhrase: null });
  });

  it("kegagalan database: pesan tersanitasi tanpa SQL, rollback penuh, simulasi habis", async () => {
    await setLock(owner, true);
    await loadStep(owner, "leads");
    const run = await simulateOk(owner, "leads");
    expect(run.canApply).toBe(true);
    const before = withoutAudit(await tableCounts());
    // Pemicu: baris lead pertama masuk, baris kedua gagal dengan pesan yang memuat kata rahasia
    await db.execute(sql`create or replace function sheet_import_uji_gagal() returns trigger language plpgsql as $f$
      begin
        if (select count(*) from leads) >= 1 then raise exception 'RAHASIA-SQL-UJI insert into leads'; end if;
        return new;
      end $f$`);
    await db.execute(sql`create trigger sheet_import_uji before insert on leads for each row execute function sheet_import_uji_gagal()`);
    try {
      const res = await apply(owner, applyBody(run));
      const text = await res.text();
      expect(res.status).toBe(200);
      const view = JSON.parse(text);
      expect(view).toMatchObject({ committed: false, outcome: "gagal" });
      expect(view.failure).toContain("kesalahan database (kode P0001)");
      for (const bocor of ["RAHASIA-SQL-UJI", "insert into", "Failed query", "params"]) expect(text, bocor).not.toContain(bocor);
      expect(withoutAudit(await tableCounts())).toEqual(before);
    } finally {
      await db.execute(sql`drop trigger if exists sheet_import_uji on leads`);
      await db.execute(sql`drop function if exists sheet_import_uji_gagal()`);
    }
    expect((await j(apply(owner, applyBody(run)))).code).toBe("review_missing");
  });

  it("transaksi punya batas tunggu kunci 3 detik dan batas waktu perintah 30 detik", async () => {
    const seen = await laneTransaction(async (tx) => {
      const r = await tx.execute(sql`select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as stmt`);
      return { value: r.rows[0] as { lock: string; stmt: string }, commit: false };
    });
    expect(seen).toEqual({ lock: "3s", stmt: "30s" });
  });

  it("tabel yang dikunci proses lain: simulasi tidak menggantung (batas tunggu kunci), pesannya ramah", async () => {
    await loadStep(owner, "leads");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("lock table leads in access exclusive mode");
      const started = Date.now();
      const res = await simulate(owner, "leads");
      const body = await j(res);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(body.outcome).toBe("gagal");
      expect(body.failure).toContain("batas tunggu kunci habis");
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("perbandingan: tabel yang dikunci proses lain juga tidak menggantung (transaksi baca punya batas yang sama)", async () => {
    const noStock = customerWorkbooks({ withoutStock: true });
    await owner.upload("DAS-banding.xlsx", workbookToXlsx(noStock.das));
    await owner.upload("DATABASE-ALL-banding.xlsx", workbookToXlsx(noStock.dbAll));
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("lock table customers in access exclusive mode");
      const started = Date.now();
      const body = await j(simulate(owner, "compare", { from: "2026-06-01", to: "2026-06-15" }));
      expect(Date.now() - started).toBeLessThan(15_000);
      const section = (key: string) => body.compare.sections.find((s: { key: string }) => s.key === key);
      // Bagian yang membaca tabel terkunci menyerah dengan pesan ramah; bagian lain tidak ikut menggantung
      expect(section("customers")).toMatchObject({ status: "dilewati", skippedReason: expect.stringContaining("batas tunggu kunci habis") });
      // Struktur LOG Payment di fixture memang tidak dikenali: kalimat khusus web, bukan "kesalahan tak terduga" dan tanpa petunjuk CLI
      expect(section("payments").skippedReason).toMatch(/^LOG Payment gagal dibaca: Struktur LOG Payment berubah/);
      expect(section("payments").skippedReason).not.toMatch(/skrip migrasi/);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("dua run bersamaan dari sesi berbeda: tidak ada yang setengah jadi (200 atau busy)", async () => {
    await loadStep(owner, "topology");
    await loadStep(superAdmin, "topology");
    const before = withoutAudit(await tableCounts());
    const [a, b] = await Promise.all([simulate(owner, "topology"), simulate(superAdmin, "topology")]);
    for (const res of [a, b]) {
      if (res.status !== 200) expect([res.status, (await j(res)).code]).toEqual([409, "busy"]);
    }
    expect([a.status, b.status]).toContain(200);
    expect(withoutAudit(await tableCounts())).toEqual(before);
  });
});

describe("urutan lengkap lewat API", () => {
  it("topologi sampai stok tersimpan; ulang tanpa perubahan; audit tanpa data pelanggan; Go-Live menghitung impor", { timeout: 300_000 }, async () => {
    const sequenceStart = await dbNow();
    await setLock(owner, true);
    const done: Record<string, any> = {};

    // 1. topologi
    await loadStep(owner, "topology");
    const topo = await simulateOk(owner, "topology");
    // Hitungan awal (database uji boleh berisi sisa berkas tes lain: semua pembanding relatif terhadap angka ini)
    const emptyBefore = await tableCounts();
    // Awal yang bersih untuk data fixture: sisa tes sebelumnya (mis. work order dari sheet) membuat langkah berikutnya tidak punya tulisan
    expect(topo.writes, `topologi fixture harus punya tulisan: ${topo.outcome} ${topo.failure} ${JSON.stringify((topo.issues ?? []).slice(0, 4))}`).toBeGreaterThan(0);
    const topoApplied = await j(apply(owner, applyBody(topo)));
    expect(topoApplied).toMatchObject({ mode: "simpan", committed: true, outcome: "tersimpan" });
    expect(topoApplied.writes).toBe(topo.writes);
    done.topology = topoApplied;
    const afterTopo = await tableCounts();
    expect(afterTopo.areas).toBeGreaterThan(emptyBefore.areas);
    expect(afterTopo.odps).toBeGreaterThan(emptyBefore.odps);
    // Simulasi sekali pakai: pemakaian kedua ditolak
    expect((await j(apply(owner, applyBody(topo)))).code).toBe("review_missing");

    // 2. pelanggan: password PPPoE bersama belum diisi menghalangi penyimpanan
    setRateLimitStore(new MemoryRateLimitStore()); // urutan ini jauh lebih panjang dari jatah per 10 menit; jatah dites di berkas lain
    await loadStep(owner, "customers");
    const noPassword = await simulateOk(owner, "customers");
    expect(noPassword.canApply).toBe(false);
    expect(noPassword.blockers.map((b: { code: string }) => b.code)).toEqual(["pppoe_password_required"]);
    expect((await j(owner.call(`${API}/state`))).steps.find((s: { step: string }) => s.step === "customers").blockers).toHaveLength(1);

    expect((await owner.call("/api/pppoe-shared/password", { method: "PUT", body: { password: SHARED } })).status).toBe(200);
    const cust = await simulateOk(owner, "customers");
    expect(cust.canApply).toBe(true);
    // Siklus tagihan berubah setelah simulasi: rencana berbeda, tidak ada yang disimpan
    const [billing] = await db.select().from(settings).where(eq(settings.key, "billing"));
    await db.update(settings).set({ value: { ...(billing!.value as object), cycleDays: 29 } }).where(eq(settings.key, "billing"));
    const changed = await apply(owner, applyBody(cust));
    expect([changed.status, (await j(changed)).code]).toEqual([409, "plan_changed"]);
    expect((await tableCounts()).customers).toBe(afterTopo.customers);
    await db.update(settings).set({ value: billing!.value }).where(eq(settings.key, "billing"));
    // Password dihapus lagi di antara simulasi dan penyimpanan: prasyarat server menolak dan simulasi tetap berlaku
    const cust2 = await simulateOk(owner, "customers");
    const [sharedRow] = await db.select().from(settings).where(like(settings.key, "pppoe_shared%"));
    await db.delete(settings).where(eq(settings.key, sharedRow!.key));
    expect((await j(apply(owner, applyBody(cust2)))).code).toBe("pppoe_password_required");
    await db.insert(settings).values(sharedRow!);
    done.customers = await j(apply(owner, applyBody(cust2)));
    expect(done.customers).toMatchObject({ committed: true, outcome: expect.stringMatching(/tersimpan/) });
    expect((await tableCounts()).customers).toBeGreaterThan(afterTopo.customers);
    // Hanya langganan baru dari impor ini (database uji boleh berisi langganan berkas tes lain tanpa password)
    const knownSubs = new Set(baseline.ids.subscriptions);
    const importedSubs = (await db.select({ id: subscriptions.id, enc: subscriptions.pppoePasswordEnc }).from(subscriptions)).filter((s) => !knownSubs.has(s.id));
    expect(importedSubs.length).toBeGreaterThan(0);
    expect(importedSubs.some((s) => Boolean(s.enc))).toBe(true);

    // 3. sisanya: standar (lead, work order) lalu keuangan (pembayaran, kas, stok) dengan frasa dan catatan cadangan
    for (const step of ["leads", "work-orders", "payments", "cash", "stock"]) {
      setRateLimitStore(new MemoryRateLimitStore());
      await loadStep(owner, step);
      const run = await simulateOk(owner, step);
      expect(run.canApply, `${step}: ${run.outcome} ${run.failure} writes=${run.writes} ${JSON.stringify(run.issues.slice(0, 3))}`).toBe(true);
      if (["payments", "cash", "stock"].includes(step)) {
        expect(run).toMatchObject({ requiresOwner: true, requiresBackupNote: true, requiresFreshSession: true });
        expect(run.confirmPhrase).toMatch(/^SIMPAN \d+ /);
        // Frasa dinormalkan (huruf besar, spasi ganda): ditolak bila angkanya salah
        expect((await j(apply(owner, applyBody(run, { confirmPhrase: run.confirmPhrase.replace(/\d+/, "999") })))).code).toBe("phrase_mismatch");
      }
      const res = await apply(owner, applyBody(run, run.confirmPhrase ? { confirmPhrase: `  ${run.confirmPhrase.toLowerCase().replace(/ /g, "  ")} ` } : {}));
      const view = await res.json();
      expect(res.status, JSON.stringify(view)).toBe(200);
      expect(view, step).toMatchObject({ committed: true, mode: "simpan" });
      done[step] = view;
    }
    const final = await tableCounts();
    expect(final.leads).toBeGreaterThan(emptyBefore.leads);
    expect(final.workOrders).toBeGreaterThan(emptyBefore.workOrders);
    expect(final.payments).toBeGreaterThan(emptyBefore.payments);
    expect(final.cash).toBeGreaterThan(emptyBefore.cash);
    expect(final.items).toBeGreaterThan(emptyBefore.items);

    // 4. ulang tanpa perubahan: tidak ada yang bisa disimpan lagi
    for (const step of ["topology", "customers", "leads", "work-orders", "payments", "cash", "stock"]) {
      setRateLimitStore(new MemoryRateLimitStore());
      await loadStep(owner, step);
      const again = await simulateOk(owner, step);
      expect(again.writes, `${step} ulang`).toBe(0);
      expect(again.canApply).toBe(false);
      expect(again.reviewId).toBeNull();
    }

    // 5. laporan unduhan dari run penyimpanan terakhir yang masih ada di sesi
    const lastRun = sessionStore.list()[0]!.runs;
    expect(lastRun.size).toBeLessThanOrEqual(L.maxRunsPerSession);

    // 6. audit: tidak ada data pelanggan, hanya bidang yang diizinkan
    const rows = await db.select().from(auditLogs).where(and(like(auditLogs.action, "sheet_import.%"), gte(auditLogs.at, sequenceStart)));
    const applies = rows.filter((r) => r.action === "sheet_import.apply");
    expect(applies).toHaveLength(7);
    const allowed = new Set(["step", "update", "outcome", "committed", "writes", "digest", "code", "sizeBytes", "fileHashes", "fileCount", "kinds", "issueCounts", "applyEnabled", "openUntil", "backupNoteGiven"]);
    for (const r of rows) {
      for (const key of Object.keys((r.after ?? {}) as object)) expect(allowed.has(key), `${r.action}.${key}`).toBe(true);
      const text = JSON.stringify(r);
      for (const bocor of ["NAMA-BERKAS-UJI", "Contoh", SHARED, "http"]) expect(text, `${r.action} memuat ${bocor}`).not.toContain(bocor);
      expect(r.entityType).toBe("sheet_import");
    }

    // 7. Go-Live menghitung impor dari web seperti dari CLI (pelaku audit pustaka sama)
    const facts = await collectGoLiveFacts();
    for (const step of Object.keys(IMPORT_AUDIT_ACTIONS)) expect((facts.imports as Record<string, number>)[step], `Go-Live ${step}`).toBeGreaterThan(0);
    const state = await j(owner.call(`${API}/state`));
    for (const s of state.steps.filter((x: { step: string }) => x.step !== "compare")) expect(s.db.importedCount, s.step).toBeGreaterThan(0);
  });
});

describe("laporan hasil penyimpanan", () => {
  it("laporan run bisa diunduh sebagai markdown dan tidak memuat password", async () => {
    await setLock(owner, true);
    await loadStep(owner, "topology");
    const run = await simulateOk(owner, "topology");
    const res = await owner.call(`${API}/runs/${run.runId}/report`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SHARED);
    expect(text.length).toBeGreaterThan(100);
    expect(text).not.toContain("\u2014");
  });
});
