import { sql } from "@omvi/db";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { auth } from "./auth";
import { db } from "./db";
import { webOrigins } from "./env";
import { errorHandler } from "./lib/errors";
import { requestForAuth } from "./lib/request-ip";
import { requireAuth, sessionMiddleware } from "./middleware/auth";
import { csrfGuard } from "./middleware/csrf";
import { loginThrottle, LOGIN_BODY_MAX_BYTES } from "./middleware/login-throttle";
import { requestId } from "./middleware/request-id";
import { acsRoutes } from "./routes/acs";
import { alarmRoutes } from "./routes/alarms";
import { attachmentRoutes } from "./routes/attachments";
import { billingRoutes } from "./routes/billing";
import { cableRoutes } from "./routes/cables";
import { customerRoutes, subscriptionRoutes } from "./routes/customers";
import { subscriptionDueDateRoutes } from "./routes/subscription-due-date";
import { companyRoutes } from "./routes/company";
import { dashboardRoutes } from "./routes/dashboard";
import { hotspotRoutes } from "./routes/hotspot";
import { inboxRoutes } from "./routes/inbox";
import { inventoryRoutes } from "./routes/inventory";
import { financeRoutes } from "./routes/finance";
import { goLiveRoutes } from "./routes/go-live";
import { leadRoutes } from "./routes/leads";
import { mapRoutes } from "./routes/map";
import { messageTemplateRoutes } from "./routes/message-templates";
import { messageRoutes } from "./routes/messages";
import { oltRoutes } from "./routes/olt";
import { onuAssetRoutes } from "./routes/onu-assets";
import { networkRoutes } from "./routes/network";
import { nocRoutes } from "./routes/noc";
import { nocReportRoutes } from "./routes/noc-report";
import { packageRoutes } from "./routes/packages";
import { paymentGatewayRoutes } from "./routes/payment-gateway";
import { pppoeSharedRoutes } from "./routes/pppoe";
import { portalRoutes } from "./routes/portal";
import { customerPortalRoutes } from "./routes/customer-portal";
import { publicRoutes } from "./routes/public";
import { publicBrandRoutes } from "./routes/public-brand";
import { reportRoutes } from "./routes/reports";
import { routerRoutes } from "./routes/routers";
import { cashierRoutes, paymentRoutes } from "./routes/payments";
import { settingsRoutes } from "./routes/settings";
import { sheetImportRoutes } from "./routes/sheet-import";
import { systemRoutes } from "./routes/system";
import { ticketRoutes } from "./routes/tickets";
import { meRoutes, staffRoutes } from "./routes/staff";
import { topologyRoutes } from "./routes/topology";
import { waTargetRoutes } from "./routes/wa-targets";
import { webhookRoutes } from "./routes/webhooks";
import { whatsappRoutes } from "./routes/whatsapp";
import { workOrderRoutes } from "./routes/work-orders";
import { registerWorkOrderValidationHooks } from "./services/validation-hooks";
import type { AppEnv, AuthedEnv } from "./types";

// Sambungan antarmodul pada validasi WO (mis. WO gangguan tervalidasi menyelesaikan tiket tertautnya)
registerWorkOrderValidationHooks();

const base = new Hono<AppEnv>();

base
  // Pertama: ID permintaan + log akses (menangkap juga respons error & penolakan CORS)
  .use("*", requestId)
  .use("*", secureHeaders())
  // Respons API memuat data pelanggan/keuangan: tanpa Cache-Control eksplisit, jangan disimpan cache browser/proxy
  // (berkas lampiran dan halaman publik menetapkan Cache-Control sendiri).
  .use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("cache-control")) c.header("Cache-Control", "no-store");
  })
  .use(
    "/api/*",
    cors({
      origin: webOrigins,
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
      exposeHeaders: ["X-Request-Id"],
      maxAge: 600,
    }),
  )
  // Login: badan kecil + pembatas percobaan per akun (middleware/login-throttle.ts)
  .use(
    "/api/auth/sign-in/email",
    bodyLimit({ maxSize: LOGIN_BODY_MAX_BYTES, onError: (c) => c.json({ error: "Badan permintaan terlalu besar" }, 413) }),
    loginThrottle,
  )
  // Publik: login/logout/session (better-auth) & health check
  .on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(requestForAuth(c)))
  .get("/api/health", async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ ok: true, time: new Date().toISOString() });
  })
  // Webhook dari layanan luar (WAHA, payment gateway): tanpa sesi, diverifikasi tanda tangan/rahasia di route-nya
  .route("/api/webhooks", webhookRoutes)
  // Halaman publik (isolir & cek tagihan): tanpa sesi, data minimal, dibatasi laju (routes/public.ts)
  // Merek (nama + logo) dipasang LEBIH DULU: boleh di-cache, jadi di luar middleware no-store publicRoutes
  .route("/api/public", publicBrandRoutes)
  .route("/api/public", publicRoutes)
  // Portal pelanggan: sesi pelanggan sendiri (cookie terpisah dari staf), 404 bila dinonaktifkan (routes/portal.ts)
  .route("/api/portal", portalRoutes)
  // Semua route di bawah ini wajib login (dan, bila mengubah data, lolos pemeriksaan CSRF: middleware/csrf.ts)
  .use("/api/*", csrfGuard, sessionMiddleware, requireAuth);

const api = new Hono<AuthedEnv>()
  .route("/me", meRoutes)
  .route("/staff", staffRoutes)
  .route("/settings", settingsRoutes)
  .route("/pppoe-shared", pppoeSharedRoutes)
  .route("/packages", packageRoutes)
  .route("/topology", topologyRoutes)
  .route("/customers", customerRoutes)
  .route("/customers", customerPortalRoutes)
  .route("/subscriptions", subscriptionRoutes)
  .route("/subscriptions", subscriptionDueDateRoutes)
  .route("/company", companyRoutes)
  .route("/map", mapRoutes)
  .route("/cables", cableRoutes)
  .route("/message-templates", messageTemplateRoutes)
  .route("/attachments", attachmentRoutes)
  .route("/leads", leadRoutes)
  .route("/work-orders", workOrderRoutes)
  .route("/messages", messageRoutes)
  .route("/wa-targets", waTargetRoutes)
  .route("/whatsapp", whatsappRoutes)
  .route("/system", systemRoutes)
  .route("/go-live", goLiveRoutes)
  .route("/inventory", inventoryRoutes)
  .route("/inventory", onuAssetRoutes)
  .route("/finance", financeRoutes)
  .route("/network/routers", routerRoutes)
  .route("/network", networkRoutes)
  .route("/billing", billingRoutes)
  .route("/cashier", cashierRoutes)
  .route("/payments", paymentRoutes)
  .route("/payment-gateway", paymentGatewayRoutes)
  .route("/noc", nocRoutes)
  .route("/noc-report", nocReportRoutes)
  .route("/alarms", alarmRoutes)
  .route("/dashboard", dashboardRoutes)
  .route("/reports", reportRoutes)
  .route("/tickets", ticketRoutes)
  .route("/inbox", inboxRoutes)
  .route("/olt", oltRoutes)
  .route("/hotspot", hotspotRoutes)
  .route("/acs", acsRoutes)
  .route("/sheet-import", sheetImportRoutes);

export const app = base.route("/api", api as unknown as Hono<AppEnv>);
app.onError(errorHandler);
app.notFound((c) => c.json({ error: "Tidak ditemukan" }, 404));

/** Tipe route untuk klien RPC (hono/client) di frontend. */
export type ApiType = typeof api;
