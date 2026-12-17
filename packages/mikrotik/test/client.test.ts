import { describe, expect, it } from "vitest";
import {
  DEFAULT_API_PORT,
  DEFAULT_API_SSL_PORT,
  decodeLength,
  encodeSentence,
  MikrotikApi,
  normalizeFingerprint,
  RouterOsArgumentError,
  RouterOsAuthError,
  RouterOsClient,
  RouterOsConnectionError,
  RouterOsDisconnectedError,
  RouterOsError,
  RouterOsFatalError,
  RouterOsTimeoutError,
  RouterOsTlsError,
  RouterOsTrapError,
} from "../src";
import { createTestCertificate, SIMULATOR_DEFAULT_USER } from "../src/testing";
import { fragmentPlan } from "../src/testing/simulator";
import {
  connectTo,
  delay,
  settle,
  startSilentServer,
  startSimulator,
  tagOf,
  unusedPort,
  waitFor,
} from "./helpers";

describe("login", () => {
  it("metode RouterOS >= 6.43: /login =name= =password= dengan .tag", async () => {
    const sim = await startSimulator();
    const client = await connectTo(sim);
    expect(client.connected).toBe(true);
    expect(client.secure).toBe(false);

    const [login] = sim.commands("/login");
    expect(login?.slice(0, 3)).toEqual([
      "/login",
      `=name=${SIMULATOR_DEFAULT_USER.name}`,
      `=password=${SIMULATOR_DEFAULT_USER.password}`,
    ]);
    expect(tagOf(login ?? [])).toBeDefined();

    const { records } = await client.execute({ command: "/system/identity/print" });
    expect(records).toEqual([{ name: "MikroTik" }]);
  });

  it("password salah -> RouterOsAuthError (invalid_credentials) dan koneksi ditutup", async () => {
    const sim = await startSimulator();
    const error = await settle(RouterOsClient.connect(sim.clientOptions({ password: "sandi-salah-uji" })));
    expect(error).toBeInstanceOf(RouterOsAuthError);
    const auth = error as RouterOsAuthError;
    expect(auth.code).toBe("auth_failed");
    expect(auth.reason).toBe("invalid_credentials");
    expect(auth.message).toContain("invalid user name or password");
    // Password tidak pernah masuk ke pesan error.
    expect(auth.message).not.toContain("sandi-salah-uji");
    await waitFor(() => sim.connectionCount === 0);
  });

  it("username tidak dikenal juga ditolak", async () => {
    const sim = await startSimulator();
    const error = await settle(RouterOsClient.connect(sim.clientOptions({ username: "bukan-admin" })));
    expect(error).toBeInstanceOf(RouterOsAuthError);
  });

  it("router lama (challenge MD5 sebelum 6.43) ditolak dengan alasan legacy_login", async () => {
    const sim = await startSimulator({ legacyLogin: true });
    const error = await settle(RouterOsClient.connect(sim.clientOptions()));
    expect(error).toBeInstanceOf(RouterOsAuthError);
    expect((error as RouterOsAuthError).reason).toBe("legacy_login");
  });

  it("argumen koneksi tidak valid ditolak sebelum membuka soket", async () => {
    const sim = await startSimulator();
    const bad = [
      sim.clientOptions({ host: "" }),
      sim.clientOptions({ host: "127.0.0.1 evil" }),
      sim.clientOptions({ port: 70_000 }),
      sim.clientOptions({ username: "" }),
      sim.clientOptions({ username: "api\n?name=x" }),
      sim.clientOptions({ password: "a\u0000b" }),
      sim.clientOptions({ tls: { fingerprint256: "abc" } }),
      sim.clientOptions({ commandTimeoutMs: -1 }),
    ];
    for (const options of bad) {
      expect(await settle(RouterOsClient.connect(options))).toBeInstanceOf(RouterOsArgumentError);
    }
    expect(sim.received).toHaveLength(0);
  });
});

