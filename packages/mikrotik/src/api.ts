/** API bertipe tingkat atas di atas executor apa pun (klien live atau dry-run). */
import { RouterOsClient, type RouterOsConnectOptions } from "./client";
import {
  formatCommand,
  isReadOnlyCommand,
  redactCommand,
  type ExecuteOptions,
  type RouterOsCommand,
  type RouterOsExecutor,
  type RouterOsResult,
} from "./command";
import { DryRunExecutor } from "./dry-run";
import { RouterOsArgumentError } from "./errors";
import { GuardedExecutor, type WriteRateLimiter } from "./safety";
import { HotspotUserApi } from "./hotspot";
import { InterfaceApi } from "./interfaces";
import { isolatePppUser, restorePppUser, type ProfileChangeResult } from "./isolation";
import { PppActiveApi, PppProfileApi, PppSecretApi } from "./ppp";
import { SystemApi } from "./system";

export class MikrotikApi {
  /** Executor yang sudah dibungkus lapisan pengaman tulis (safety.ts); semua API di bawah memakainya. */
  readonly executor: RouterOsExecutor;
  readonly pppSecret: PppSecretApi;
  readonly pppActive: PppActiveApi;
  readonly pppProfile: PppProfileApi;
  readonly interfaces: InterfaceApi;
  readonly system: SystemApi;
  readonly hotspotUser: HotspotUserApi;

  constructor(executor: RouterOsExecutor, options: { rateLimiter?: WriteRateLimiter } = {}) {
    // Perintah tulis di luar daftar putih ditolak di sini, apa pun executor-nya (live, dry-run, tes)
    this.executor = executor instanceof GuardedExecutor ? executor : new GuardedExecutor(executor, options);
    executor = this.executor;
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
  return withClient(options, (client) => fn(new MikrotikApi(client)));
}

async function withClient<T>(options: RouterOsConnectOptions, fn: (client: RouterOsClient) => Promise<T>): Promise<T> {
  const client = await RouterOsClient.connect(options);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

/**
 * Meneruskan semua perintah ke executor lain sambil mencatat perintah TULIS (password disamarkan)
 * sebelum dikirim, untuk audit log "perintah yang dikirim ke router". Perintah yang gagal ikut tercatat.
 */
export class WriteRecorder implements RouterOsExecutor {
  readonly #inner: RouterOsExecutor;
  readonly #writes: string[] = [];

  constructor(inner: RouterOsExecutor) {
    this.#inner = inner;
  }

  get mode(): RouterOsExecutor["mode"] {
    return this.#inner.mode;
  }

  /** Baris perintah tulis yang sudah dikirim (urut). */
  get writes(): readonly string[] {
    return this.#writes;
  }

  execute(command: RouterOsCommand, options?: ExecuteOptions): Promise<RouterOsResult> {
    if (!isReadOnlyCommand(command)) this.#writes.push(formatCommand(redactCommand(command)));
    return this.#inner.execute(command, options);
  }
}

/** "dry_run" (bawaan): perintah tulis hanya dicatat. "live": perintah benar-benar dikirim ke router. */
export type MikrotikMode = "dry_run" | "live";

export interface MikrotikRunOptions {
  /** Default "dry_run". "live" hanya boleh dipakai setelah pemilik mengaktifkan mode live. */
  mode?: MikrotikMode;
  /**
   * Khusus dry-run: buka koneksi untuk MEMBACA keadaan router asli agar pratinjau akurat
   * (perintah tulis tetap hanya dicatat). Default false: tidak ada koneksi sama sekali.
   */
  readFromRouter?: boolean;
  /** Batas laju tulis per router (mode live); gunakan satu instance per router. */
  rateLimiter?: WriteRateLimiter;
}

export interface MikrotikRunResult<T> {
  mode: MikrotikMode;
  result: T;
  /** Perintah tulis (password disamarkan): yang AKAN dikirim (dry-run) atau yang SUDAH dikirim (live). */
  writes: string[];
}

/**
 * Titik masuk untuk aksi perangkat: dry-run kecuali `mode: "live"` diminta secara eksplisit.
 * Dry-run tanpa `readFromRouter` tidak membuka koneksi apa pun.
 *
 *   const { result, writes } = await runMikrotik(conn, { mode }, (api) => api.isolate(user, "ISOLIR"));
 *
 * Bila `fn` melempar error, error diteruskan apa adanya (isolate/restore tidak pernah melempar);
 * pakai WriteRecorder langsung bila catatan perintah parsial dibutuhkan.
 */
export async function runMikrotik<T>(
  connection: RouterOsConnectOptions,
  options: MikrotikRunOptions,
  fn: (api: MikrotikApi) => Promise<T>,
): Promise<MikrotikRunResult<T>> {
  const mode = options.mode ?? "dry_run";
  if (mode === "dry_run") {
    if (!options.readFromRouter) {
      const dry = new DryRunExecutor();
      return { mode, result: await fn(new MikrotikApi(dry)), writes: dry.preview() };
    }
    return withClient(connection, async (client) => {
      const dry = new DryRunExecutor({ reads: client });
      return { mode, result: await fn(new MikrotikApi(dry)), writes: dry.preview() };
    });
  }
  if (mode !== "live") throw new RouterOsArgumentError(`Mode MikroTik tidak dikenal: ${String(mode)}`);
  return withClient(connection, async (client) => {
    const recorder = new WriteRecorder(client);
    const api = new MikrotikApi(recorder, options.rateLimiter ? { rateLimiter: options.rateLimiter } : {});
    return { mode, result: await fn(api), writes: [...recorder.writes] };
  });
}
