/**
 * Endpoint PUBLIK tanpa login (/api/public/*): data minimal untuk halaman isolir & "Cek tagihan".
 *
 *  - GET  /isolir        pelanggan dikenali dari IP sesi PPPoE terbaru, HANYA bila alamat pemanggil
 *                        ada di PUBLIC_ISOLIR_TRUSTED_NETS (lihat lib/isolir-peer.ts). Header X-Forwarded-For
 *                        dan sejenisnya tidak pernah dipakai di sini.
 *  - POST /cek-tagihan   { customerCode, phoneLast4 }: data yang sama bila keduanya cocok; satu pesan
 *                        error generik untuk semua kegagalan.
 *  Keduanya mengembalikan onlinePayUrl: null untuk pemanggil yang lolos resolveIsolirCaller (listener isolir
 *  :8082 dari rentang PPPoE), karena /portal tidak terjangkau dari sana.
 *  Merek (nama + logo) ada di routes/public-brand.ts, di luar middleware no-store di bawah.
 *
 * Respons tidak memuat UUID internal, alamat, NIK, atau nomor HP; nama selalu disamarkan. Semua
 * permintaan dibatasi lajunya per IP klien. Kegagalan dicatat tanpa data pribadi (lib/public-log.ts).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  adminWhatsappLink,
  DEFAULT_PAYMENT_INSTRUCTIONS,
  DEFAULT_PORTAL_SETTINGS,
  ISOLIR_SESSION_MAX_AGE_MS,
  maskCustomerName,
  normalizeCustomerCode,
  phoneLast4,
  publicBill,
  todayLocal,
  type PublicBill,
} from "@omvi/core";
import { and, desc, eq, gte, ne, sql } from "@omvi/db";
import { customers, packages, subscriptions, trafficSamples } from "@omvi/db/schema";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { parseTrustedProxies } from "../lib/client-ip";
import { ISOLIR_PEER_HEADER, parseIsolirNets, resolveIsolirCaller } from "../lib/isolir-peer";
import { logPublicFailure } from "../lib/public-log";
import { rateLimit, rateLimitStore } from "../lib/rate-limit";
import { clientIp, peerAddress } from "../lib/request-ip";
import { v } from "../lib/validate";
import { getGatewaySettingsPublic } from "../services/payment-gateway";
import type { AppEnv } from "../types";
import { getSettingOrDefault } from "./settings";

const isolirNets = parseIsolirNets(env.PUBLIC_ISOLIR_TRUSTED_NETS);
const isolirProxies = parseTrustedProxies(env.PUBLIC_ISOLIR_PROXIES);

export const CEK_TAGIHAN_ERROR = "Data tidak ditemukan. Periksa ID pelanggan dan 4 digit terakhir nomor HP Anda, atau hubungi admin.";
/** Batas laju (per IP klien). Ketat: halaman ini bisa dipakai menebak 4 digit nomor HP. */
export const PUBLIC_LIMITS = {
  isolir: { limit: 60, windowSec: 60 },
  cekTagihan: { limit: 10, windowSec: 300 },
  /** Percobaan per pasangan (ID pelanggan, IP): satu IP tidak bisa mengunci ID untuk orang lain. */
  cekTagihanPerIdIp: { limit: 10, windowSec: 3600 },
  /**
   * Percobaan per ID pelanggan dari SEMUA IP, supaya tebakan terdistribusi tetap tertahan. Lebih longgar
   * daripada per pasangan: mengunci ID bagi pelanggan sah butuh banyak IP berbeda (kompromi yang diterima:
   * paling buruk halaman ini menolak sementara satu ID, tanpa kebocoran data; pelanggan bisa hubungi admin).
   * Percobaan yang berhasil dikembalikan, jadi pelanggan sah tidak menghabiskan jatahnya sendiri.
   */
  cekTagihanPerId: { limit: 30, windowSec: 3600 },
} as const;

