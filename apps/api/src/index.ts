import { serve } from "@hono/node-server";
import { app } from "./app";
import { pool } from "./db";
import { env } from "./env";
import { closeNocValkey } from "./lib/noc-status";

const server = serve({ fetch: app.fetch, port: env.API_PORT, hostname: env.API_HOST }, (info) => {
  console.log(`OMVI API berjalan di http://${info.address}:${info.port} (${env.NODE_ENV})`);
});

let closing = false;
function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} diterima, menutup server...`);
  server.close(() => {
    closeNocValkey();
    void pool.end().then(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
