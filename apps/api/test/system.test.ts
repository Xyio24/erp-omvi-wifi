/**
 * Status server dari host (backup ke NAS, uji restore, reboot setelah update kernel) dan persetujuan
 * reboot oleh NOC. Berkas status palsu ditulis ke HOST_STATUS_DIR (folder temp, lihat vitest.config).
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { auditLogs, eq, inArray, like, and } from "@omvi/db";
import { messageOutbox, networkDevices, olts, settings, waTargets } from "@omvi/db/schema";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { notifyRebootRequest, rebootAlarmVariables, resetRebootNotifications } from "../src/services/host-notify";
import { getRebootStatus, approvalLabel, renderApproval } from "../src/services/host-status";
import { loginAs, type Client } from "./auth-helpers";

const statusDir = env.HOST_STATUS_DIR!;
const approvalDir = env.HOST_APPROVAL_DIR!;
const approvalFile = join(approvalDir, "reboot-approval.txt");
const REQUEST_ID = "0123456789abcdef";
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;
const HOUR = 3_600_000;

function writeStatus(name: string, body: unknown, raw = false) {
  writeFileSync(join(statusDir, name), raw ? String(body) : JSON.stringify(body));
}
const rebootFile = (over: Record<string, unknown> = {}) => ({
  v: 1,
  updated_at: ago(MIN),
  state: "pending",
  request_id: REQUEST_ID,
  requested_at: ago(10 * MIN),
  kernel_running: "6.8.0-uji",
  packages: "linux-base, linux-image-6.8.0-99-generic",
  approved_by: "",
  approved_at: "",
  window_start: "02:30",
  window_minutes: 150,
  blocked_by: "",
  ...over,
});
const backupFile = (over: Record<string, unknown> = {}) => ({
  v: 1,
  updated_at: ago(2 * HOUR),
  state: "ok",
  started_at: ago(2 * HOUR + 5 * MIN),
  finished_at: ago(2 * HOUR),
  last_success_at: ago(2 * HOUR),
  snapshot_id: "ab12cd34",
  duration_sec: 312,
  dump_bytes: 5_242_880,
  tables: 42,
  storage_files: 130,
  env_included: 1,
  keep: "7 harian / 4 mingguan / 12 bulanan",
  ...over,
});

let owner: Client, noc: Client, admin: Client, teknisi: Client, kasir: Client, sales: Client;

beforeAll(async () => {
  [owner, noc, admin, teknisi, kasir, sales] = await Promise.all([
    loginAs("owner-sys@test.local", ["owner"]),
    loginAs("noc-sys@test.local", ["noc"]),
    loginAs("admin-sys@test.local", ["admin"]),
    loginAs("teknisi-sys@test.local", ["teknisi"]),
    loginAs("kasir-sys@test.local", ["kasir"]),
    loginAs("sales-sys@test.local", ["sales"]),
  ]);
});

beforeEach(() => {
  rmSync(statusDir, { recursive: true, force: true });
  rmSync(approvalDir, { recursive: true, force: true });
  mkdirSync(statusDir, { recursive: true });
  mkdirSync(approvalDir, { recursive: true });
  resetRebootNotifications();
});

afterAll(async () => {
  await db.delete(messageOutbox).where(like(messageOutbox.dedupeKey, "server-reboot:%"));
  await db.update(waTargets).set({ chatId: null }).where(eq(waTargets.key, "noc_group"));
  rmSync(statusDir, { recursive: true, force: true });
  rmSync(approvalDir, { recursive: true, force: true });
  await pool.end();
});

describe("GET /api/system/status", () => {
  it("wajib login & role admin/noc (owner & super admin selalu boleh)", async () => {
    const anon = await (await import("../src/app")).app.request("/api/system/status");
    expect(anon.status).toBe(401);
    for (const [name, client] of Object.entries({ teknisi, kasir, sales })) {
      expect((await client("/api/system/status")).status, name).toBe(403);
    }
    for (const [name, client] of Object.entries({ admin, noc, owner })) {
      expect((await client("/api/system/status")).status, name).toBe(200);
    }
  });

  it("canApprove hanya untuk noc (dan owner/super admin)", async () => {
    expect((await j(noc("/api/system/status"))).canApprove).toBe(true);
    expect((await j(owner("/api/system/status"))).canApprove).toBe(true);
    expect((await j(admin("/api/system/status"))).canApprove).toBe(false);
  });

  it("belum ada berkas dari host: semua 'tidak tersedia', bukan error", async () => {
    const body = await j(noc("/api/system/status"));
    expect(body.configured).toBe(true);
    expect(body.backup).toMatchObject({ available: false, state: null });
    expect(body.restoreTest.available).toBe(false);
    expect(body.reboot).toMatchObject({ available: false, state: "none", packages: [] });
  });

  it("status backup: nilai dari berkas, tanpa peringatan bila baru sukses", async () => {
    writeStatus("backup-status.json", backupFile());
    const { backup } = await j(admin("/api/system/status"));
    expect(backup).toMatchObject({
      available: true,
      state: "ok",
      warning: null,
      snapshotId: "ab12cd34",
      durationSec: 312,
      dumpBytes: 5_242_880,
      tables: 42,
      storageFiles: 130,
      envIncluded: true,
      keep: "7 harian / 4 mingguan / 12 bulanan",
      error: null,
    });
  });

  it("backup gagal membawa pesan error; sukses lebih dari 36 jam lalu = terlambat; berjalan > 8 jam = macet", async () => {
    writeStatus("backup-status.json", backupFile({ state: "failed", error: "NAS belum ter-mount di /mnt/nas-omvi", last_success_at: ago(30 * HOUR) }));
    let { backup } = await j(admin("/api/system/status"));
    expect(backup).toMatchObject({ state: "failed", error: "NAS belum ter-mount di /mnt/nas-omvi", warning: null });

    writeStatus("backup-status.json", backupFile({ state: "ok", last_success_at: ago(40 * HOUR) }));
    ({ backup } = await j(admin("/api/system/status")));
    expect(backup.warning).toBe("overdue");

    writeStatus("backup-status.json", backupFile({ state: "running", started_at: ago(9 * HOUR) }));
    ({ backup } = await j(admin("/api/system/status")));
    expect(backup).toMatchObject({ state: "running", warning: "stuck" });

    writeStatus("backup-status.json", backupFile({ state: "failed", error: "x", last_success_at: "" }));
    ({ backup } = await j(admin("/api/system/status")));
    expect(backup.warning).toBe("overdue");
  });

  it("uji restore mingguan: sukses 5 hari lalu masih wajar", async () => {
    writeStatus("restore-test-status.json", { ...backupFile({ last_success_at: ago(5 * 24 * HOUR) }), snapshot_id: "ab12cd34" });
    const { restoreTest } = await j(admin("/api/system/status"));
    expect(restoreTest).toMatchObject({ available: true, state: "ok", warning: null });
  });

  it("berkas rusak, skema salah, atau terlalu besar = tidak tersedia (tidak pernah error 500)", async () => {
    writeStatus("backup-status.json", "{bukan json", true);
    writeStatus("reboot-status.json", rebootFile({ state: "meledak" }));
    writeStatus("restore-test-status.json", JSON.stringify({ ...backupFile(), error: "x".repeat(40_000) }), true);
    const res = await noc("/api/system/status");
    expect(res.status).toBe(200);
    const body = await j(res);
    expect(body.backup.available).toBe(false);
    expect(body.reboot.available).toBe(false);
    expect(body.restoreTest.available).toBe(false);
  });

  it("reboot: pending dengan paket terurai; berkas lebih tua dari 30 menit ditandai stale", async () => {
    writeStatus("reboot-status.json", rebootFile());
    let { reboot } = await j(noc("/api/system/status"));
    expect(reboot).toMatchObject({
      available: true,
      stale: false,
      state: "pending",
      requestId: REQUEST_ID,
      kernelRunning: "6.8.0-uji",
      packages: ["linux-base", "linux-image-6.8.0-99-generic"],
      windowStart: "02:30",
      windowMinutes: 150,
      approvedBy: null,
      blockedBy: null,
    });
    writeStatus("reboot-status.json", rebootFile({ updated_at: ago(2 * HOUR) }));
    ({ reboot } = await j(noc("/api/system/status")));
    expect(reboot.stale).toBe(true);
  });
});

describe("POST /api/system/reboot/approve", () => {
  const approve = (client: Client, body: unknown = { requestId: REQUEST_ID }) => client("/api/system/reboot/approve", { method: "POST", body });

  it("hanya noc (dan owner/super admin) yang boleh menyetujui", async () => {
    writeStatus("reboot-status.json", rebootFile());
    for (const [name, client] of Object.entries({ admin, teknisi, kasir, sales })) {
      expect((await approve(client)).status, name).toBe(403);
    }
    expect(existsSync(approvalFile)).toBe(false);
    expect((await (await import("../src/app")).app.request("/api/system/reboot/approve", { method: "POST" })).status).toBe(401);
  });

  it("noc menyetujui: berkas persetujuan berformat ketat ditulis & tercatat di audit log", async () => {
    writeStatus("reboot-status.json", rebootFile());
    const before = Date.now();
    const res = await approve(noc);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await j(res)).toMatchObject({ ok: true, requestId: REQUEST_ID, windowStart: "02:30", windowMinutes: 150 });

    const lines = readFileSync(approvalFile, "utf8").split("\n");
    expect(lines.pop()).toBe("");
    expect(lines[0]).toBe("omvi-reboot-approval v1");
    expect(lines[1]).toBe(`request_id=${REQUEST_ID}`);
    expect(lines[2]).toMatch(/^approved_epoch=\d{10}$/);
    expect(Number(lines[2]!.split("=")[1]) * 1000).toBeGreaterThanOrEqual(before - 1000);
    expect(lines[3]).toBe("approved_by=Uji noc");
    expect(lines).toHaveLength(4);
    // Tidak ada berkas sementara yang tertinggal
    expect(readdirSync(approvalDir)).toEqual(["reboot-approval.txt"]);

    const [row] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "server.reboot_approve"), eq(auditLogs.entityId, REQUEST_ID)));
    expect(row).toBeTruthy();
    expect(row!.entityType).toBe("server");
    expect(row!.actorLabel).toBe("Uji noc");
    expect(row!.after).toMatchObject({ requestId: REQUEST_ID, kernel: "6.8.0-uji" });
  });

  it("validasi: request id wajib & berformat benar", async () => {
    writeStatus("reboot-status.json", rebootFile());
    for (const body of [{}, { requestId: "" }, { requestId: "XYZ" }, { requestId: "0123456789ABCDEF" }, { requestId: "../../etc/passwd" }, { requestId: 5 }]) {
      expect((await approve(noc, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(existsSync(approvalFile)).toBe(false);
  });

  it("menolak bila tidak ada reboot tertunda, sudah disetujui, atau permintaan sudah berganti (409)", async () => {
    writeStatus("reboot-status.json", rebootFile({ state: "none", request_id: "" }));
    let res = await approve(noc);
    expect(res.status).toBe(409);
    expect((await j(res)).error).toContain("Tidak ada reboot");

    writeStatus("reboot-status.json", rebootFile({ state: "approved", approved_by: "Uji noc", approved_at: ago(MIN) }));
    res = await approve(noc);
    expect(res.status).toBe(409);
    expect((await j(res)).error).toContain("sudah disetujui");

    writeStatus("reboot-status.json", rebootFile());
    res = await approve(noc, { requestId: "fedcba9876543210" });
    expect(res.status).toBe(409);
    expect((await j(res)).error).toContain("berubah");
    expect(existsSync(approvalFile)).toBe(false);
  });

  it("pemantau host belum terpasang atau mati (stale) = 503, tidak menulis apa pun", async () => {
    let res = await approve(noc);
    expect(res.status).toBe(503);
    writeStatus("reboot-status.json", rebootFile({ updated_at: ago(3 * HOUR) }));
    res = await approve(noc);
    expect(res.status).toBe(503);
    expect(existsSync(approvalFile)).toBe(false);
  });

  it("folder persetujuan tidak bisa ditulis: 503 dan audit ikut dibatalkan", async () => {
    writeStatus("reboot-status.json", rebootFile());
    rmSync(approvalDir, { recursive: true, force: true });
    const countBefore = (await db.select().from(auditLogs).where(eq(auditLogs.action, "server.reboot_approve"))).length;
    const res = await approve(noc);
    expect(res.status).toBe(503);
    expect((await j(res)).error).toContain("persetujuan reboot");
    const countAfter = (await db.select().from(auditLogs).where(eq(auditLogs.action, "server.reboot_approve"))).length;
    expect(countAfter).toBe(countBefore);
  });
});

describe("POST /api/system/reboot/cancel", () => {
  const cancel = (client: Client) => client("/api/system/reboot/cancel", { method: "POST" });

  it("noc membatalkan persetujuan yang menunggu jendela reboot", async () => {
    writeStatus("reboot-status.json", rebootFile({ state: "approved", approved_by: "Uji noc", approved_at: ago(MIN) }));
    writeFileSync(approvalFile, renderApproval({ requestId: REQUEST_ID, approvedBy: "Uji noc" }));
    expect((await cancel(admin)).status).toBe(403);
    expect(existsSync(approvalFile)).toBe(true);
    const res = await cancel(noc);
    expect(res.status).toBe(200);
    expect(existsSync(approvalFile)).toBe(false);
    const [row] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "server.reboot_cancel"), eq(auditLogs.entityId, REQUEST_ID)));
    expect(row?.before).toMatchObject({ requestId: REQUEST_ID, approvedBy: "Uji noc" });
  });

  it("tidak bisa dibatalkan bila belum disetujui atau server sedang reboot", async () => {
    writeStatus("reboot-status.json", rebootFile());
    expect((await cancel(noc)).status).toBe(409);
    writeStatus("reboot-status.json", rebootFile({ state: "rebooting", approved_by: "Uji noc" }));
    const res = await cancel(noc);
    expect(res.status).toBe(409);
    expect((await j(res)).error).toContain("sedang reboot");
  });
});

describe("label & berkas persetujuan", () => {
  it("approvalLabel hanya meloloskan karakter yang diterima host dan maksimal 40", () => {
    expect(approvalLabel("Budi Santoso")).toBe("Budi Santoso");
    expect(approvalLabel('Bu "Dewi" <noc>; $(id)')).toMatch(/^[A-Za-z0-9._ -]{1,40}$/);
    expect(approvalLabel("x".repeat(100))).toHaveLength(40);
    expect(approvalLabel("日本語")).toMatch(/^[A-Za-z0-9._ -]+$/);
    expect(approvalLabel("   ")).toBe("NOC");
  });

  it("renderApproval menolak request id yang bukan 16 hex", () => {
    expect(() => renderApproval({ requestId: "abc", approvedBy: "x" })).toThrow();
    expect(() => renderApproval({ requestId: "0123456789abcdeg", approvedBy: "x" })).toThrow();
  });
});

describe("pemberitahuan reboot ke grup NOC (ALARM_NOC)", () => {
  const dedupeKey = `server-reboot:${REQUEST_ID}`;
  const outbox = () => db.select().from(messageOutbox).where(eq(messageOutbox.dedupeKey, dedupeKey));
  const setChat = (chatId: string | null) => db.update(waTargets).set({ chatId }).where(eq(waTargets.key, "noc_group"));

  beforeEach(async () => {
    await db.delete(messageOutbox).where(like(messageOutbox.dedupeKey, "server-reboot:%"));
    await setChat("120363000000000009@g.us");
  });

  it("permintaan baru: satu pesan ke grup NOC, ditahan selama kirim otomatis WhatsApp mati", async () => {
    writeStatus("reboot-status.json", rebootFile());
    expect(await notifyRebootRequest()).toBe("queued");
    const [msg] = await outbox();
    expect(msg).toMatchObject({ templateKey: "ALARM_NOC", toChatId: "120363000000000009@g.us", toLabel: "Grup NOC", status: "held" });
    expect(msg!.body).toContain("Server ERP perlu reboot");
    expect(msg!.body).toContain("linux-image-6.8.0-99-generic");
    expect(msg!.body).toContain("Setujui reboot malam ini");
    expect(msg!.body).toContain("02:30 WIB");
    expect(msg!.body).not.toMatch(/\{\{/);
  });

  it("idempoten: dipanggil lagi (atau setelah restart API) tidak membuat pesan kedua", async () => {
    writeStatus("reboot-status.json", rebootFile());
    expect(await notifyRebootRequest()).toBe("queued");
    expect(await notifyRebootRequest()).toBe("skipped");
    resetRebootNotifications(); // seperti API yang baru restart
    expect(await notifyRebootRequest()).toBe("exists");
    expect(await outbox()).toHaveLength(1);
  });

  it("tidak ada pesan bila tidak ada permintaan, sudah disetujui, atau pemantau host mati", async () => {
    expect(await notifyRebootRequest()).toBe("skipped");
    writeStatus("reboot-status.json", rebootFile({ state: "none", request_id: "" }));
    expect(await notifyRebootRequest()).toBe("skipped");
    writeStatus("reboot-status.json", rebootFile({ state: "approved" }));
    expect(await notifyRebootRequest()).toBe("skipped");
    writeStatus("reboot-status.json", rebootFile({ updated_at: ago(3 * HOUR) }));
    expect(await notifyRebootRequest()).toBe("skipped");
    expect(await outbox()).toHaveLength(0);
  });

  it("chat ID grup NOC belum diisi: gagal tanpa melempar, dicoba lagi setelah jeda", async () => {
    await setChat(null);
    writeStatus("reboot-status.json", rebootFile());
    expect(await notifyRebootRequest()).toBe("failed");
    expect(await notifyRebootRequest()).toBe("skipped"); // masih dalam jeda coba ulang
    expect(await outbox()).toHaveLength(0);
    await setChat("120363000000000009@g.us");
    expect(await notifyRebootRequest(new Date(Date.now() + 20 * MIN))).toBe("queued");
  });

  it("isi pesan dari status: paket dibatasi & waktu dalam WIB", async () => {
    writeStatus("reboot-status.json", rebootFile({ packages: "a, b, c, d, e, f, g", window_start: "03:00" }));
    const vars = rebootAlarmVariables(await getRebootStatus());
    expect(vars.detail).toContain("a, b, c, d, e");
    expect(vars.detail).not.toContain("f, g");
    expect(vars.detail).toContain("03:00 WIB");
    expect(vars.waktu_mulai).toMatch(/WIB$/);
  });
});

describe("GET /api/system/device-modes (penanda LIVE di bilah atas)", () => {
  const createdOlts: string[] = [];
  const createdRouters: string[] = [];
  let savedSettings: { key: string; value: unknown }[] = [];
  const setSetting = (key: string, value: unknown) =>
    db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  const mine = <T extends { id: string }>(rows: T[], ids: string[]) => rows.filter((r) => ids.includes(r.id));

  beforeAll(async () => {
    savedSettings = await db.select({ key: settings.key, value: settings.value }).from(settings).where(inArray(settings.key, ["zte", "mikrotik"]));
    const [a, b] = await db
      .insert(olts)
      .values([
        { name: "OLT-MODE-A", liveMode: true },
        { name: "OLT-MODE-B", liveMode: false },
      ])
      .returning();
    createdOlts.push(a!.id, b!.id);
    const [r1, r2, r3] = await db
      .insert(networkDevices)
      .values([
        { name: "RTR-MODE-1", host: "192.0.2.21", liveMode: true },
        { name: "RTR-MODE-2", host: "192.0.2.22", liveMode: false },
        { name: "RTR-MODE-3", host: "192.0.2.23", liveMode: true, active: false },
      ])
      .returning();
    createdRouters.push(r1!.id, r2!.id, r3!.id);
  });

  afterAll(async () => {
    await db.delete(olts).where(inArray(olts.id, createdOlts));
    await db.delete(networkDevices).where(inArray(networkDevices.id, createdRouters));
    await db.delete(settings).where(inArray(settings.key, ["zte", "mikrotik"]));
    for (const row of savedSettings) await setSetting(row.key, row.value);
  });

  it("tanpa sesi 401; hanya owner, super admin, admin, noc (kasir, sales, teknisi 403)", async () => {
    expect((await (await import("../src/app")).app.request("/api/system/device-modes")).status).toBe(401);
    for (const [name, client] of Object.entries({ teknisi, kasir, sales })) {
      expect((await client("/api/system/device-modes")).status, name).toBe(403);
    }
    for (const [name, client] of Object.entries({ admin, noc, owner })) {
      expect((await client("/api/system/device-modes")).status, name).toBe(200);
    }
  });

  it("saklar global dry-run menang: semua perangkat dry_run / liveMode false, anyLive false", async () => {
    await setSetting("zte", { dryRun: true });
    await setSetting("mikrotik", { dryRun: true });
    const body = await j(noc("/api/system/device-modes"));
    expect(body.anyLive).toBe(false);
    expect(mine(body.olts, createdOlts).map((o: any) => o.effectiveMode)).toEqual(["dry_run", "dry_run"]);
    expect(mine(body.routers, createdRouters).map((r: any) => r.liveMode)).toEqual([false, false, false]);
  });

  it("OLT live hanya bila zte.dryRun mati DAN OLT itu live; bentuk respons sesuai kontrak, tanpa rahasia", async () => {
    await setSetting("zte", { dryRun: false });
    await setSetting("mikrotik", { dryRun: true });
    const body = await j(admin("/api/system/device-modes"));
    expect(Object.keys(body).sort()).toEqual(["anyLive", "olts", "routers"]);
    const [a, b] = mine(body.olts, createdOlts) as any[];
    expect(a).toEqual({ id: createdOlts[0], name: "OLT-MODE-A", effectiveMode: "live" });
    expect(b).toEqual({ id: createdOlts[1], name: "OLT-MODE-B", effectiveMode: "dry_run" });
    expect(body.anyLive).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/Enc|password|community|mgmtHost|host/i);
  });

  it("router live hanya bila mikrotik.dryRun mati, flag live menyala, dan router aktif", async () => {
    await setSetting("zte", { dryRun: true });
    await setSetting("mikrotik", { dryRun: false });
    const body = await j(owner("/api/system/device-modes"));
    const [r1, r2, r3] = mine(body.routers, createdRouters) as any[];
    expect(r1).toEqual({ id: createdRouters[0], name: "RTR-MODE-1", liveMode: true });
    expect(r2.liveMode).toBe(false);
    expect(r3.liveMode).toBe(false); // router nonaktif tidak menulis
    expect(body.anyLive).toBe(true);
  });
});