const cekTagihanBody = z.object({
  customerCode: z.string().trim().min(1, "ID pelanggan wajib diisi").max(40),
  phoneLast4: z.string().trim().regex(/^\d{4}$/, "Isi 4 digit terakhir nomor HP"),
});

interface ServiceRow {
  status: string;
  isFasum: boolean;
  nextDueDate: string | null;
  packageName: string;
  packagePrice: number;
}

const serviceColumns = {
  status: subscriptions.status,
  isFasum: subscriptions.isFasum,
  nextDueDate: subscriptions.nextDueDate,
  packageName: packages.name,
  packagePrice: packages.price,
};

const toBill = (row: ServiceRow, today: string): PublicBill =>
  publicBill({ ...row, today });

/**
 * Alamat pelanggan isolir bila permintaan datang lewat listener isolir dari rentang PPPoE, selain itu null.
 * Hanya alamat soket / header Caddy yang dinilai (lib/isolir-peer.ts), tidak pernah X-Forwarded-For.
 */
function isolirCallerOf(c: Context): string | null {
  return resolveIsolirCaller({
    peer: peerAddress(c),
    peerHeader: c.req.header(ISOLIR_PEER_HEADER),
    proxies: isolirProxies,
    nets: isolirNets,
  });
}

/** `isolirCaller` terisi = pelanggan sedang di halaman isolir (:8082): "Bayar online" disembunyikan (D18). */
async function publicContext(customerCode: string | null, isolirCaller: string | null) {
  const company = await getSettingOrDefault("company", { name: "OMVI NET", bankInfo: "", phone: "", adminWhatsapp: "" });
  const payment = await getSettingOrDefault("payment_instructions", { ...DEFAULT_PAYMENT_INSTRUCTIONS });
  return {
    company: { name: company.name, phone: company.phone || null },
    payment,
    whatsappUrl: adminWhatsappLink(company.adminWhatsapp, customerCode, company.name),
    // Listener isolir hanya melayani /isolir, /cek-tagihan dan /api/public/*; /portal di sana dialihkan balik
    // ke /isolir, jadi tombolnya mati. Pelanggan isolir membayar lewat cara bayar di halaman ini.
    onlinePayUrl: isolirCaller ? null : await onlinePayUrl(),
  };
}

/**
 * Tautan "Bayar online" (QRIS / virtual account): checkout yang sama dengan portal pelanggan, jadi hanya
 * muncul bila portal aktif DAN payment gateway siap. Selain itu null: halaman cukup menampilkan cara bayar.
 */
async function onlinePayUrl(): Promise<string | null> {
  const portal = await getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS);
  if (!portal.enabled) return null;
  const gateway = await getGatewaySettingsPublic();
  return gateway.enabled && gateway.channels.length > 0 ? "/portal" : null;
}

