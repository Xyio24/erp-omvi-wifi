/**
 * Helper server-side untuk spec: menjalankan kode API/worker NYATA di proses tsx terpisah (bukan lewat HTTP) untuk hal
 * yang tidak punya tombol di UI atau butuh kendali waktu. Dipanggil lewat helper() di support.ts; mencetak satu baris JSON.
 *
 *   gateway-webhook  {externalId, amount, eventId?, status?}  -> {body, signature}  webhook simulator bertanda tangan HMAC
 *   alarm-scenario   {customerIds}                             -> hasil siklus mesin alarm dengan jam terkendali
 */
import { applyServerEnv, loadRunState } from "./env";

const [command, rawArgs] = process.argv.slice(2);
const args = rawArgs ? (JSON.parse(rawArgs) as Record<string, any>) : {};
const state = loadRunState();
applyServerEnv(state);

const handlers: Record<string, () => Promise<unknown>> = {
  async "gateway-webhook"() {
    const { buildSimulatorWebhook } = await import("@omvi/payment-gateway");
    const { ensureSimulatorSecret } = await import("../../api/src/services/payment-gateway");
    const secret = await ensureSimulatorSecret(args.environment ?? "sandbox");
    return buildSimulatorWebhook(
      {
        eventId: String(args.eventId),
        externalId: String(args.externalId),
        status: args.status ?? "paid",
        amount: typeof args.amount === "number" ? args.amount : null,
        paidAt: new Date(),
      },
      secret,
    );
  },

  async "alarm-scenario"() {
    const { runAlarmScenario } = await import("./scenarios/alarms");
    return runAlarmScenario(args as Parameters<typeof runAlarmScenario>[0]);
  },
};

const handler = command ? handlers[command] : undefined;
if (!handler) {
  console.error(`Perintah helper tidak dikenal: ${command}`);
  process.exit(2);
}
try {
  const result = await handler();
  console.log(JSON.stringify(result ?? null));
  process.exit(0);
} catch (e) {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
}
