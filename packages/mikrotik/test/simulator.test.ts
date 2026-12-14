import { connect, createServer, type Socket } from "node:net";
import { describe, expect, it } from "vitest";
import {
  encodeSentence,
  RouterOsClient,
  RouterOsProtocolError,
  RouterOsTrapError,
  SentenceDecoder,
} from "../src";
import { connectTo, onCleanup, settle, startSimulator, tagOf, waitFor } from "./helpers";

interface RawSession {
  /** Kirim satu sentence (tag otomatis) dan kumpulkan balasannya sampai !done, tanpa word .tag. */
  send(words: string[]): Promise<string[][]>;
}

/** Koneksi protokol mentah ke 127.0.0.1 untuk menguji simulator tanpa validasi klien. */
async function rawSession(port: number): Promise<RawSession> {
  const socket = connect({ host: "127.0.0.1", port });
  socket.on("error", () => {});
  onCleanup(() => {
    socket.destroy();
  });
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  const decoder = new SentenceDecoder();
  const waiting = new Map<string, { replies: string[][]; resolve: (r: string[][]) => void }>();
  socket.on("data", (chunk: Buffer) => {
    for (const words of decoder.push(chunk)) {
      const tag = tagOf(words);
      const entry = tag === undefined ? undefined : waiting.get(tag);
      if (!entry) continue;
      entry.replies.push(words.filter((w) => !w.startsWith(".tag=")));
      if (words[0] === "!done") {
        waiting.delete(tag!);
        entry.resolve(entry.replies);
      }
    }
  });
  let next = 1;
  return {
    send(words) {
      const tag = `r${next++}`;
      return new Promise((resolve) => {
        waiting.set(tag, { replies: [], resolve });
        socket.write(encodeSentence([...words, `.tag=${tag}`]));
      });
    },
  };
}

