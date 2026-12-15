import type { ActiveGatewayProvider } from "@omvi/core";
import { createMidtransAdapter } from "./midtrans";
import { simulatorAdapter } from "./simulator";
import type { FetchLike, GatewayAdapter } from "./types";
import { createXenditAdapter } from "./xendit";

export * from "./types";
export { MIDTRANS_BASE_URL, createMidtransAdapter, midtransStatus } from "./midtrans";
export { XENDIT_BASE_URL, XENDIT_QR_API_VERSION, XENDIT_TOKEN_HEADER, createXenditAdapter } from "./xendit";
export { SIMULATOR_SIGNATURE_HEADER, buildSimulatorWebhook, signSimulatorWebhook, simulatorAdapter, type SimulatorEventInput } from "./simulator";
export { safeEqual, sha256Hex } from "./util";

/** Adapter untuk provider. `fetchImpl` hanya untuk tes; bawaan memakai fetch global. */
export function getGatewayAdapter(provider: ActiveGatewayProvider, fetchImpl?: FetchLike): GatewayAdapter {
  switch (provider) {
    case "simulator":
      return simulatorAdapter;
    case "midtrans":
      return createMidtransAdapter(fetchImpl);
    case "xendit":
      return createXenditAdapter(fetchImpl);
  }
}
