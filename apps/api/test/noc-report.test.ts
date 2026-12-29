/**
 * Uji API laporan harian NOC: tombol "Kirim laporan sekarang" (antrean memori, tanpa Valkey), RBAC,
 * audit, 503 saat antrean mati, dan pengaturan noc_report.
 */
import { todayLocal } from "@omvi/core";
import { eq } from "@omvi/db";
import { auditLogs, settings } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { createMemoryNocReportTransport, setNocReportTransport, type MemoryNocReportTransport } from "../src/services/noc-report-jobs";
import { loginAs, type Client } from "./auth-helpers";

let owner: Client, admin: Client, noc: Client, kasir: Client, teknisi: Client, sales: Client;
let transport: MemoryNocReportTransport;
let previousSetting: unknown;

beforeAll(async () => {
  transport = createMemoryNocReportTransport();
  setNocReportTransport(transport);
  owner = await loginAs("lapnoc-owner@test.local", ["owner"]);
  admin = await loginAs("lapnoc-admin@test.local", ["admin"]);
  noc = await loginAs("lapnoc-noc@test.local", ["noc"]);
  kasir = await loginAs("lapnoc-kasir@test.local", ["kasir"]);
  teknisi = await loginAs("lapnoc-teknisi@test.local", ["teknisi"]);
  sales = await loginAs("lapnoc-sales@test.local", ["sales"]);
  [{ value: previousSetting } = { value: undefined }] = await db.select().from(settings).where(eq(settings.key, "noc_report"));
});

afterAll(async () => {
  setNocReportTransport(null);
  await db.delete(auditLogs).where(eq(auditLogs.action, "noc_report.send_now"));
  if (previousSetting === undefined) await db.delete(settings).where(eq(settings.key, "noc_report"));
  else await db.update(settings).set({ value: previousSetting }).where(eq(settings.key, "noc_report"));
  await pool.end();
});

describe("POST /api/noc-report/send", () => {
  it("tanpa login 401", async () => {
    expect((await app.request("/api/noc-report/send", { method: "POST" })).status).toBe(401);
  });

  it("kasir, teknisi, dan sales 403; tidak ada job masuk antrean", async () => {
    transport.jobs.length = 0;
    for (const [name, who] of [["kasir", kasir], ["teknisi", teknisi], ["sales", sales]] as const) {
      expect((await who("/api/noc-report/send", { method: "POST" })).status, name).toBe(403);
    }
    expect(transport.jobs).toHaveLength(0);
  });

  it("owner, admin, dan NOC boleh: job manual masuk antrean dan tercatat di audit", async () => {
    transport.jobs.length = 0;
    for (const [name, who] of [["owner", owner], ["admin", admin], ["noc", noc]] as const) {
      const res = await who("/api/noc-report/send", { method: "POST" });
      expect(res.status, name).toBe(202);
      expect(await res.json()).toEqual({ queued: true, businessDate: todayLocal() });
    }
    expect(transport.jobs).toHaveLength(3);
    expect(transport.jobs[0]).toMatchObject({ trigger: "manual" });
    expect(transport.jobs[0]!.requestedBy).toBeTruthy();
    expect(transport.jobs[0]!.requestedAt).toBeTruthy();
    const rows = await db.select().from(auditLogs).where(eq(auditLogs.action, "noc_report.send_now"));
    expect(rows.length).toBeGreaterThanOrEqual(3);
  });

  it("antrean tidak terjangkau 503 dan tidak ada audit baru", async () => {
    const before = (await db.select().from(auditLogs).where(eq(auditLogs.action, "noc_report.send_now"))).length;
    transport.failWith = "Valkey mati";
    const res = await admin("/api/noc-report/send", { method: "POST" });
    transport.failWith = null;
    expect(res.status).toBe(503);
    const after = (await db.select().from(auditLogs).where(eq(auditLogs.action, "noc_report.send_now"))).length;
    expect(after).toBe(before);
  });
});

describe("pengaturan noc_report", () => {
  it("owner menyimpan, NOC membaca; bentuk salah ditolak", async () => {
    expect((await owner("/api/settings/noc_report", { method: "PUT", body: { enabled: false } })).status).toBe(200);
    const all: any = await (await noc("/api/settings")).json();
    expect(all.noc_report).toEqual({ enabled: false });
    expect((await owner("/api/settings/noc_report", { method: "PUT", body: { enabled: "ya" } })).status).toBe(400);
    expect((await admin("/api/settings/noc_report", { method: "PUT", body: { enabled: true } })).status).toBe(403);
  });
});
