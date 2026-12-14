/**
 * Baca status perangkat NOC dari Valkey (ditulis apps/poller, kunci lihat nocKeys di @omvi/core).
 * Koneksi dibuat malas saat pertama dibutuhkan. Valkey yang mati/lambat tidak boleh membuat
 * halaman NOC gagal: setiap baca dibatasi waktunya dan hasilnya ditandai `available: false`.
 */
import {
  nocKeys,
  type NocDeviceHealth,
  type NocDeviceKind,
  type NocPollerHeartbeat,
  type NocPollStatus,
} from "@omvi/core";
import { Redis } from "ioredis";
import { env } from "../env";

const READ_TIMEOUT_MS = 1500;

let client: Redis | undefined;

export function valkey(): Redis {
  if (!client) {
    client = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2000 });
    // Error koneksi ditangani per permintaan (timeout); jangan sampai menjadi "unhandled error"
    client.on("error", () => {});
  }
  return client;
}

let subscriber: Redis | undefined;

/** Koneksi khusus mode subscribe (pub/sub traffic live); dibuat malas, tidak dipakai untuk perintah lain. */
export function valkeySubscriber(): Redis {
  if (!subscriber) {
    subscriber = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: null, connectTimeout: 2000 });
    subscriber.on("error", () => {});
  }
  return subscriber;
}

/** Tutup koneksi Valkey (shutdown API & tes). */
export function closeNocValkey(): void {
  client?.disconnect();
  client = undefined;
  subscriber?.disconnect();
  subscriber = undefined;
}

function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Valkey tidak membalas")), READ_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface DeviceRef {
  kind: NocDeviceKind;
  id: string;
}

export interface NocLiveStatus {
  /** false bila Valkey tidak bisa dibaca (status perangkat tidak diketahui). */
  available: boolean;
  poller: NocPollerHeartbeat | null;
  devices: Map<string, { status: NocPollStatus | null; health: NocDeviceHealth | null }>;
}

export const deviceKey = (d: DeviceRef) => `${d.kind}:${d.id}`;

export async function readNocLiveStatus(devices: readonly DeviceRef[]): Promise<NocLiveStatus> {
  const keys = nocKeys(env.NOC_KEY_PREFIX);
  const result: NocLiveStatus = { available: false, poller: null, devices: new Map() };
  const names = [keys.poller, ...devices.flatMap((d) => [keys.status(d.kind, d.id), keys.health(d.kind, d.id)])];
  try {
    const values = await withTimeout(valkey().mget(...names));
    result.available = true;
    result.poller = parseJson<NocPollerHeartbeat>(values[0]);
    devices.forEach((d, i) => {
      result.devices.set(deviceKey(d), {
        status: parseJson<NocPollStatus>(values[1 + i * 2]),
        health: parseJson<NocDeviceHealth>(values[2 + i * 2]),
      });
    });
  } catch {
    // Valkey mati: status perangkat tidak diketahui, data lain di halaman NOC tetap tampil
  }
  return result;
}
