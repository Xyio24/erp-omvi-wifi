import { serve } from "@hono/node-server";
import { app } from "./app";
import { pool } from "./db";
import { env } from "./env";
import { startHostWatcher } from "./services/host-notify";
import { closeBillingJobTransport } from "./services/billing-jobs";
import { closeNocReportTransport } from "./services/noc-report-jobs";
import { closeNetworkJobTransport } from "./services/network-actions";
import { closeHotspotJobTransport } from "./services/hotspot-queue";
import { closeOltJobTransport } from "./services/olt-actions";
import { closeNocValkey } from "./lib/noc-status";

const server = serve({ fetch: app.fetch, port: env.API_PORT, hostname: env.API_HOST }, (info) => {
  console.log(`OMVI API berjalan di http://${info.address}:${info.port} (${env.NODE_ENV})`);
});

// Pemberitahuan reboot setelah update kernel ke grup NOC (hanya bila folder status host dipasang)
const stopHostWatcher = env.HOST_STATUS_DIR ? startHostWatcher() : null;

let closing = false;
function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} diterima, menutup server...`);
  stopHostWatcher?.();
  server.close(() => {
    closeNocValkey();
    void Promise.all([closeNetworkJobTransport(), closeBillingJobTransport(), closeNocReportTransport(), closeOltJobTransport(), closeHotspotJobTransport()])
      .catch(() => {})
      .then(() => pool.end())
      .then(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