describe("perintah & balasan", () => {
  it("!trap -> RouterOsTrapError berisi pesan router; koneksi tetap bisa dipakai", async () => {
    const sim = await startSimulator();
    sim.addSecret({ name: "PLG-001" });
    const client = await connectTo(sim);

    const error = await settle(client.execute({ command: "/ppp/secret/add", attrs: { name: "PLG-001", password: "x" } }));
    expect(error).toBeInstanceOf(RouterOsTrapError);
    const trap = error as RouterOsTrapError;
    expect(trap.code).toBe("trap");
    expect(trap.command).toBe("/ppp/secret/add");
    expect(trap.trapMessage).toBe("failure: secret with the same name already exists");
    expect(trap.message).toContain("/ppp/secret/add");

    sim.failNext("/ppp/secret/print", "simulated failure", 4);
    const withCategory = (await settle(client.execute({ command: "/ppp/secret/print" }))) as RouterOsTrapError;
    expect(withCategory.category).toBe(4);
    expect(withCategory.trapMessage).toBe("simulated failure");

    expect(client.connected).toBe(true);
    const { records } = await client.execute({ command: "/ppp/secret/print" });
    expect(records.map((r) => r.name)).toEqual(["PLG-001"]);
  });

  it("perintah add mengembalikan .id lewat =ret= pada !done", async () => {
    const sim = await startSimulator();
    const client = await connectTo(sim);
    const { done } = await client.execute({ command: "/ppp/secret/add", attrs: { name: "PLG-002", password: "x" } });
    expect(done.ret).toMatch(/^\*[0-9A-F]+$/);
    expect(sim.secret("PLG-002")?.[".id"]).toBe(done.ret);
  });

  it("!empty (RouterOS >= 7.18) dianggap hasil kosong", async () => {
    const sim = await startSimulator({ emptyReplies: true });
    const client = await connectTo(sim);
    const result = await client.execute({ command: "/ppp/secret/print", where: { name: "TIDAK-ADA" } });
    expect(result.records).toEqual([]);
  });

  it("balasan terpotong per 1-3 byte (prefix, word, dan karakter UTF-8 terbelah)", async () => {
    const sim = await startSimulator({ fragmentReplies: true });
    const comment = `${"x".repeat(0x4000)} Pelanggan Contoh ☕ é`;
    sim.addSecret({ name: "PLG-003", comment });
    const client = await connectTo(sim);
    const { records } = await client.execute({ command: "/ppp/secret/print", where: { name: "PLG-003" } });
    expect(records).toHaveLength(1);
    expect(records[0]?.comment).toBe(comment);
  });

  it("rencana pemotongan: jumlah byte tetap, prefix panjang & karakter UTF-8 terbelah, isi seragam tidak dipotong per byte", () => {
    const comment = `${"x".repeat(0x4000)} Pelanggan Contoh ☕ é`;
    const bytes = encodeSentence(["!re", "=name=PLG-003", `=comment=${comment}`]);
    const plan = fragmentPlan(bytes);
    expect(plan.reduce((a, b) => a + b, 0)).toBe(bytes.length);
    expect(plan.every((n) => n >= 1)).toBe(true);
    // Batas potongan (offset kumulatif)
    const cuts = new Set<number>();
    plan.reduce((acc, n) => (cuts.add(acc + n), acc + n), 0);
    // Prefix 3 byte milik word komentar (panjang 0x4000+) terbelah: ada batas potongan di dalamnya
    let offset = 0;
    const prefixStarts: Array<{ start: number; size: number; length: number }> = [];
    while (offset < bytes.length) {
      const p = decodeLength(bytes, offset)!;
      prefixStarts.push({ start: offset, size: p.size, length: p.length });
      offset += p.size + p.length;
    }
    const long = prefixStarts.find((p) => p.length > 0x4000)!;
    expect(long.size).toBe(3);
    expect(cuts.has(long.start + 1) || cuts.has(long.start + 2)).toBe(true);
    // Karakter UTF-8 multibyte (☕ = 3 byte) terbelah
    const coffee = Buffer.from("☕");
    const at = Buffer.from(bytes).indexOf(coffee);
    expect(cuts.has(at + 1) || cuts.has(at + 2)).toBe(true);
    // Isi seragam 16 KB tidak menjadi ribuan tulisan
    expect(plan.length).toBeLessThan(200);
  });

  it("filter ?name= berisi spasi, '=', '?' dan koma tetap satu word (tanpa injeksi)", async () => {
    const sim = await startSimulator();
    sim.addSecret({ name: "PLG-004" });
    sim.addSecret({ name: "PLG-005" });
    const client = await connectTo(sim);
    const payload = "PLG-004 ?name=PLG-005 =disabled=yes,PLG-005";
    const { records } = await client.execute({ command: "/ppp/secret/print", where: { name: payload } });
    expect(records).toEqual([]);
    const sent = sim.commands("/ppp/secret/print").at(-1) ?? [];
    expect(sent.filter((w) => w.startsWith("?"))).toEqual([`?name=${payload}`]);
    expect(sent.some((w) => w.startsWith("=disabled"))).toBe(false);
  });
});