describe("simulator RouterOS", () => {
  it("hanya listen di 127.0.0.1", async () => {
    const sim = await startSimulator();
    expect(sim.host).toBe("127.0.0.1");
    expect(sim.clientOptions().host).toBe("127.0.0.1");
  });

  it("perintah sebelum login -> trap 'not logged in'", async () => {
    const sim = await startSimulator();
    const raw = await rawSession(sim.port);
    expect(await raw.send(["/ppp/secret/print"])).toEqual([["!trap", "=message=not logged in"], ["!done"]]);
    expect(await raw.send(["/login", "=name=api-uji", "=password=rahasia-uji"])).toEqual([["!done"]]);
    expect(await raw.send(["/ppp/secret/print"])).toEqual([["!done"]]);
  });

  it("menu/perintah tidak dikenal -> trap", async () => {
    const sim = await startSimulator();
    const client = await connectTo(sim);
    const unknownMenu = (await settle(client.execute({ command: "/tool/fetch" }))) as RouterOsTrapError;
    expect(unknownMenu.trapMessage).toBe("no such command prefix");
    const unknownAction = (await settle(client.execute({ command: "/ppp/active/add" }))) as RouterOsTrapError;
    expect(unknownAction.trapMessage).toBe("no such command");
    const badParam = (await settle(
      client.execute({ command: "/ppp/secret/add", attrs: { name: "PLG-001", "bukan-param": "x" } }),
    )) as RouterOsTrapError;
    expect(badParam.trapMessage).toBe("unknown parameter bukan-param");
  });

  it("query ?k=v, ?k, ?-k, ?<k=v, ?>k=v (digabung AND) dan .proplist", async () => {
    const sim = await startSimulator();
    sim.addSecret({ name: "PLG-001", comment: "Pelanggan Contoh" });
    sim.addSecret({ name: "PLG-002" });
    sim.addInterface({ name: "ether2" });
    sim.updateInterface("ether2", { "rx-byte": "5000" });
    const raw = await rawSession(sim.port);
    await raw.send(["/login", "=name=api-uji", "=password=rahasia-uji"]);
    const names = async (...words: string[]) =>
      (await raw.send(words)).filter((r) => r[0] === "!re").map((r) => r.find((w) => w.startsWith("=name="))?.slice(6));

    expect(await names("/ppp/secret/print", "?comment=Pelanggan Contoh")).toEqual(["PLG-001"]);
    expect(await names("/ppp/secret/print", "?comment")).toEqual(["PLG-001"]);
    expect(await names("/ppp/secret/print", "?-comment")).toEqual(["PLG-002"]);
    expect(await names("/interface/print", "?>rx-byte=100")).toEqual(["ether2"]);
    expect(await names("/interface/print", "?<rx-byte=100")).toEqual(["ether1"]);
    expect(await names("/interface/print", "?<rx-byte=100", "?name=ether2")).toEqual([]);
    expect(await raw.send(["/ppp/secret/print", "=.proplist=name", "?name=PLG-002"])).toEqual([["!re", "=name=PLG-002"], ["!done"]]);
  });

  it("add mengisi nilai default RouterOS", async () => {
    const sim = await startSimulator();
    const client = await connectTo(sim);
    const { done } = await client.execute({ command: "/ppp/secret/add", attrs: { name: "PLG-003" } });
    expect(sim.secret("PLG-003")).toMatchObject({ ".id": done.ret, service: "any", profile: "default", disabled: "false" });
  });

  it("/cancel tanpa tag membatalkan semua perintah yang berjalan", async () => {
    const sim = await startSimulator();
    sim.hang("/ppp/active/print");
    const client = await connectTo(sim);
    const a = settle(client.execute({ command: "/ppp/active/print" }, { timeoutMs: 0 }));
    const b = settle(client.execute({ command: "/ppp/active/print" }, { timeoutMs: 0 }));
    await waitFor(() => sim.commands("/ppp/active/print").length === 2);
    await client.execute({ command: "/cancel" });
    for (const error of await Promise.all([a, b])) {
      expect(error).toBeInstanceOf(RouterOsTrapError);
      expect((error as RouterOsTrapError).trapMessage).toBe("interrupted");
      expect((error as RouterOsTrapError).category).toBe(2);
    }
  });

  it("connectSession menolak secret nonaktif / tidak ada", async () => {
    const sim = await startSimulator();
    sim.addSecret({ name: "PLG-001", disabled: true });
    expect(() => sim.connectSession("PLG-001")).toThrow(/nonaktif/);
    expect(() => sim.connectSession("PLG-404")).toThrow(/tidak ada/);
  });

  it("autoReconnect: sesi baru setelah diputus, dengan profil terbaru", async () => {
    const sim = await startSimulator({ autoReconnect: true });
    sim.addProfile({ name: "ISOLIR" });
    sim.addSecret({ name: "PLG-001" });
    const first = sim.connectSession("PLG-001");
    const client = await connectTo(sim);
    await client.execute({ command: "/ppp/secret/set", attrs: { ".id": sim.secret("PLG-001")![".id"]!, profile: "ISOLIR" } });
    await client.execute({ command: "/ppp/active/remove", attrs: { ".id": first } });
    const sessions = sim.sessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.id).not.toBe(first);
    expect(sessions[0]?.profile).toBe("ISOLIR");
    expect(sim.items("/interface").filter((i) => i.name === "<pppoe-PLG-001>")).toHaveLength(1);
  });
});

describe("klien vs server yang melanggar protokol", () => {
  /** Server mentah: login diterima, perintah berikutnya dibalas byte kontrol 0xFF. */
  async function startBrokenServer(): Promise<number> {
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      const decoder = new SentenceDecoder();
      socket.on("data", (chunk: Buffer) => {
        for (const words of decoder.push(chunk)) {
          const tag = tagOf(words);
          if (words[0] === "/login") socket.write(encodeSentence(["!done", `.tag=${tag}`]));
          else socket.write(Buffer.from([0xff, 0x00]));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onCleanup(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("alamat tidak diketahui");
    return address.port;
  }

  it("byte kontrol dari router -> RouterOsProtocolError, koneksi diakhiri", async () => {
    const port = await startBrokenServer();
    const client = await RouterOsClient.connect({ host: "127.0.0.1", port, tls: false, username: "api-uji", password: "x" });
    onCleanup(() => client.close());
    const error = await settle(client.execute({ command: "/system/identity/print" }));
    expect(error).toBeInstanceOf(RouterOsProtocolError);
    expect(await client.closed).toBeInstanceOf(RouterOsProtocolError);
    expect(client.connected).toBe(false);
  });
});
