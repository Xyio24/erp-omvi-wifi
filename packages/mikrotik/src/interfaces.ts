/** Interface: statistik counter dan traffic sesaat (monitor-traffic once) untuk NOC. */
import type { RouterOsExecutor, RouterOsRecord } from "./command";
import { RouterOsArgumentError, RouterOsProtocolError } from "./errors";
import { optionalText, parseBool, parseNumber, requireText } from "./values";

export interface InterfaceStats {
  id: string;
  name: string;
  type: string | null;
  running: boolean;
  disabled: boolean;
  comment: string | null;
  rxBytes: number | null;
  txBytes: number | null;
  rxPackets: number | null;
  txPackets: number | null;
  rxErrors: number | null;
  txErrors: number | null;
  rxDrops: number | null;
  txDrops: number | null;
}

/** Laju traffic sesaat. rx = masuk ke router dari interface itu. */
export interface TrafficSample {
  name: string;
  rxBps: number;
  txBps: number;
  rxPps: number;
  txPps: number;
}

const INTERFACE_PROPS = [
  ".id",
  "name",
  "type",
  "running",
  "disabled",
  "comment",
  "rx-byte",
  "tx-byte",
  "rx-packet",
  "tx-packet",
  "rx-error",
  "tx-error",
  "rx-drop",
  "tx-drop",
] as const;

/** Nama interface dinamis PPPoE server untuk sebuah username, mis. "<pppoe-PLG001>". */
export function pppoeInterfaceName(username: string): string {
  return `<pppoe-${requireText(username, "Username PPPoE")}>`;
}

function toStats(r: RouterOsRecord): InterfaceStats {
  return {
    id: r[".id"] ?? "",
    name: r.name ?? "",
    type: optionalText(r.type),
    running: parseBool(r.running),
    disabled: parseBool(r.disabled),
    comment: optionalText(r.comment),
    rxBytes: parseNumber(r["rx-byte"]),
    txBytes: parseNumber(r["tx-byte"]),
    rxPackets: parseNumber(r["rx-packet"]),
    txPackets: parseNumber(r["tx-packet"]),
    rxErrors: parseNumber(r["rx-error"]),
    txErrors: parseNumber(r["tx-error"]),
    rxDrops: parseNumber(r["rx-drop"]),
    txDrops: parseNumber(r["tx-drop"]),
  };
}

export class InterfaceApi {
  constructor(private readonly executor: RouterOsExecutor) {}

  async list(): Promise<InterfaceStats[]> {
    const { records } = await this.executor.execute({ command: "/interface/print", proplist: INTERFACE_PROPS });
    return records.map(toStats);
  }

  /** Counter satu interface, atau null bila tidak ada. */
  async stats(name: string): Promise<InterfaceStats | null> {
    requireText(name, "Nama interface");
    const { records } = await this.executor.execute({
      command: "/interface/print",
      where: { name },
      proplist: INTERFACE_PROPS,
    });
    const match = records.find((r) => r.name === name);
    return match ? toStats(match) : null;
  }

  /** Laju rx/tx (bit & paket per detik) saat ini: `/interface/monitor-traffic =once=`. */
  async monitorTrafficOnce(name: string): Promise<TrafficSample> {
    requireText(name, "Nama interface");
    // Koma membuat RouterOS memantau beberapa interface sekaligus: tolak supaya hasilnya tidak ambigu.
    if (name.includes(",")) throw new RouterOsArgumentError("Nama interface tidak boleh mengandung koma");
    const { records } = await this.executor.execute({
      command: "/interface/monitor-traffic",
      attrs: { interface: name, once: "" },
    });
    const r = records.find((x) => x.name === name) ?? (records.length === 1 ? records[0] : undefined);
    if (!r) throw new RouterOsProtocolError(`Router tidak mengirim data traffic untuk interface ${name}`);
    return {
      name,
      rxBps: parseNumber(r["rx-bits-per-second"]) ?? 0,
      txBps: parseNumber(r["tx-bits-per-second"]) ?? 0,
      rxPps: parseNumber(r["rx-packets-per-second"]) ?? 0,
      txPps: parseNumber(r["tx-packets-per-second"]) ?? 0,
    };
  }
}