describe("multiplexing .tag", () => {
  it("balasan yang datang tidak berurutan dicocokkan lewat tag", async () => {
    const sim = await startSimulator();
    sim.addSecret({ name: "PLG-010" });
    sim.setLatency("/ppp/secret/print", 150);
    const client = await connectTo(sim);

    const order: string[] = [];
    const slow = client.execute({ command: "/ppp/secret/print" }).then((r) => {
      order.push("secret");
      return r;
    });
    const fast = client.execute({ command: "/system/identity/print" }).then((r) => {
      order.push("identity");
      return r;
    });
    const [secrets, identity] = await Promise.all([slow, fast]);

    expect(order).toEqual(["identity", "secret"]);
    expect(secrets.records.map((r) => r.name)).toEqual(["PLG-010"]);
    expect(identity.records).toEqual([{ name: "MikroTik" }]);
    // Satu koneksi, tag berbeda.
    expect(sim.connectionCount).toBe(1);
    const tags = [...sim.commands("/ppp/secret/print"), ...sim.commands("/system/identity/print")].map(tagOf);
    expect(new Set(tags).size).toBe(2);
  });

  it("puluhan perintah bersamaan di satu koneksi (balasan terpotong) semuanya benar", async () => {
    const sim = await startSimulator({ fragmentReplies: true });
    const names = Array.from({ length: 25 }, (_, i) => `PLG-${String(100 + i)}`);
    for (const name of names) sim.addSecret({ name, comment: `Pelanggan Contoh ${name}` });
    const client = await connectTo(sim);
    const api = new MikrotikApi(client);

    const results = await Promise.all(names.map((name) => api.pppSecret.get(name)));
    expect(results.map((s) => s?.name)).toEqual(names);
    expect(results.map((s) => s?.comment)).toEqual(names.map((n) => `Pelanggan Contoh ${n}`));
    expect(sim.connectionCount).toBe(1);
  });
});

describe("batas waktu", () => {
  it("perintah yang menggantung -> RouterOsTimeoutError; /cancel dikirim; koneksi tetap dipakai", async () => {
    const sim = await startSimulator();
    sim.hang("/ppp/active/print");
    const client = await connectTo(sim);

    const started = Date.now();
    const error = await settle(client.execute({ command: "/ppp/active/print" }, { timeoutMs: 100 }));
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(error).toBeInstanceOf(RouterOsTimeoutError);
    expect((error as RouterOsTimeoutError).phase).toBe("command");
    expect((error as RouterOsTimeoutError).timeoutMs).toBe(100);
    expect((error as RouterOsTimeoutError).code).toBe("timeout");

    const hungTag = tagOf(sim.commands("/ppp/active/print")[0] ?? []);
    await waitFor(() => sim.commands("/cancel").length === 1);
    expect(sim.commands("/cancel")[0]).toContain(`=tag=${hungTag}`);

    // Balasan susulan (!trap interrupted) untuk tag lama dibuang; perintah baru tetap jalan.
    sim.clearFaults();
    expect(client.connected).toBe(true);
    const { records } = await client.execute({ command: "/system/identity/print" });
    expect(records[0]?.name).toBe("MikroTik");
  });

  it("commandTimeoutMs dari opsi koneksi berlaku untuk semua perintah", async () => {
    const sim = await startSimulator();
    sim.setLatency("/ppp/secret/print", 400);
    const client = await connectTo(sim, { commandTimeoutMs: 80 });
    expect(await settle(client.execute({ command: "/ppp/secret/print" }))).toBeInstanceOf(RouterOsTimeoutError);
    // Batas khusus per perintah mengalahkan bawaan.
    const result = await client.execute({ command: "/ppp/secret/print" }, { timeoutMs: 2_000 });
    expect(result.records).toEqual([]);
  });

  it("server yang tidak pernah membalas login -> RouterOsTimeoutError fase connect", async () => {
    const silent = await startSilentServer();
    const error = await settle(
      RouterOsClient.connect({
        host: "127.0.0.1",
        port: silent.port,
        tls: false,
        username: "api-uji",
        password: "rahasia-uji",
        connectTimeoutMs: 150,
      }),
    );
    expect(error).toBeInstanceOf(RouterOsTimeoutError);
    expect((error as RouterOsTimeoutError).phase).toBe("connect");
    // Soket dibuang oleh klien.
    await waitFor(() => silent.sockets.length === 1 && silent.sockets.every((s) => s.closed));
  });

  it("handshake TLS yang tidak pernah selesai juga dibatasi connectTimeoutMs", async () => {
    const silent = await startSilentServer();
    const error = await settle(
      RouterOsClient.connect({
        host: "127.0.0.1",
        port: silent.port,
        tls: { fingerprint256: createTestCertificate().fingerprint256 },
        username: "api-uji",
        password: "rahasia-uji",
        connectTimeoutMs: 150,
      }),
    );
    expect(error).toBeInstanceOf(RouterOsTimeoutError);
    expect((error as RouterOsTimeoutError).phase).toBe("connect");
  });
});

