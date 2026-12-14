/**
 * IP klien di belakang proxy: header X-Forwarded-For / Cf-Connecting-Ip hanya dipercaya bila
 * sambungan langsung berasal dari proxy tepercaya (API_TRUSTED_PROXIES; di tes = loopback), dan
 * tidak bisa dipalsukan oleh klien. Dipakai audit log & rate limit login (better-auth).
 */
import { auditLogs, desc, eq } from "@omvi/db";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { normalizeIp, parseTrustedProxies, resolveClientIp } from "../src/lib/client-ip";
import { requestForAuth, clientIp } from "../src/lib/request-ip";
import { loginAs, peer, ORIGIN, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

describe("normalizeIp", () => {
  it("menerima IPv4/IPv6 valid & memetakan ::ffff:", () => {
    expect(normalizeIp("203.0.113.9")).toBe("203.0.113.9");
    expect(normalizeIp(" ::ffff:203.0.113.9 ")).toBe("203.0.113.9");
    expect(normalizeIp("2001:db8::1")).toBe("2001:db8::1");
    expect(normalizeIp("fe80::1%eth0")).toBe("fe80::1");
  });

  it("menolak teks yang bukan IP (mencegah log/audit tercemar)", () => {
    for (const bad of ["", null, undefined, "unknown", "1.2.3.4, 5.6.7.8", "<script>", "999.1.1.1", "1.2.3.4:80"]) {
      expect(normalizeIp(bad), String(bad)).toBeNull();
    }
  });
});

describe("parseTrustedProxies", () => {
  it("kosong = tidak ada proxy tepercaya", () => {
    const none = parseTrustedProxies("");
    expect(none.check("127.0.0.1", "ipv4")).toBe(false);
    expect(none.check("10.0.0.5", "ipv4")).toBe(false);
  });

  it("kata kunci private, loopback, IP tunggal, CIDR, IPv6", () => {
    const list = parseTrustedProxies("private, 192.0.2.5 198.51.100.0/24,loopback,2001:db8::/32");
    for (const ip of ["10.1.2.3", "172.17.0.2", "192.168.1.1", "192.0.2.5", "198.51.100.77", "127.0.0.1"]) {
      expect(list.check(ip, "ipv4"), ip).toBe(true);
    }
    for (const ip of ["192.0.2.6", "203.0.113.1", "172.32.0.1", "198.51.101.1"]) expect(list.check(ip, "ipv4"), ip).toBe(false);
    expect(list.check("2001:db8::7", "ipv6")).toBe(true);
    expect(list.check("2001:db9::7", "ipv6")).toBe(false);
  });

  it("entri tidak valid ditolak dengan jelas", () => {
    for (const bad of ["bukan-ip", "10.0.0.0/33", "10.0.0.1/8/8", "2001:db8::/129", "10.0.0.0/abc"]) {
      expect(() => parseTrustedProxies(bad), bad).toThrow();
    }
  });
});

describe("resolveClientIp", () => {
  const trusted = parseTrustedProxies("private");

  it("peer bukan proxy tepercaya: header diabaikan, IP = alamat sambungan", () => {
    expect(
      resolveClientIp({ peer: "203.0.113.50", forwardedFor: "1.1.1.1", cfConnectingIp: "2.2.2.2", trusted }),
    ).toBe("203.0.113.50");
  });

  it("tanpa peer (bukan sambungan jaringan) IP tidak diketahui walau ada header", () => {
    expect(resolveClientIp({ peer: null, forwardedFor: "1.1.1.1", cfConnectingIp: "2.2.2.2", trusted })).toBeNull();
    expect(resolveClientIp({ peer: undefined, trusted })).toBeNull();
  });

  it("peer tepercaya: X-Forwarded-For dibaca dari kanan, entri palsu di kiri diabaikan", () => {
    expect(resolveClientIp({ peer: "172.18.0.4", forwardedFor: "9.9.9.9, 198.51.100.7", trusted })).toBe("198.51.100.7");
    // Rantai berlapis: NPM (192.168) lalu Caddy (172.18) di kanan dilewati
    expect(resolveClientIp({ peer: "172.18.0.4", forwardedFor: "9.9.9.9, 198.51.100.7, 192.168.1.5", trusted })).toBe("198.51.100.7");
  });

  it("peer tepercaya: entri bukan IP memutus rantai, jatuh ke Cf-Connecting-Ip lalu peer", () => {
    expect(resolveClientIp({ peer: "172.18.0.4", forwardedFor: "198.51.100.7, sampah", trusted, cfConnectingIp: "203.0.113.9" })).toBe("203.0.113.9");
    expect(resolveClientIp({ peer: "172.18.0.4", forwardedFor: "sampah", trusted })).toBe("172.18.0.4");
  });

  it("peer tepercaya tanpa X-Forwarded-For memakai Cf-Connecting-Ip yang valid saja", () => {
    expect(resolveClientIp({ peer: "172.18.0.4", cfConnectingIp: "203.0.113.9", trusted })).toBe("203.0.113.9");
    expect(resolveClientIp({ peer: "172.18.0.4", cfConnectingIp: "'; drop table", trusted })).toBe("172.18.0.4");
  });

  it("semua entri tepercaya (klien di jaringan privat): ambil entri paling kiri", () => {
    expect(resolveClientIp({ peer: "172.18.0.4", forwardedFor: "192.168.1.20, 10.0.0.2", trusted })).toBe("192.168.1.20");
  });

  it("IPv4 yang dipetakan ke IPv6 dari socket dinormalisasi", () => {
    expect(resolveClientIp({ peer: "::ffff:203.0.113.50", trusted })).toBe("203.0.113.50");
    expect(resolveClientIp({ peer: "::ffff:172.18.0.4", forwardedFor: "198.51.100.7", trusted })).toBe("198.51.100.7");
  });
});

describe("clientIp & requestForAuth (di dalam Hono; tes memakai API_TRUSTED_PROXIES=loopback)", () => {
  const probe = new Hono()
    .all("/probe", async (c) => {
      const forAuth = requestForAuth(c);
      return c.json({
        ip: clientIp(c),
        authXff: forAuth.headers.get("x-forwarded-for"),
        authCf: forAuth.headers.get("cf-connecting-ip"),
        authRealIp: forAuth.headers.get("x-real-ip"),
        authCustom: forAuth.headers.get("x-uji"),
        method: forAuth.method,
        body: forAuth.method === "POST" ? await forAuth.text() : null,
      });
    });
  const call = async (remote: string | null, headers: Record<string, string>, method = "GET", body?: string) =>
    (await probe.request("/probe", { method, headers, body }, remote ? peer(remote) : undefined)).json() as Promise<Record<string, unknown>>;

  it("proxy tepercaya (loopback): IP dari header, request untuk better-auth ditulis ulang", async () => {
    const r = await call("127.0.0.1", {
      "x-forwarded-for": "9.9.9.9, 198.51.100.7",
      "cf-connecting-ip": "8.8.8.8",
      "x-real-ip": "7.7.7.7",
      "x-uji": "tetap",
    });
    expect(r).toMatchObject({ ip: "198.51.100.7", authXff: "198.51.100.7", authCf: null, authRealIp: null, authCustom: "tetap" });
  });

  it("klien langsung (bukan proxy tepercaya) tidak bisa memalsukan IP lewat header", async () => {
    const r = await call("203.0.113.50", { "x-forwarded-for": "1.1.1.1", "cf-connecting-ip": "2.2.2.2" });
    expect(r).toMatchObject({ ip: "203.0.113.50", authXff: "203.0.113.50", authCf: null });
  });

  it("tanpa alamat sambungan: tidak ada IP & header palsu dibuang sama sekali", async () => {
    const r = await call(null, { "x-forwarded-for": "1.1.1.1", "cf-connecting-ip": "2.2.2.2" });
    expect(r).toMatchObject({ ip: null, authXff: null, authCf: null });
  });

  it("body POST diteruskan utuh ke better-auth", async () => {
    const r = await call("127.0.0.1", { "content-type": "application/json" }, "POST", '{"a":1}');
    expect(r).toMatchObject({ method: "POST", body: '{"a":1}' });
  });
});

describe("IP di audit log lewat API", () => {
  let owner: Client;
  beforeAll(async () => {
    owner = await loginAs("owner-ip@test.local", ["owner"]);
  });
  afterAll(() => pool.end());

  async function lastAuditIp() {
    const [row] = await db.select({ ip: auditLogs.ip }).from(auditLogs).where(eq(auditLogs.action, "settings.update")).orderBy(desc(auditLogs.id)).limit(1);
    return row?.ip ?? null;
  }
  const saveCoverage = (init: { headers?: Record<string, string>; peer?: string }) =>
    owner("/api/settings/coverage", { method: "PUT", body: { maxDistanceM: 300, maxResults: 5 }, ...init });

  it("lewat proxy tepercaya: IP klien dari X-Forwarded-For (kanan), bukan entri palsu", async () => {
    const res = await saveCoverage({ peer: "127.0.0.1", headers: { "x-forwarded-for": "9.9.9.9, 198.51.100.7", "cf-connecting-ip": "8.8.8.8" } });
    expect(res.status).toBe(200);
    expect(await lastAuditIp()).toBe("198.51.100.7");
  });

  it("langsung dari klien: header palsu diabaikan, tercatat alamat sambungan", async () => {
    const res = await saveCoverage({ peer: "203.0.113.50", headers: { "x-forwarded-for": "1.1.1.1", "cf-connecting-ip": "2.2.2.2" } });
    expect(res.status).toBe(200);
    expect(await lastAuditIp()).toBe("203.0.113.50");
  });

  it("tanpa alamat sambungan: IP kosong (tidak memercayai header)", async () => {
    const res = await saveCoverage({ headers: { "x-forwarded-for": "1.1.1.1" } });
    expect(res.status).toBe(200);
    expect(await lastAuditIp()).toBeNull();
  });

  it("login lewat /api/auth tetap bekerja dengan request yang ditulis ulang", async () => {
    const res = await app.request(
      "/api/auth/sign-in/email",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": "1.1.1.1", "cf-connecting-ip": "2.2.2.2" },
        body: JSON.stringify({ email: "owner-ip@test.local", password: "rahasia-uji-123" }),
      },
      peer("127.0.0.1"),
    );
    expect(res.status).toBe(200);
    expect((await j(res)).user.email).toBe("owner-ip@test.local");
    const bad = await app.request(
      "/api/auth/sign-in/email",
      { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email: "owner-ip@test.local", password: "salah-salah-1" }) },
      peer("127.0.0.1"),
    );
    expect(bad.status).toBe(401);
  });
});
