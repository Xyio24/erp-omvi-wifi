/** Utilitas tes bersama: semua server hanya listen di 127.0.0.1 dan selalu dibersihkan. */
import { createServer, type Socket } from "node:net";
import { afterEach } from "vitest";
import { RouterOsClient, type RouterOsConnectOptions } from "../src";
import { RouterOsSimulator, type RouterOsSimulatorOptions } from "../src/testing";

const cleanups: Array<() => Promise<void> | void> = [];

/** Daftarkan pembersihan; dijalankan terbalik (klien ditutup sebelum simulatornya). */
export function onCleanup(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

afterEach(async () => {
  for (let fn = cleanups.pop(); fn; fn = cleanups.pop()) await fn();
});

export async function startSimulator(options?: RouterOsSimulatorOptions): Promise<RouterOsSimulator> {
  const sim = await RouterOsSimulator.start(options);
  onCleanup(() => sim.close());
  return sim;
}

export async function connectTo(sim: RouterOsSimulator, overrides: Partial<RouterOsConnectOptions> = {}): Promise<RouterOsClient> {
  const client = await RouterOsClient.connect(sim.clientOptions(overrides));
  onCleanup(() => client.close());
  return client;
}

/** Tunggu sampai kondisi terpenuhi (maks. `timeoutMs`). */
export async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("waitFor: kondisi tidak terpenuhi");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Tangkap hasil promise yang diharapkan gagal tanpa memicu unhandled rejection. */
export function settle<T>(promise: Promise<T>): Promise<unknown> {
  return promise.then(
    () => new Error("seharusnya gagal"),
    (error: unknown) => error,
  );
}

/** Ambil nilai .tag dari sentence yang diterima simulator. */
export function tagOf(words: readonly string[]): string | undefined {
  return words.find((w) => w.startsWith(".tag="))?.slice(5);
}

export interface SilentServer {
  port: number;
  sockets: Socket[];
}

/** Server TCP di 127.0.0.1 yang menerima koneksi tetapi tidak pernah membalas. */
export async function startSilentServer(): Promise<SilentServer> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    socket.on("error", () => {});
    // Data dibaca lalu dibuang: soket yang di-pause tidak pernah melihat FIN dari klien.
    socket.resume();
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("alamat server tidak diketahui");
  onCleanup(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { port: address.port, sockets };
}

/** Port lokal yang (hampir pasti) tidak sedang dipakai: dibuka lalu langsung ditutup. */
export async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("alamat server tidak diketahui");
  return address.port;
}