describe("koneksi terputus & penutupan", () => {
  it("port tertutup -> RouterOsConnectionError", async () => {
    const port = await unusedPort();
    const error = await settle(
      RouterOsClient.connect({ host: "127.0.0.1", port, tls: false, username: "api-uji", password: "x", connectTimeoutMs: 2_000 }),
    );
    expect(error).toBeInstanceOf(RouterOsConnectionError);
    expect((error as RouterOsConnectionError).message).toContain(`127.0.0.1:${port}`);
  });

  it("port bawaan: 8729 untuk TLS, 8728 tanpa TLS", async () => {
    expect(DEFAULT_API_SSL_PORT).toBe(8729);
    expect(DEFAULT_API_PORT).toBe(8728);
    // Hanya ke 127.0.0.1: pesan error menyebut port yang dipakai.
    const tlsError = await settle(
      RouterOsClient.connect({ host: "127.0.0.1", username: "api-uji", password: "x", connectTimeoutMs: 500 }),
    );
    expect((tlsError as Error).message).toContain("127.0.0.1:8729");
    const plainError = await settle(
      RouterOsClient.connect({ host: "127.0.0.1", tls: false, username: "api-uji", password: "x", connectTimeoutMs: 500 }),
    );
    expect((plainError as Error).message).toContain("127.0.0.1:8728");
  });

  it("koneksi putus mendadak -> perintah yang menunggu ditolak RouterOsDisconnectedError", async () => {
    const sim = await startSimulator();
    sim.hang("/ppp/active/print");
    const client = await connectTo(sim);

    const pending = settle(client.execute({ command: "/ppp/active/print" }));
    await waitFor(() => sim.commands("/ppp/active/print").length === 1);
    sim.dropConnections();

    const error = await pending;
    expect(error).toBeInstanceOf(RouterOsDisconnectedError);
    expect((error as RouterOsDisconnectedError).code).toBe("disconnected");
    expect(await client.closed).toBeInstanceOf(RouterOsDisconnectedError);
    expect(client.connected).toBe(false);
    expect(await settle(client.execute({ command: "/system/identity/print" }))).toBeInstanceOf(RouterOsDisconnectedError);
  });

  it("!fatal dari router (mis. reboot) -> RouterOsFatalError dengan alasan router", async () => {
    const sim = await startSimulator();
    sim.hang("/ppp/secret/print");
    const client = await connectTo(sim);
    const pending = settle(client.execute({ command: "/ppp/secret/print" }));
    await waitFor(() => sim.commands("/ppp/secret/print").length === 1);

    sim.sendFatal("router is rebooting");
    const error = await pending;
    expect(error).toBeInstanceOf(RouterOsFatalError);
    expect(error).toBeInstanceOf(RouterOsDisconnectedError);
    expect((error as RouterOsFatalError).code).toBe("fatal");
    expect((error as RouterOsFatalError).routerMessage).toBe("router is rebooting");
    expect(await client.closed).toBeInstanceOf(RouterOsFatalError);
  });

  it("close() rapi: /quit dikirim, perintah menunggu ditolak, aman dipanggil berulang", async () => {
    const sim = await startSimulator();
    sim.hang("/ppp/active/print");
    const client = await RouterOsClient.connect(sim.clientOptions());
    const pending = settle(client.execute({ command: "/ppp/active/print" }));
    await waitFor(() => sim.commands("/ppp/active/print").length === 1);

    await client.close();
    expect(await pending).toBeInstanceOf(RouterOsDisconnectedError);
    expect(sim.commands("/quit")).toHaveLength(1);
    expect(await client.closed).toBeUndefined();
    expect(client.connected).toBe(false);
    await client.close();
    await waitFor(() => sim.connectionCount === 0);

    const after = await settle(client.execute({ command: "/system/identity/print" }));
    expect(after).toBeInstanceOf(RouterOsDisconnectedError);
    expect((after as Error).message).toContain("ditutup");
  });

  it("close() setelah koneksi putus tidak menggantung", async () => {
    const sim = await startSimulator();
    const client = await RouterOsClient.connect(sim.clientOptions());
    sim.dropConnections();
    await client.closed;
    await client.close();
    expect(client.connected).toBe(false);
  });
});

