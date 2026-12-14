/**
 * Pembaca router MikroTik (RouterOS API, HANYA perintah print): sesi PPPoE aktif, counter byte
 * interface dinamis "<pppoe-USERNAME>", dan /system/resource untuk snapshot kesehatan.
 */
import { pppoeUsernameFromInterface, type NocDeviceHealth } from "@omvi/core";
import { MikrotikApi, parseNumber, RouterOsClient, type RouterOsConnectOptions } from "@omvi/mikrotik";
import type { RouterTarget } from "./devices";

export interface RouterSession {
  username: string;
  /** .id sesi di /ppp/active (berganti setiap dial ulang). */
  sessionId: string;
  address: string | null;
  uptimeSeconds: number | null;
}

export interface RouterReading {
  /** Waktu baca counter (epoch ms). */
  at: number;
  sessions: RouterSession[];
  /** username -> counter byte interface "<pppoe-username>" (dari sisi router). */
  counters: Map<string, { rxBytes: number; txBytes: number }>;
  health: NocDeviceHealth;
}

export interface RouterReadOptions {
  connectTimeoutMs: number;
  commandTimeoutMs: number;
  now?: () => number;
}

export type RouterReader = (target: RouterTarget, options: RouterReadOptions) => Promise<RouterReading>;

const COUNTER_PROPS = ["name", "rx-byte", "tx-byte"] as const;

/** Baca satu router lewat koneksi live (read-only). Gagal koneksi/perintah -> dilempar. */
export const readRouter: RouterReader = async (target, options) => {
  const now = options.now ?? Date.now;
  const connection: RouterOsConnectOptions = {
    ...target.connection,
    connectTimeoutMs: options.connectTimeoutMs,
    commandTimeoutMs: options.commandTimeoutMs,
  };
  const client = await RouterOsClient.connect(connection);
  try {
    const api = new MikrotikApi(client);
    const resource = await api.system.resource();
    const active = await api.pppActive.list();
    // Hanya interface PPPoE server (dinamis) dengan kolom counter: jauh lebih ringan dari /interface/print penuh
    const { records } = await client.execute({ command: "/interface/print", where: { type: "pppoe-in" }, proplist: COUNTER_PROPS });
    const at = now();

    const counters = new Map<string, { rxBytes: number; txBytes: number }>();
    for (const r of records) {
      const username = pppoeUsernameFromInterface(r.name ?? "");
      const rxBytes = parseNumber(r["rx-byte"]);
      const txBytes = parseNumber(r["tx-byte"]);
      if (username === null || rxBytes === null || txBytes === null) continue;
      counters.set(username, { rxBytes, txBytes });
    }

    return {
      at,
      sessions: active
        .filter((s) => s.name !== "")
        .map((s) => ({ username: s.name, sessionId: s.id, address: s.address, uptimeSeconds: s.uptimeSeconds })),
      counters,
      health: {
        at: new Date(at).toISOString(),
        uptimeSeconds: resource.uptimeSeconds === null ? null : Math.floor(resource.uptimeSeconds),
        description: null,
        version: resource.version,
        cpuLoad: resource.cpuLoad,
        freeMemory: resource.freeMemory,
        totalMemory: resource.totalMemory,
        boardName: resource.boardName,
      },
    };
  } finally {
    await client.close();
  }
};

/** Bacaan satu pelanggan (traffic live on-demand). */
export interface RouterUserReading {
  /** Waktu baca counter (epoch ms). */
  at: number;
  /** .id sesi di /ppp/active. */
  sessionId: string;
  address: string | null;
  /** Counter byte interface "<pppoe-username>" dari sisi router; null bila interface tidak ditemukan. */
  counter: { rxBytes: number; txBytes: number } | null;
}

/** Hasil: null = pelanggan tidak punya sesi aktif di router ini. Gagal koneksi/perintah -> dilempar. */
export type RouterUserReader = (target: RouterTarget, username: string, options: RouterReadOptions) => Promise<RouterUserReading | null>;

/**
 * Baca SATU pelanggan (hanya perintah print dengan filter nama): sesi aktif dan counter interface
 * "<pppoe-USERNAME>". Jauh lebih ringan daripada readRouter(), dipakai grafik traffic live.
 */
export const readRouterUser: RouterUserReader = async (target, username, options) => {
  const now = options.now ?? Date.now;
  const client = await RouterOsClient.connect({
    ...target.connection,
    connectTimeoutMs: options.connectTimeoutMs,
    commandTimeoutMs: options.commandTimeoutMs,
  });
  try {
    const api = new MikrotikApi(client);
    const [session] = await api.pppActive.findByName(username);
    if (!session) return null;
    const { records } = await client.execute({
      command: "/interface/print",
      where: { name: `<pppoe-${username}>` },
      proplist: COUNTER_PROPS,
    });
    const at = now();
    const rec = records.find((r) => pppoeUsernameFromInterface(r.name ?? "") === username);
    const rxBytes = rec ? parseNumber(rec["rx-byte"]) : null;
    const txBytes = rec ? parseNumber(rec["tx-byte"]) : null;
    return {
      at,
      sessionId: session.id,
      address: session.address,
      counter: rxBytes !== null && txBytes !== null ? { rxBytes, txBytes } : null,
    };
  } finally {
    await client.close();
  }
};
