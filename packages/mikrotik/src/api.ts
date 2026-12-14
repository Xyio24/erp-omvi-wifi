/** API bertipe tingkat atas di atas executor apa pun (klien live atau dry-run). */
import { RouterOsClient, type RouterOsConnectOptions } from "./client";
import type { RouterOsExecutor } from "./command";
import { HotspotUserApi } from "./hotspot";
import { InterfaceApi } from "./interfaces";
import { isolatePppUser, restorePppUser, type ProfileChangeResult } from "./isolation";
import { PppActiveApi, PppProfileApi, PppSecretApi } from "./ppp";
import { SystemApi } from "./system";

export class MikrotikApi {
  readonly pppSecret: PppSecretApi;
  readonly pppActive: PppActiveApi;
  readonly pppProfile: PppProfileApi;
  readonly interfaces: InterfaceApi;
  readonly system: SystemApi;
  readonly hotspotUser: HotspotUserApi;

  constructor(readonly executor: RouterOsExecutor) {
    this.pppSecret = new PppSecretApi(executor);
    this.pppActive = new PppActiveApi(executor);
    this.pppProfile = new PppProfileApi(executor);
    this.interfaces = new InterfaceApi(executor);
    this.system = new SystemApi(executor);
    this.hotspotUser = new HotspotUserApi(executor);
  }

  /** true bila berjalan di atas DryRunExecutor (tidak ada perubahan di router). */
  get dryRun(): boolean {
    return this.executor.mode === "dry_run";
  }

  /** Isolir pelanggan: set profil isolir lalu putus sesi aktif. Tidak pernah melempar error. */
  isolate(username: string, isolateProfile: string): Promise<ProfileChangeResult> {
    return isolatePppUser(this, username, isolateProfile);
  }

  /** Buka isolir: kembalikan profil paket lalu putus sesi aktif. Tidak pernah melempar error. */
  restore(username: string, profile: string): Promise<ProfileChangeResult> {
    return restorePppUser(this, username, profile);
  }
}

/** Buka koneksi live, jalankan `fn`, lalu tutup koneksi (juga saat `fn` gagal). */
export async function withRouterOs<T>(options: RouterOsConnectOptions, fn: (api: MikrotikApi) => Promise<T>): Promise<T> {
  const client = await RouterOsClient.connect(options);
  try {
    return await fn(new MikrotikApi(client));
  } finally {
    await client.close();
  }
}