/** Pelanggan dari sesi PPPoE terbaru dengan IP ini (sampel poller), atau null. */
async function findByIsolirIp(ip: string) {
  const since = new Date(Date.now() - ISOLIR_SESSION_MAX_AGE_MS);
  const [hit] = await db
    .select({ subscriptionId: trafficSamples.subscriptionId })
    .from(trafficSamples)
    .where(and(eq(trafficSamples.ipAddress, ip), eq(trafficSamples.online, true), gte(trafficSamples.time, since)))
    .orderBy(desc(trafficSamples.time))
    .limit(1);
  if (!hit) return null;
  // IP bisa berpindah ke pelanggan lain: sampel terbaru layanan itu harus masih online dengan IP yang sama
  const [latest] = await db
    .select({ ip: trafficSamples.ipAddress, online: trafficSamples.online })
    .from(trafficSamples)
    .where(eq(trafficSamples.subscriptionId, hit.subscriptionId))
    .orderBy(desc(trafficSamples.time))
    .limit(1);
  if (!latest?.online || latest.ip !== ip) return null;
  const [row] = await db
    .select({ code: customers.code, name: customers.name, ...serviceColumns })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(and(eq(subscriptions.id, hit.subscriptionId), ne(subscriptions.status, "terminated")));
  return row ?? null;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();
const sameDigits = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

export const publicRoutes = new Hono<AppEnv>()
  .use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
  })

  .get("/isolir", rateLimit({ name: "isolir", ...PUBLIC_LIMITS.isolir }), async (c) => {
    const caller = isolirCallerOf(c);
    const found = caller ? await findByIsolirIp(caller) : null;
    const ctx = await publicContext(found?.code ?? null, caller);
    const today = todayLocal();
    return c.json({
      ...ctx,
      recognized: found !== null,
      customer: found ? { name: maskCustomerName(found.name), code: found.code } : null,
      services: found ? [toBill(found, today)] : [],
      today,
    });
  })

  .post(
    "/cek-tagihan",
    rateLimit({ name: "cek-tagihan", ...PUBLIC_LIMITS.cekTagihan }),
    bodyLimit({ maxSize: 2048, onError: (c) => c.json({ error: "Badan permintaan terlalu besar" }, 413) }),
    v("json", cekTagihanBody),
    async (c) => {
      const { customerCode, phoneLast4: given } = c.req.valid("json");
      const code = normalizeCustomerCode(customerCode);
      const idHash = sha256(code).toString("hex").slice(0, 32);
      const idKey = `cek-tagihan-id:${idHash}`;
      const idIpKey = `cek-tagihan-id-ip:${idHash}:${clientIp(c) ?? "tak-dikenal"}`;

      // Jatah dipesan lebih dulu dengan hit() (atomik): permintaan paralel tidak bisa lolos dari batas.
      // Terlalu banyak percobaan untuk ID ini (per IP atau dari semua IP): tahan, jawaban sama dengan gagal biasa.
      const store = rateLimitStore();
      const [perIdIp, perId] = await Promise.all([
        store.hit(idIpKey, PUBLIC_LIMITS.cekTagihanPerIdIp.windowSec),
        store.hit(idKey, PUBLIC_LIMITS.cekTagihanPerId.windowSec),
      ]);
      if (perIdIp.count > PUBLIC_LIMITS.cekTagihanPerIdIp.limit || perId.count > PUBLIC_LIMITS.cekTagihanPerId.limit) {
        logPublicFailure("cek_tagihan", "dibatasi_per_id");
        return c.json({ error: CEK_TAGIHAN_ERROR }, 404);
      }

      const [customer] = await db
        .select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone })
        .from(customers)
        .where(sql`upper(${customers.code}) = ${code}`);
      // Pembanding selalu dijalankan (pelanggan tidak ada = bandingkan dengan nilai acak) supaya waktu
      // respons tidak membocorkan apakah ID pelanggan ada
      const expected = (customer ? phoneLast4(customer.phone) : null) ?? randomBytes(4).toString("hex");
      const digitsMatch = sameDigits(given, expected);

      const services = customer && digitsMatch
        ? await db
            .select(serviceColumns)
            .from(subscriptions)
            .innerJoin(packages, eq(packages.id, subscriptions.packageId))
            .where(and(eq(subscriptions.customerId, customer.id), ne(subscriptions.status, "terminated")))
            .orderBy(subscriptions.createdAt)
        : [];

      if (!customer || !digitsMatch || !services.length) {
        logPublicFailure("cek_tagihan", "tidak_cocok");
        return c.json({ error: CEK_TAGIHAN_ERROR }, 404);
      }

      // Berhasil: kembalikan jatah yang dipesan
      await Promise.all([store.undo(idIpKey), store.undo(idKey)]);
      const ctx = await publicContext(customer.code, isolirCallerOf(c));
      const today = todayLocal();
      return c.json({
        ...ctx,
        customer: { name: maskCustomerName(customer.name), code: customer.code },
        services: services.map((s) => toBill(s, today)),
        today,
      });
    },
  );

