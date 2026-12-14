/** Informasi sistem router: resource (CPU, memori, uptime, versi) dan identity. */
import type { RouterOsExecutor } from "./command";
import { RouterOsProtocolError } from "./errors";
import { optionalText, parseDuration, parseNumber } from "./values";

export interface SystemResource {
  /** Uptime format RouterOS, mis. "1w2d3h4m5s". */
  uptime: string | null;
  uptimeSeconds: number | null;
  /** Versi RouterOS, mis. "7.16.2 (stable)". */
  version: string | null;
  /** Beban CPU dalam persen. */
  cpuLoad: number | null;
  cpuCount: number | null;
  cpuFrequencyMhz: number | null;
  cpu: string | null;
  freeMemory: number | null;
  totalMemory: number | null;
  freeHddSpace: number | null;
  totalHddSpace: number | null;
  boardName: string | null;
  architectureName: string | null;
  platform: string | null;
}

export class SystemApi {
  constructor(private readonly executor: RouterOsExecutor) {}

  async resource(): Promise<SystemResource> {
    const { records } = await this.executor.execute({ command: "/system/resource/print" });
    const r = records[0];
    if (!r) throw new RouterOsProtocolError("Router tidak mengirim data /system/resource");
    return {
      uptime: optionalText(r.uptime),
      uptimeSeconds: parseDuration(r.uptime),
      version: optionalText(r.version),
      cpuLoad: parseNumber(r["cpu-load"]),
      cpuCount: parseNumber(r["cpu-count"]),
      cpuFrequencyMhz: parseNumber(r["cpu-frequency"]),
      cpu: optionalText(r.cpu),
      freeMemory: parseNumber(r["free-memory"]),
      totalMemory: parseNumber(r["total-memory"]),
      freeHddSpace: parseNumber(r["free-hdd-space"]),
      totalHddSpace: parseNumber(r["total-hdd-space"]),
      boardName: optionalText(r["board-name"]),
      architectureName: optionalText(r["architecture-name"]),
      platform: optionalText(r.platform),
    };
  }

  /** Nama identity router (System > Identity). */
  async identity(): Promise<string> {
    const { records } = await this.executor.execute({ command: "/system/identity/print" });
    return records[0]?.name ?? "";
  }
}