describe("TLS (api-ssl)", () => {
  it("sertifikat self-signed diterima HANYA dengan pin sidik jari SHA-256 yang cocok", async () => {
    const cert = createTestCertificate();
    const sim = await startSimulator({ tls: cert });
    expect(sim.fingerprint256).toBe(cert.fingerprint256);

    const client = await connectTo(sim);
    expect(client.secure).toBe(true);
    expect((await client.execute({ command: "/system/identity/print" })).records[0]?.name).toBe("MikroTik");

    // Format sidik jari fleksibel: huruf kecil, tanpa ":".
    const relaxed = await connectTo(sim, { tls: { fingerprint256: cert.fingerprint256.replace(/:/g, "").toLowerCase() } });
    expect(relaxed.connected).toBe(true);
  });

  it("pin tidak cocok -> RouterOsTlsError dan login TIDAK pernah dikirim", async () => {
    const sim = await startSimulator({ tls: createTestCertificate() });
    const other = createTestCertificate();
    const error = await settle(RouterOsClient.connect(sim.clientOptions({ tls: { fingerprint256: other.fingerprint256 } })));
    expect(error).toBeInstanceOf(RouterOsTlsError);
    expect((error as RouterOsTlsError).code).toBe("tls_failed");
    await delay(50);
    expect(sim.commands("/login")).toHaveLength(0);
  });

  it("self-signed tanpa pin ditolak (verifikasi tidak pernah dimatikan)", async () => {
    const sim = await startSimulator({ tls: createTestCertificate() });
    for (const tls of [true, {}] as const) {
      const error = await settle(RouterOsClient.connect(sim.clientOptions({ tls })));
      expect(error).toBeInstanceOf(RouterOsTlsError);
      expect((error as Error).message).toContain("sidik jari");
    }
    await delay(50);
    expect(sim.commands("/login")).toHaveLength(0);
  });

  it("verifikasi normal dengan CA sendiri: lolos bila nama cocok, gagal bila tidak", async () => {
    const cert = createTestCertificate();
    const sim = await startSimulator({ tls: cert });
    const client = await connectTo(sim, { tls: { ca: cert.cert } });
    expect(client.secure).toBe(true);

    const mismatch = await settle(
      RouterOsClient.connect(sim.clientOptions({ tls: { ca: cert.cert, servername: "router.contoh.invalid" } })),
    );
    expect(mismatch).toBeInstanceOf(RouterOsTlsError);
  });

  it("klien TLS ke port tanpa TLS gagal dengan error bertipe, bukan menggantung", async () => {
    const sim = await startSimulator();
    const fingerprint256 = createTestCertificate().fingerprint256;
    const error = await settle(RouterOsClient.connect(sim.clientOptions({ tls: { fingerprint256 }, connectTimeoutMs: 300 })));
    // Server tanpa TLS bisa langsung memutus ClientHello (tls_failed) atau menunggu data (timeout):
    // keduanya berakhir dengan error bertipe dalam batas waktu koneksi.
    expect(error).toBeInstanceOf(RouterOsError);
    expect(["tls_failed", "timeout"]).toContain((error as RouterOsError).code);
    expect(sim.commands("/login")).toHaveLength(0);
  });

  it("normalizeFingerprint", () => {
    const hex = "AB".repeat(32);
    expect(normalizeFingerprint(hex.match(/../g)!.join(":").toLowerCase())).toBe(hex);
    for (const bad of ["", "AB:CD", "ZZ".repeat(32), "AB".repeat(33)]) {
      expect(() => normalizeFingerprint(bad)).toThrow(RouterOsArgumentError);
    }
  });
});
