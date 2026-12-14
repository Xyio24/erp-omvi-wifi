/**
 * Uji API WhatsApp (pesan, grup tujuan, status WAHA, webhook) terhadap database uji `<db>_test`
 * dan WAHA palsu di 127.0.0.1. Tidak ada pesan WhatsApp sungguhan yang dikirim.
 * Data fiktif: "Pelanggan Contoh", nomor 0812-0000-xxxx, email @test.local.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { and, asc, eq, inArray } from "@omvi/db";
import { auditLogs, customers, messageOutbox, staff, staffRoles } from "@omvi/db/schema";
import { signWahaWebhook, WAHA_HMAC_ALGORITHM_HEADER, WAHA_HMAC_HEADER } from "@omvi/waha";
import { startFakeWaha, type FakeWaha } from "@omvi/waha/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { enqueueTemplateMessage } from "../src/services/messages";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

async function makeUser(email: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `WA ${roles.join("+")}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password };
}

async function login(email: string, password: string): Promise<Client> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return async (path, init = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
}

const HMAC_KEY = "kunci-hmac-webhook-uji-0123456789";
const ENV_KEYS = ["WAHA_URL", "WAHA_API_KEY", "WAHA_SESSION", "WAHA_WEBHOOK_HMAC_KEY"] as const;

let owner: Client;
let admin: Client;
let kasir: Client;
let noc: Client;
let teknisi: Client;
let sales: Client;
let waha: FakeWaha;
let customerId: string;
let noPhoneCustomerId: string;
let originalSettings: Record<string, unknown> | undefined;

function useFakeWaha() {
  process.env.WAHA_URL = waha.url;
  process.env.WAHA_API_KEY = waha.apiKey;
  process.env.WAHA_SESSION = waha.session;
}
function clearWahaEnv() {
  for (const k of ENV_KEYS) process.env[k] = "";
  process.env.WAHA_SESSION = "default";
}
async function setWhatsapp(value: { autoEnabled: boolean; minDelaySec?: number; maxDelaySec?: number; dailyLimit?: number }) {
  const res = await owner("/api/settings/whatsapp", { method: "PUT", body: { minDelaySec: 5, maxDelaySec: 20, dailyLimit: 200, ...value } });
  expect(res.status).toBe(200);
}

const ISOLIR_VARS = { jatuh_tempo: "07/Des/26", nominal: "Rp 150.000", paket: "15 Mbps" };

beforeAll(async () => {
  const as = async (email: string, roles: StaffRole[]) => {
    const u = await makeUser(email, roles);
    return login(u.email, u.password);
  };
  owner = await as("wa-owner@test.local", ["owner"]);
  admin = await as("wa-admin@test.local", ["admin"]);
  kasir = await as("wa-kasir@test.local", ["kasir"]);
  noc = await as("wa-noc@test.local", ["noc"]);
  teknisi = await as("wa-teknisi@test.local", ["teknisi"]);
  sales = await as("wa-sales@test.local", ["sales"]);
  waha = await startFakeWaha();
  clearWahaEnv();

  // Pengaturan dikembalikan di afterAll supaya file tes lain melihat nilai seed.
  originalSettings = await j(owner("/api/settings"));
  const company = await owner("/api/settings/company", {
    method: "PUT",
    body: { name: "OMVI Uji", bankInfo: "BANK UJI 0000-0000 a.n. Pemilik Contoh", phone: "081200000000" },
  });
  expect(company.status).toBe(200);

  const [c1, c2] = await db
    .insert(customers)
    .values([
      { code: "WA0001", name: "Pelanggan Contoh", phone: "0812-0000-0001", address: "Jl. Contoh No. 1" },
      { code: "WA0002", name: "Pelanggan Tanpa Nomor", phone: null },
    ])
    .returning();
  customerId = c1!.id;
  noPhoneCustomerId = c2!.id;
});

afterEach(() => {
  clearWahaEnv();
  waha.reset();
});

afterAll(async () => {
  for (const key of ["company", "whatsapp"]) {
    if (originalSettings?.[key]) await owner(`/api/settings/${key}`, { method: "PUT", body: originalSettings[key] });
  }
  // Pelanggan uji dihapus supaya tidak ikut muncul di pencarian file tes lain (mis. customers.test.ts)
  await db.delete(customers).where(inArray(customers.id, [customerId, noPhoneCustomerId]));
  await waha.close();
  await pool.end();
});

describe("RBAC pesan WhatsApp", () => {
  it("wajib login", async () => {
    expect((await app.request("/api/messages")).status).toBe(401);
    expect((await app.request("/api/whatsapp/status")).status).toBe(401);
    expect((await app.request("/api/wa-targets")).status).toBe(401);
  });

  it("teknisi & sales tidak boleh mengirim atau melihat log", async () => {
    const body = { templateKey: "ISOLIR", mode: "manual", to: { type: "customer", customerId }, variables: ISOLIR_VARS };
    for (const client of [teknisi, sales]) {
      expect((await client("/api/messages", { method: "POST", body })).status).toBe(403);
      expect((await client("/api/messages")).status).toBe(403);
      expect((await client("/api/messages/preview", { method: "POST", body })).status).toBe(403);
      expect((await client("/api/messages/recipients?q=Contoh")).status).toBe(403);
      expect((await client("/api/whatsapp/status")).status).toBe(403);
      expect((await client("/api/wa-targets")).status).toBe(403);
    }
    expect((await teknisi("/api/messages/00000000-0000-4000-8000-000000000000/retry", { method: "POST" })).status).toBe(403);
    expect((await teknisi("/api/messages/00000000-0000-4000-8000-000000000000/cancel", { method: "POST" })).status).toBe(403);
    expect((await teknisi("/api/messages/00000000-0000-4000-8000-000000000000/mark-sent", { method: "POST" })).status).toBe(403);
  });

  it("admin, kasir & noc boleh mengirim", async () => {
    for (const client of [admin, kasir, noc]) {
      const res = await client("/api/messages", {
        method: "POST",
        body: { templateKey: "ISOLIR", mode: "manual", to: { type: "customer", customerId }, variables: ISOLIR_VARS },
      });
      expect(res.status, await res.clone().text()).toBe(201);
    }
  });

  it("hanya admin & noc yang mengelola grup tujuan; kasir hanya melihat", async () => {
    expect((await kasir("/api/wa-targets")).status).toBe(200);
    expect((await kasir("/api/wa-targets", { method: "POST", body: { key: "grup_kasir", name: "Grup Kasir" } })).status).toBe(403);
    expect((await kasir("/api/whatsapp/groups")).status).toBe(403);
  });
});

describe("kirim pesan dari template", () => {
  it("validasi input", async () => {
    const bad = await j(admin("/api/messages", { method: "POST", body: { templateKey: "isolir", mode: "kirim", to: { type: "x" } } }));
    expect(bad.error).toBe("Data tidak valid");
    expect(bad.issues.map((i: { path: string }) => i.path)).toEqual(expect.arrayContaining(["templateKey", "mode"]));

    const unknownTemplate = await admin("/api/messages", {
      method: "POST",
      body: { templateKey: "TIDAK_ADA", mode: "manual", to: { type: "customer", customerId } },
    });
    expect(unknownTemplate.status).toBe(404);

    const badPhone = await admin("/api/messages", {
      method: "POST",
      body: { templateKey: "ISOLIR", mode: "manual", to: { type: "phone", phone: "12345678" }, variables: ISOLIR_VARS },
    });
    expect(badPhone.status).toBe(400);
    expect((await j(badPhone)).error).toContain("Nomor WhatsApp tidak valid");

    const noPhone = await admin("/api/messages", {
      method: "POST",
      body: { templateKey: "ISOLIR", mode: "manual", to: { type: "customer", customerId: noPhoneCustomerId }, variables: ISOLIR_VARS },
    });
    expect(noPhone.status).toBe(400);
    expect((await j(noPhone)).error).toContain("belum punya nomor WhatsApp");
  });

  it("variabel yang belum diisi ditolak (pelanggan tidak pernah menerima {{...}})", async () => {
    const res = await admin("/api/messages", {
      method: "POST",
      body: { templateKey: "ISOLIR", mode: "manual", to: { type: "customer", customerId }, variables: { paket: "15 Mbps" } },
    });
    expect(res.status).toBe(400);
    expect((await j(res)).error).toBe("Variabel belum diisi: {{jatuh_tempo}}, {{nominal}}");
  });

  it("pratinjau: variabel pelanggan & perusahaan terisi otomatis, yang kosong tetap {{...}}", async () => {
    const res = await admin("/api/messages/preview", {
      method: "POST",
      body: { templateKey: "ISOLIR", to: { type: "customer", customerId }, variables: { paket: "15 Mbps" } },
    });
    expect(res.status).toBe(200);
    const p = await j(res);
    expect(p.text).toContain("Halo Pelanggan Contoh,");
    expect(p.text).toContain("ID Pelanggan WA0001");
    expect(p.text).toContain("OMVI Uji");
    expect(p.text).toContain("{{nominal}}");
    expect(p.missing).toEqual(["jatuh_tempo", "nominal"]);
    expect(p.waMeLink).toBeNull();
    expect(p.recipient).toEqual({ chatId: "6281200000001@c.us", label: "Pelanggan Contoh (WA0001)", msisdn: "6281200000001" });
  });

  it("mode manual: teks + link wa.me, lalu ditandai terkirim", async () => {
    const res = await kasir("/api/messages", {
      method: "POST",
      body: { templateKey: "ISOLIR", mode: "manual", to: { type: "customer", customerId }, variables: ISOLIR_VARS },
    });
    expect(res.status).toBe(201);
    const r = await j(res);
    expect(r.created).toBe(true);
    expect(r.text).toContain("Tagihan: Rp 150.000 (15 Mbps)");
    expect(r.text).toContain("BANK UJI 0000-0000");
    expect(r.waMeLink).toBe(`https://wa.me/6281200000001?text=${encodeURIComponent(r.text)}`);
    expect(r.message).toMatchObject({ channel: "manual", status: "manual_pending", toChatId: "6281200000001@c.us", templateKey: "ISOLIR" });

    const done = await kasir(`/api/messages/${r.message.id}/mark-sent`, { method: "POST" });
    expect(done.status).toBe(200);
    const d = await j(done);
    expect(d.status).toBe("manual_done");
    expect(d.sentAt).toBeTruthy();
    expect((await kasir(`/api/messages/${r.message.id}/mark-sent`, { method: "POST" })).status).toBe(409);

    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, r.message.id));
    expect(logs.map((l) => l.action).sort()).toEqual(["message.create", "message.mark_sent"]);
  });

  it("mode otomatis: ditahan bila kirim otomatis mati / WAHA belum dikonfigurasi, antre bila siap", async () => {
    const send = () =>
      admin("/api/messages", {
        method: "POST",
        body: { templateKey: "ISOLIR", mode: "auto", to: { type: "phone", phone: "0812-0000-0002", name: "Pelanggan Contoh Dua" }, variables: { ...ISOLIR_VARS, id_pelanggan: "WA0099", nama: "Pelanggan Contoh Dua" } },
      });

    await setWhatsapp({ autoEnabled: false });
    const off = await j(send());
    expect(off.message).toMatchObject({ channel: "waha", status: "held", holdReason: "Kirim otomatis dimatikan di Pengaturan › WhatsApp" });
    expect(off.waMeLink).toContain("https://wa.me/6281200000002");

    await setWhatsapp({ autoEnabled: true });
    const noWaha = await j(send());
    expect(noWaha.message.status).toBe("held");
    expect(noWaha.message.holdReason).toBe("WAHA belum dikonfigurasi: WAHA_URL dan WAHA_API_KEY belum diisi");

    useFakeWaha();
    const ready = await j(send());
    expect(ready.message).toMatchObject({ status: "queued", holdReason: null, toChatId: "6281200000002@c.us", toLabel: "Pelanggan Contoh Dua" });
    // API tidak pernah mengirim langsung: pengiriman hanya oleh worker
    expect(waha.sent).toHaveLength(0);
    await setWhatsapp({ autoEnabled: false });
  });

  it("template khusus otomatis tidak bisa dikirim manual (dan sebaliknya)", async () => {
    const res = await noc("/api/messages", {
      method: "POST",
      body: { templateKey: "ALARM_NOC", mode: "manual", to: { type: "phone", phone: "081200000003" } },
    });
    expect(res.status).toBe(400);
    expect((await j(res)).error).toContain("hanya untuk kirim otomatis");
  });

  it("grup tujuan: wajib punya chat ID; teks disalin tanpa link wa.me", async () => {
    const alarm = {
      judul_alarm: "ODP TSTM 1.1.1.1.3 DOWN",
      severity: "KRITIS",
      lokasi: "TSTM › RK 1 › ODP 3",
      jumlah_terdampak: "7",
      waktu_mulai: "14 Des 2026 08:15",
      detail: "Uji alarm",
    };
    const body = { templateKey: "ALARM_NOC", mode: "auto", to: { type: "group", targetKey: "noc_group" }, variables: alarm };
    const noChat = await noc("/api/messages", { method: "POST", body });
    expect(noChat.status).toBe(400);
    expect((await j(noChat)).error).toContain("belum diatur");

    const targets = await j(noc("/api/wa-targets"));
    const nocGroup = targets.find((t: { key: string }) => t.key === "noc_group");
    expect(nocGroup.isBuiltIn).toBe(true);
    expect((await noc(`/api/wa-targets/${nocGroup.id}`, { method: "PATCH", body: { chatId: "120363000000000002@g.us" } })).status).toBe(200);

    const res = await noc("/api/messages", { method: "POST", body });
    expect(res.status).toBe(201);
    const r = await j(res);
    expect(r.message).toMatchObject({ toChatId: "120363000000000002@g.us", toLabel: "Grup NOC", status: "held" });
    expect(r.waMeLink).toBeNull();
    expect(r.text).toContain("*ODP TSTM 1.1.1.1.3 DOWN*");

    const filtered = await j(noc("/api/messages?target=noc_group"));
    expect(filtered.total).toBe(1);
    expect(filtered.items[0].id).toBe(r.message.id);
  });

  it("enqueueTemplateMessage idempoten dengan dedupeKey", async () => {
    const input = {
      templateKey: "ISOLIR",
      to: { type: "customer" as const, customerId },
      variables: ISOLIR_VARS,
      ref: { type: "subscription", id: customerId },
      dedupeKey: `uji-isolir:${customerId}`,
    };
    const first = await db.transaction((tx) => enqueueTemplateMessage(input, { tx }));
    const second = await enqueueTemplateMessage(input);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.message.id).toBe(first.message.id);
    const rows = await db.select().from(messageOutbox).where(eq(messageOutbox.dedupeKey, input.dedupeKey));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ refType: "subscription", refId: customerId, channel: "waha" });
  });
});

describe("log & aksi pesan", () => {
  async function newAuto() {
    const r = await j(
      admin("/api/messages", {
        method: "POST",
        body: { templateKey: "ISOLIR", mode: "auto", to: { type: "customer", customerId }, variables: ISOLIR_VARS },
      }),
    );
    return r.message as { id: string; status: string };
  }

  it("batal lalu coba ulang; pesan yang sedang dikirim tidak bisa diubah", async () => {
    const m = await newAuto();
    const cancelled = await j(admin(`/api/messages/${m.id}/cancel`, { method: "POST" }));
    expect(cancelled.status).toBe("cancelled");
    expect((await admin(`/api/messages/${m.id}/cancel`, { method: "POST" })).status).toBe(409);

    useFakeWaha();
    await setWhatsapp({ autoEnabled: true });
    await db.update(messageOutbox).set({ status: "failed", attempts: 5, lastError: "Gagal setelah 5 percobaan" }).where(eq(messageOutbox.id, m.id));
    const retried = await j(admin(`/api/messages/${m.id}/retry`, { method: "POST" }));
    expect(retried).toMatchObject({ status: "queued", attempts: 0, lastError: null });
    await setWhatsapp({ autoEnabled: false });

    await db.update(messageOutbox).set({ status: "sending" }).where(eq(messageOutbox.id, m.id));
    for (const action of ["cancel", "retry", "mark-sent"]) {
      const res = await admin(`/api/messages/${m.id}/${action}`, { method: "POST" });
      expect(res.status).toBe(409);
      expect((await j(res)).error).toContain("Sedang dikirim");
    }
    expect((await admin("/api/messages/00000000-0000-4000-8000-000000000000/cancel", { method: "POST" })).status).toBe(404);
    expect((await admin("/api/messages/bukan-uuid/cancel", { method: "POST" })).status).toBe(400);
  });

  it("pesan manual tidak bisa dicoba ulang via WAHA", async () => {
    const r = await j(
      admin("/api/messages", {
        method: "POST",
        body: { templateKey: "ISOLIR", mode: "manual", to: { type: "customer", customerId }, variables: ISOLIR_VARS },
      }),
    );
    await admin(`/api/messages/${r.message.id}/cancel`, { method: "POST" });
    expect((await admin(`/api/messages/${r.message.id}/retry`, { method: "POST" })).status).toBe(409);
  });

  it("filter status / template / pencarian, halaman, dan jumlah per status", async () => {
    const all = await j(admin("/api/messages?pageSize=2"));
    expect(all.items).toHaveLength(2);
    expect(all.total).toBeGreaterThan(2);
    expect(all.page).toBe(1);
    expect(Object.values(all.counts as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(all.total);
    expect(all.items[0].createdByName).toBeTruthy();

    const page2 = await j(admin("/api/messages?pageSize=2&page=2"));
    expect(page2.items[0].id).not.toBe(all.items[0].id);

    const held = await j(admin("/api/messages?status=held&pageSize=100"));
    expect(held.items.length).toBeGreaterThan(0);
    expect(held.items.every((m: { status: string }) => m.status === "held")).toBe(true);
    expect(held.counts.manual_done).toBe(all.counts.manual_done);

    const alarm = await j(admin("/api/messages?templateKey=ALARM_NOC"));
    expect(alarm.items.every((m: { templateKey: string }) => m.templateKey === "ALARM_NOC")).toBe(true);

    const search = await j(admin("/api/messages?q=Contoh%20Dua"));
    expect(search.total).toBe(3);
    const wildcard = await j(admin("/api/messages?q=%25"));
    expect(wildcard.total).toBe(0);

    expect((await admin("/api/messages?status=terbang")).status).toBe(400);
    expect((await admin("/api/messages?pageSize=1000")).status).toBe(400);
  });

  it("cari pelanggan tujuan berdasarkan nama atau nomor", async () => {
    const byName = await j(kasir("/api/messages/recipients?q=pelanggan%20contoh"));
    expect(byName.map((c: { code: string }) => c.code)).toContain("WA0001");
    // File tes lain bisa meninggalkan pelanggan fiktif bernomor mirip: cukup pastikan WA0001 ada
    // dan setiap hasil memang cocok dengan angka nomor yang dicari.
    const byPhone: { code: string; phone: string | null; hasValidPhone: boolean }[] = await j(kasir("/api/messages/recipients?q=0812-0000-0001"));
    expect(byPhone).toContainEqual(expect.objectContaining({ code: "WA0001", hasValidPhone: true }));
    for (const r of byPhone) expect((r.phone ?? "").replace(/\D/g, "")).toContain("81200000001");
    const noPhone = await j(kasir("/api/messages/recipients?q=tanpa%20nomor"));
    expect(noPhone[0].hasValidPhone).toBe(false);
    expect((await kasir("/api/messages/recipients?q=")).status).toBe(400);
  });
});

describe("grup tujuan (wa-targets)", () => {
  it("CRUD dengan validasi chat ID & kunci unik", async () => {
    const created = await admin("/api/wa-targets", { method: "POST", body: { key: "grup_sales", name: "Grup Sales", chatId: "0812-0000-0009" } });
    expect(created.status).toBe(201);
    const t = await j(created);
    expect(t).toMatchObject({ key: "grup_sales", chatId: "6281200000009@c.us", isBuiltIn: false, active: true });

    const dup = await admin("/api/wa-targets", { method: "POST", body: { key: "grup_sales", name: "Lagi" } });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toBe("Kunci grup tujuan sudah dipakai");

    const badChat = await admin("/api/wa-targets", { method: "POST", body: { key: "grup_x", name: "X", chatId: "bukan-chat-id" } });
    expect(badChat.status).toBe(400);
    const badKey = await admin("/api/wa-targets", { method: "POST", body: { key: "Grup X", name: "X" } });
    expect(badKey.status).toBe(400);

    const patched = await j(noc(`/api/wa-targets/${t.id}`, { method: "PATCH", body: { chatId: "", active: false } }));
    expect(patched).toMatchObject({ chatId: null, active: false });
    // Field yang tidak dikirim tidak berubah: grup nonaktif tidak diaktifkan lagi diam-diam
    const renamed = await j(noc(`/api/wa-targets/${t.id}`, { method: "PATCH", body: { name: "Grup Sales Baru" } }));
    expect(renamed).toMatchObject({ name: "Grup Sales Baru", chatId: null, active: false });
    expect((await noc(`/api/wa-targets/${t.id}`, { method: "PATCH", body: {} })).status).toBe(400);

    const inactive = await admin("/api/messages", {
      method: "POST",
      body: { templateKey: "ISOLIR", mode: "manual", to: { type: "group", targetKey: "grup_sales" }, variables: ISOLIR_VARS },
    });
    expect(inactive.status).toBe(400);
    expect((await j(inactive)).error).toContain("nonaktif");

    expect((await admin(`/api/wa-targets/${t.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await admin(`/api/wa-targets/${t.id}`, { method: "DELETE" })).status).toBe(404);

    const list = await j(admin("/api/wa-targets"));
    const builtIn = list.find((x: { key: string }) => x.key === "technician_group");
    const del = await admin(`/api/wa-targets/${builtIn.id}`, { method: "DELETE" });
    expect(del.status).toBe(400);
    expect((await j(del)).error).toContain("Grup bawaan");

    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "wa_target"), eq(auditLogs.entityId, t.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["wa_target.create", "wa_target.delete", "wa_target.update", "wa_target.update"]);
  });
});

describe("status WAHA", () => {
  it("belum dikonfigurasi: aman, dengan keterangan", async () => {
    const s = await j(admin("/api/whatsapp/status"));
    expect(s).toMatchObject({ configured: false, session: null, ready: false, autoEnabled: false, dailyLimit: 200, webhookConfigured: false });
    expect(s.problem).toContain("WAHA_URL");
    expect(JSON.stringify(s)).not.toContain(waha.apiKey);
    expect((await admin("/api/whatsapp/groups")).status).toBe(503);
  });

  it("WAHA palsu siap: status sesi & daftar grup", async () => {
    useFakeWaha();
    process.env.WAHA_WEBHOOK_HMAC_KEY = HMAC_KEY;
    const s = await j(kasir("/api/whatsapp/status"));
    expect(s).toMatchObject({ configured: true, problem: null, ready: true, sessionError: null, webhookConfigured: true });
    expect(s.session).toMatchObject({ name: "default", status: "WORKING", me: { id: "6281200000000@c.us" } });
    expect(s.remainingToday).toBe(s.dailyLimit - s.sentToday);
    expect(JSON.stringify(s)).not.toContain(waha.apiKey);
    expect(waha.requests[0]?.apiKey).toBe(waha.apiKey);

    const groups = await j(noc("/api/whatsapp/groups"));
    expect(groups).toEqual([
      { id: "120363000000000002@g.us", name: "Grup NOC Uji" },
      { id: "120363000000000001@g.us", name: "Grup Teknisi Uji" },
    ]);
  });

  it("WAHA mati: tetap 200 dengan pesan error; API key salah dijelaskan", async () => {
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const port = (s.address() as AddressInfo).port;
    await new Promise<void>((r) => s.close(() => r()));
    process.env.WAHA_URL = `http://127.0.0.1:${port}`;
    process.env.WAHA_API_KEY = "kunci-apa-saja";
    const down = await admin("/api/whatsapp/status");
    expect(down.status).toBe(200);
    const d = await j(down);
    expect(d).toMatchObject({ configured: true, ready: false, session: null });
    expect(d.sessionError).toContain("tidak bisa dihubungi");
    expect((await admin("/api/whatsapp/groups")).status).toBe(502);

    useFakeWaha();
    process.env.WAHA_API_KEY = "kunci-salah";
    const wrongKey = await j(admin("/api/whatsapp/status"));
    expect(wrongKey.sessionError).toContain("API key WAHA ditolak");
  });
});

describe("webhook WAHA", () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    app.request("/api/webhooks/waha", { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  const signed = (body: string, key = HMAC_KEY) => ({ [WAHA_HMAC_HEADER]: signWahaWebhook(body, key), [WAHA_HMAC_ALGORITHM_HEADER]: "sha512" });

  async function sentMessage(providerKey: string) {
    const [row] = await db
      .insert(messageOutbox)
      .values({
        channel: "waha",
        status: "sent",
        toChatId: "6281200000001@c.us",
        toLabel: "Pelanggan Contoh",
        body: "Halo Pelanggan Contoh (uji webhook)",
        providerMessageId: providerKey,
        attempts: 1,
        sentAt: new Date(),
      })
      .returning();
    return row!;
  }
  const ackEvent = (id: string, ack: number, session = "default") =>
    JSON.stringify({ event: "message.ack", session, payload: { id, ack, fromMe: true } });

  it("ditolak bila kunci HMAC belum diatur di server", async () => {
    const body = ackEvent("true_6281200000001@c.us_3EB0AAA", 2);
    const res = await post(body, signed(body));
    expect(res.status).toBe(503);
  });

  it("HMAC benar: ack diperbarui (tanpa sesi login); HMAC salah / tidak ada: ditolak", async () => {
    process.env.WAHA_WEBHOOK_HMAC_KEY = HMAC_KEY;
    const m = await sentMessage("3EB0AAA0000000000001");
    const body = ackEvent("true_6281200000001@c.us_3EB0AAA0000000000001", 3);

    const ok = await post(body, signed(body));
    expect(ok.status).toBe(200);
    expect(await j(ok)).toEqual({ ok: true, matched: 1 });
    const [row] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, m.id));
    expect(row).toMatchObject({ ack: 3, status: "sent" });
    expect(row!.ackAt).toBeTruthy();

    // Ack lebih rendah yang datang terlambat tidak menurunkan status
    const late = ackEvent("true_6281200000001@c.us_3EB0AAA0000000000001", 2);
    expect(await j(post(late, signed(late)))).toEqual({ ok: true, matched: 0 });

    const forged = ackEvent("true_6281200000001@c.us_3EB0AAA0000000000001", -1);
    expect((await post(forged, signed(forged, "kunci-lain-yang-salah-123456"))).status).toBe(401);
    expect((await post(forged)).status).toBe(401);
    expect((await post(forged, { [WAHA_HMAC_HEADER]: "abc" })).status).toBe(401);
    // Badan diubah setelah ditandatangani
    expect((await post(forged, signed(body))).status).toBe(401);
    expect((await post(forged, { ...signed(forged), [WAHA_HMAC_ALGORITHM_HEADER]: "sha256" })).status).toBe(401);
    const [after] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, m.id));
    expect(after!.ack).toBe(3);
  });

  it("ack ERROR menandai pesan gagal & tercatat di audit", async () => {
    process.env.WAHA_WEBHOOK_HMAC_KEY = HMAC_KEY;
    const m = await sentMessage("3EB0BBB0000000000002");
    const body = ackEvent("true_6281200000001@c.us_3EB0BBB0000000000002", -1);
    expect((await post(body, signed(body))).status).toBe(200);
    const [row] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, m.id));
    expect(row).toMatchObject({ status: "failed", ack: -1 });
    expect(row!.lastError).toContain("ack ERROR");
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, m.id));
    expect(logs).toEqual([expect.objectContaining({ action: "message.ack_failed", actorUserId: null, actorLabel: "WAHA (webhook)" })]);
  });

  it("ack diterima setelah ack ERROR: pesan kembali terkirim (tidak tampil gagal & tidak dikirim ulang)", async () => {
    process.env.WAHA_WEBHOOK_HMAC_KEY = HMAC_KEY;
    const m = await sentMessage("3EB0CCC0000000000003");
    const failed = ackEvent("true_6281200000001@c.us_3EB0CCC0000000000003", -1);
    expect((await post(failed, signed(failed))).status).toBe(200);
    // Ack SERVER (1) belum membuktikan pesan sampai: tetap gagal
    const server = ackEvent("true_6281200000001@c.us_3EB0CCC0000000000003", 1);
    expect(await j(post(server, signed(server)))).toEqual({ ok: true, matched: 0 });

    const delivered = ackEvent("true_6281200000001@c.us_3EB0CCC0000000000003", 2);
    expect(await j(post(delivered, signed(delivered)))).toEqual({ ok: true, matched: 1 });
    const [row] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, m.id));
    expect(row).toMatchObject({ status: "sent", ack: 2, lastError: null });
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, m.id)).orderBy(asc(auditLogs.id));
    expect(logs.map((l) => l.action)).toEqual(["message.ack_failed", "message.ack_recovered"]);

    // Pesan gagal karena sebab lain (bukan ack ERROR) tidak diubah statusnya oleh ack
    const other = await sentMessage("3EB0DDD0000000000004");
    await db.update(messageOutbox).set({ status: "failed", lastError: "Gagal permanen: HTTP 400", ack: -1 }).where(eq(messageOutbox.id, other.id));
    const ack2 = ackEvent("true_6281200000001@c.us_3EB0DDD0000000000004", 2);
    expect((await post(ack2, signed(ack2))).status).toBe(200);
    const [otherRow] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, other.id));
    expect(otherRow).toMatchObject({ status: "failed", ack: 2 });
  });

  it("event lain / sesi lain diabaikan; JSON rusak & badan terlalu besar ditolak", async () => {
    process.env.WAHA_WEBHOOK_HMAC_KEY = HMAC_KEY;
    const status = JSON.stringify({ event: "session.status", session: "default", payload: { status: "WORKING" } });
    expect(await j(post(status, signed(status)))).toEqual({ ok: true, ignored: "session.status" });
    const other = ackEvent("true_6281200000001@c.us_X", 2, "sesi-lain");
    expect(await j(post(other, signed(other)))).toEqual({ ok: true, ignored: "session" });

    const broken = "{bukan json";
    expect((await post(broken, signed(broken))).status).toBe(400);
    const noAck = JSON.stringify({ event: "message.ack", session: "default", payload: { id: "", ack: 9 } });
    expect((await post(noAck, signed(noAck))).status).toBe(400);

    const huge = JSON.stringify({ event: "message", session: "default", payload: { body: "x".repeat(300 * 1024) } });
    expect((await post(huge, signed(huge))).status).toBe(413);
  });
});
