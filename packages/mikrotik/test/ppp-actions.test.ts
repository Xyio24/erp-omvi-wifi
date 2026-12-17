import { describe, expect, it } from "vitest";
import {
  describeChanges,
  DRY_RUN_ID_PREFIX,
  DryRunExecutor,
  isTransientRouterError,
  MikrotikApi,
  runMikrotik,
  runPppAction,
  type PppActionInput,
  type RouterOsCommand,
  type RouterOsExecutor,
} from "../src";
import type { RouterOsSimulator } from "../src/testing";
import { connectTo, startSimulator } from "./helpers";

async function setup() {
  const sim = await startSimulator();
  sim.addProfile({ name: "PAKET-10M", rateLimit: "10M/10M" });
  sim.addProfile({ name: "PAKET-20M", rateLimit: "20M/20M" });
  sim.addProfile({ name: "ISOLIR", rateLimit: "512k/512k" });
  // PLG-001 sudah dikelola ERP (bertanda), PLG-LAMA hasil migrasi (tanpa penanda)
  sim.addSecret({ name: "PLG-001", password: "sandi-lama", profile: "PAKET-10M", comment: "omvi:PLG-001" });
  sim.addSecret({ name: "PLG-LAMA", password: "sandi-lama", profile: "PAKET-10M", comment: "Pelanggan Contoh" });
  sim.addSecret({ name: "PLG-LAIN", password: "sandi-lama", profile: "PAKET-10M", comment: "omvi:PLG-999" });
  const client = await connectTo(sim, { commandTimeoutMs: 15_000 }) // longgar: batas pendek memutus perintah sehat saat mesin sibuk;
  return { sim, client, api: new MikrotikApi(client) };
}

/** Perintah tulis yang diterima simulator (tanpa login/print/quit). */
function writes(sim: RouterOsSimulator): string[] {
  return sim
    .commands()
    .map((w) => w[0] ?? "")
    .filter((path) => !path.endsWith("/print") && path !== "/login" && path !== "/quit");
}

const base = (extra: Partial<PppActionInput> = {}): PppActionInput => ({ username: "PLG-001", customerCode: "PLG-001", ...extra });

describe("sinkron secret", () => {
  it("secret belum ada -> dibuat, bertanda omvi:<kode>, service pppoe, dibaca ulang", async () => {
    const { sim, api } = await setup();
    const result = await runPppAction(api, "sync_secret", base({ username: "PLG-002", customerCode: "PLG-002", password: "sandi-baru", profile: "PAKET-20M" }));
    expect(result).toMatchObject({ status: "ok", created: true, verified: true, dryRun: false });
    expect(result.detail).toBe("Secret 'PLG-002' dibuat dengan profil 'PAKET-20M', bertanda 'omvi:PLG-002'.");
    expect(result.changes.map((c) => c.field)).toEqual(["profile", "disabled", "comment", "password"]);
    expect(JSON.stringify(result)).not.toContain("sandi-baru");
    expect(sim.secret("PLG-002")).toMatchObject({ password: "sandi-baru", profile: "PAKET-20M", service: "pppoe", comment: "omvi:PLG-002", disabled: "false" });
  });

  it("ganti paket: hanya profil yang ditulis, password router tidak ditimpa, sesi diputus", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await runPppAction(api, "sync_secret", base({ password: "sandi-erp", profile: "PAKET-20M" }));
    expect(result).toMatchObject({ status: "ok", sessionsRemoved: 1, verified: true, created: false });
    expect(result.changes).toEqual([{ field: "profile", before: "PAKET-10M", after: "PAKET-20M" }]);
    expect(result.detail).toContain("profil 'PAKET-10M' -> 'PAKET-20M'");
    expect(sim.secret("PLG-001")).toMatchObject({ profile: "PAKET-20M", password: "sandi-lama", comment: "omvi:PLG-001" });
    expect(sim.sessions()).toHaveLength(0);
    // Satu perintah set saja, hanya berisi .id + profile
    const set = sim.commands("/ppp/secret/set");
    expect(set).toHaveLength(1);
    expect(set[0]!.filter((w) => w.startsWith("="))).toEqual([expect.stringMatching(/^=\.id=\*/), "=profile=PAKET-20M"]);
  });

  it("sudah sesuai: tidak ada perintah tulis sama sekali", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await runPppAction(api, "sync_secret", base({ profile: "PAKET-10M", password: "sandi-erp" }));
    expect(result).toMatchObject({ status: "ok", sessionsRemoved: 0, changes: [], verified: false });
    expect(result.detail).toBe("Secret 'PLG-001' sudah sesuai dengan ERP.");
    expect(writes(sim)).toEqual([]);
    expect(sim.sessions()).toHaveLength(1);
  });

  it("updatePassword: password ERP ditulis tetapi sesi TIDAK diputus", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await runPppAction(api, "sync_secret", base({ profile: "PAKET-10M", password: "sandi-baru", updatePassword: true }));
    expect(result).toMatchObject({ status: "ok", sessionsRemoved: 0 });
    expect(result.changes).toEqual([{ field: "password", before: null, after: "***" }]);
    expect(sim.secret("PLG-001")?.password).toBe("sandi-baru");
    expect(sim.sessions()).toHaveLength(1);
    expect(writes(sim)).toEqual(["/ppp/secret/set"]);
  });

  it("secret baru tanpa password -> missing_password tanpa perintah tulis", async () => {
    const { sim, api } = await setup();
    const result = await runPppAction(api, "sync_secret", base({ username: "PLG-003", customerCode: "PLG-003", password: null, profile: "PAKET-10M" }));
    expect(result).toMatchObject({ status: "failed", errorCode: "missing_password" });
    expect(writes(sim)).toEqual([]);
  });

  it("layanan ditangguhkan: secret dinonaktifkan & sesi diputus", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const result = await runPppAction(api, "sync_secret", base({ profile: "PAKET-10M", disabled: true }));
    expect(result).toMatchObject({ status: "ok", sessionsRemoved: 1, verified: true });
    expect(result.detail).toContain("status aktif -> nonaktif");
    expect(sim.secret("PLG-001")?.disabled).toBe("true");
  });

  it("secret lama tanpa penanda TIDAK diubah (harus diadopsi dulu)", async () => {
    const { sim, api } = await setup();
    const result = await runPppAction(api, "sync_secret", base({ username: "PLG-LAMA", customerCode: "PLG-LAMA", profile: "PAKET-20M", password: "x-uji", updatePassword: true }));
    expect(result).toMatchObject({ status: "failed", errorCode: "not_managed" });
    expect(result.detail).toContain("belum dikelola ERP");
    expect(isTransientRouterError(result.errorCode)).toBe(false);
    expect(writes(sim)).toEqual([]);
    expect(sim.secret("PLG-LAMA")).toMatchObject({ profile: "PAKET-10M", password: "sandi-lama", comment: "Pelanggan Contoh" });
  });

  it("secret bertanda milik pelanggan lain ditolak", async () => {
    const { sim, api } = await setup();
    const result = await runPppAction(api, "sync_secret", base({ username: "PLG-LAIN", customerCode: "PLG-005", profile: "PAKET-20M", password: "x-uji" }));
    expect(result).toMatchObject({ status: "failed", errorCode: "owned_by_other" });
    expect(writes(sim)).toEqual([]);
  });

  it("nama ganda di router -> berhenti, tidak ada yang diubah", async () => {
    const { sim, api } = await setup();
    sim.addSecret({ name: "PLG-001", password: "ganda", profile: "PAKET-10M", comment: "omvi:PLG-001", allowDuplicate: true });
    for (const kind of ["sync_secret", "isolate", "restore", "disable_secret", "adopt_secret"] as const) {
      const result = await runPppAction(api, kind, base({ profile: "ISOLIR", password: "x-uji" }));
      expect(result, kind).toMatchObject({ status: "failed", errorCode: "duplicate_secret" });
      expect(result.detail).toContain("Ada 2 secret bernama 'PLG-001'");
    }
    expect(writes(sim)).toEqual([]);
  });

  it("hasil tulis tidak cocok saat dibaca ulang -> verification_failed", async () => {
    const { sim, client } = await setup();
    // Router "menelan" perintah set tanpa mengubah apa pun
    const swallowing: RouterOsExecutor = {
      mode: "live",
      execute: async (cmd: RouterOsCommand, options) => (cmd.command === "/ppp/secret/set" ? { records: [], done: {} } : client.execute(cmd, options)),
    };
    const result = await runPppAction(new MikrotikApi(swallowing), "isolate", base({ profile: "ISOLIR" }));
    expect(result).toMatchObject({ status: "failed", errorCode: "verification_failed", verified: false });
    expect(result.detail).toContain("profil 'PAKET-10M' (seharusnya 'ISOLIR')");
    expect(result.changes).toEqual([{ field: "profile", before: "PAKET-10M", after: "ISOLIR" }]);
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
  });

  it("koneksi putus -> failed dengan errorCode yang bisa dicoba ulang", async () => {
    const { sim, client, api } = await setup();
    sim.dropConnections();
    await client.closed;
    const result = await runPppAction(api, "sync_secret", base({ password: "x-uji", profile: "PAKET-10M" }));
    expect(result).toMatchObject({ status: "failed", errorCode: "disconnected" });
    expect(isTransientRouterError(result.errorCode)).toBe(true);
  });

  it("input tidak lengkap ditolak sebelum menyentuh router", async () => {
    const { sim, api } = await setup();
    expect(await runPppAction(api, "sync_secret", { username: "PLG-001", profile: "PAKET-10M", password: "x" })).toMatchObject({ errorCode: "invalid_argument" });
    expect(await runPppAction(api, "isolate", { username: "PLG-001", customerCode: "PLG-001" })).toMatchObject({ errorCode: "invalid_argument" });
    expect(await runPppAction(api, "disable_secret", { username: " ", customerCode: "PLG-001" })).toMatchObject({ errorCode: "invalid_argument" });
    expect(writes(sim)).toEqual([]);
  });
});

describe("isolir & buka isolir", () => {
  it("isolir: profil ISOLIR + sesi diputus + dibaca ulang; buka isolir mengembalikan", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const isolate = await runPppAction(api, "isolate", base({ profile: "ISOLIR" }));
    expect(isolate).toMatchObject({ kind: "isolate", status: "ok", sessionsRemoved: 1, verified: true });
    expect(isolate.changes).toEqual([{ field: "profile", before: "PAKET-10M", after: "ISOLIR" }]);
    expect(sim.secret("PLG-001")?.profile).toBe("ISOLIR");
    expect(sim.secret("PLG-001")?.comment).toBe("omvi:PLG-001");

    const restore = await runPppAction(api, "restore", base({ profile: "PAKET-10M" }));
    expect(restore).toMatchObject({ kind: "restore", status: "ok", verified: true });
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
  });

  it("idempoten: diulang tanpa perubahan tidak menulis secret (sesi tetap diputus)", async () => {
    const { sim, api } = await setup();
    await runPppAction(api, "isolate", base({ profile: "ISOLIR" }));
    sim.connectSession("PLG-001");
    const again = await runPppAction(api, "isolate", base({ profile: "ISOLIR" }));
    expect(again).toMatchObject({ status: "ok", changes: [], sessionsRemoved: 1 });
    expect(again.detail).toContain("sudah sesuai");
    expect(sim.commands("/ppp/secret/set")).toHaveLength(1);
  });

  it("secret tanpa penanda atau milik pelanggan lain tidak disentuh", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-LAMA");
    const lama = await runPppAction(api, "isolate", base({ username: "PLG-LAMA", customerCode: "PLG-LAMA", profile: "ISOLIR" }));
    expect(lama).toMatchObject({ status: "failed", errorCode: "not_managed" });
    const lain = await runPppAction(api, "restore", base({ username: "PLG-LAIN", customerCode: "PLG-005", profile: "PAKET-10M" }));
    expect(lain).toMatchObject({ status: "failed", errorCode: "owned_by_other" });
    expect(writes(sim)).toEqual([]);
    expect(sim.sessions()).toHaveLength(1);
  });

  it("secret tidak ada -> not_found", async () => {
    const { api } = await setup();
    expect(await runPppAction(api, "isolate", base({ username: "PLG-404", customerCode: "PLG-404", profile: "ISOLIR" }))).toMatchObject({ status: "not_found" });
  });
});

describe("nonaktifkan secret & putus sesi", () => {
  it("nonaktifkan + putus sesi; kedua kali tetap aman (idempoten); secret tidak dihapus", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    const first = await runPppAction(api, "disable_secret", base());
    expect(first).toMatchObject({ status: "ok", sessionsRemoved: 1, verified: true });
    expect(first.changes).toEqual([{ field: "disabled", before: "false", after: "true" }]);
    expect(sim.secret("PLG-001")?.disabled).toBe("true");
    const again = await runPppAction(api, "disable_secret", base());
    expect(again).toMatchObject({ status: "ok", changes: [], sessionsRemoved: 0 });
    expect(again.detail).toContain("sudah sesuai");
    expect(sim.commands("/ppp/secret/remove")).toHaveLength(0);
    expect(sim.secret("PLG-001")).toBeTruthy();
  });

  it("secret tanpa penanda tidak dinonaktifkan", async () => {
    const { sim, api } = await setup();
    const result = await runPppAction(api, "disable_secret", base({ username: "PLG-LAMA", customerCode: "PLG-LAMA" }));
    expect(result).toMatchObject({ status: "failed", errorCode: "not_managed" });
    expect(sim.secret("PLG-LAMA")?.disabled).toBe("false");
  });

  it("putus sesi aktif saja; secret tidak berubah", async () => {
    const { sim, api } = await setup();
    sim.connectSession("PLG-001");
    expect(await runPppAction(api, "kick_session", { username: "PLG-001" })).toMatchObject({ status: "ok", sessionsRemoved: 1 });
    expect(sim.secret("PLG-001")?.profile).toBe("PAKET-10M");
    expect((await runPppAction(api, "kick_session", { username: "PLG-001" })).detail).toBe("Tidak ada sesi aktif 'PLG-001' di router.");
    expect(writes(sim)).toEqual(["/ppp/active/remove"]);
  });
});

describe("adopsi secret lama", () => {
  it("hanya menambahkan penanda di awal komentar; profil & password tidak berubah", async () => {
    const { sim, api } = await setup();
    const result = await runPppAction(api, "adopt_secret", base({ username: "PLG-LAMA", customerCode: "PLG-LAMA" }));
    expect(result).toMatchObject({ status: "ok", verified: true });
    expect(result.changes).toEqual([{ field: "comment", before: "Pelanggan Contoh", after: "omvi:PLG-LAMA Pelanggan Contoh" }]);
    expect(sim.secret("PLG-LAMA")).toMatchObject({ comment: "omvi:PLG-LAMA Pelanggan Contoh", profile: "PAKET-10M", password: "sandi-lama", disabled: "false" });
    const set = sim.commands("/ppp/secret/set");
    expect(set[0]!.filter((w) => w.startsWith("=")).map((w) => w.split("=")[1])).toEqual([".id", "comment"]);
    // Sesudah diadopsi, aksi lain boleh
    expect(await runPppAction(api, "isolate", base({ username: "PLG-LAMA", customerCode: "PLG-LAMA", profile: "ISOLIR" }))).toMatchObject({ status: "ok" });
    expect(sim.secret("PLG-LAMA")?.comment).toBe("omvi:PLG-LAMA Pelanggan Contoh");
  });

  it("sudah dikelola pelanggan yang sama: tidak ada perubahan; milik pelanggan lain: ditolak", async () => {
    const { sim, api } = await setup();
    expect(await runPppAction(api, "adopt_secret", base())).toMatchObject({ status: "ok", changes: [] });
    expect(await runPppAction(api, "adopt_secret", base({ username: "PLG-LAIN", customerCode: "PLG-005" }))).toMatchObject({ status: "failed", errorCode: "owned_by_other" });
    expect(writes(sim)).toEqual([]);
  });

  it("secret tidak ada -> not_found", async () => {
    const { api } = await setup();
    expect(await runPppAction(api, "adopt_secret", base({ username: "PLG-404", customerCode: "PLG-404" }))).toMatchObject({ status: "not_found" });
  });
});

describe("dry-run", () => {
  it("tanpa data router: pratinjau 'add' bertanda, password disamarkan", async () => {
    const dry = new DryRunExecutor();
    const result = await runPppAction(new MikrotikApi(dry), "sync_secret", base({ username: "PLG-009", customerCode: "PLG-009", password: "sandi-rahasia-uji", profile: "PAKET-10M" }));
    expect(result).toMatchObject({ status: "ok", dryRun: true, created: true, verified: false });
    expect(result.detail.startsWith("Simulasi (dry-run): ")).toBe(true);
    expect(dry.preview()).toEqual(["/ppp/secret/add =name=PLG-009 =password=*** =service=pppoe =profile=PAKET-10M =comment=omvi:PLG-009"]);
    expect(JSON.stringify(dry.recorded)).not.toContain("sandi-rahasia-uji");
  });

  it("tanpa data router: isolir menganggap secret ada & milik ERP", async () => {
    const dry = new DryRunExecutor();
    const result = await runPppAction(new MikrotikApi(dry), "isolate", base({ profile: "ISOLIR" }));
    expect(result).toMatchObject({ status: "ok", dryRun: true, sessionsRemoved: 1 });
    expect(dry.preview()).toEqual([`/ppp/secret/set =.id=${DRY_RUN_ID_PREFIX}1 =profile=ISOLIR`, `/ppp/active/remove =.id=${DRY_RUN_ID_PREFIX}2`]);
  });

  it("membaca router: pratinjau sesuai keadaan sebenarnya, router tidak berubah sama sekali", async () => {
    const { sim } = await setup();
    sim.connectSession("PLG-001");
    const { writes: preview, result } = await runMikrotik(sim.clientOptions(), { mode: "dry_run", readFromRouter: true }, (api) =>
      runPppAction(api, "sync_secret", base({ password: "sandi-baru", profile: "PAKET-20M", updatePassword: true })),
    );
    expect(result).toMatchObject({ status: "ok", dryRun: true, verified: false });
    expect(result.changes.map((c) => c.field)).toEqual(["profile", "password"]);
    expect(preview[0]).toMatch(/^\/ppp\/secret\/set =\.id=\*[0-9A-F]+ =password=\*\*\* =profile=PAKET-20M$/);
    expect(preview[1]).toMatch(/^\/ppp\/active\/remove =\.id=\*[0-9A-F]+$/);
    expect(sim.secret("PLG-001")).toMatchObject({ profile: "PAKET-10M", password: "sandi-lama" });
    expect(sim.sessions()).toHaveLength(1);
    expect(writes(sim)).toEqual([]);
  });

  it("membaca router: pratinjau juga menolak secret tanpa penanda", async () => {
    const { sim } = await setup();
    const { writes: preview, result } = await runMikrotik(sim.clientOptions(), { mode: "dry_run", readFromRouter: true }, (api) =>
      runPppAction(api, "isolate", base({ username: "PLG-LAMA", customerCode: "PLG-LAMA", profile: "ISOLIR" })),
    );
    expect(result).toMatchObject({ status: "failed", errorCode: "not_managed", dryRun: true });
    expect(preview).toEqual([]);
  });
});

describe("pembantu", () => {
  it("describeChanges", () => {
    expect(
      describeChanges([
        { field: "profile", before: "A", after: "B" },
        { field: "disabled", before: "false", after: "true" },
        { field: "comment", before: null, after: "omvi:X" },
        { field: "password", before: null, after: "***" },
      ]),
    ).toBe("profil 'A' -> 'B', status aktif -> nonaktif, komentar 'omvi:X', password '***'");
  });

  it("isTransientRouterError hanya untuk error koneksi dan batas laju", () => {
    for (const code of ["connection_failed", "timeout", "disconnected", "fatal", "rate_limited"] as const) expect(isTransientRouterError(code)).toBe(true);
    for (const code of ["auth_failed", "tls_failed", "trap", "invalid_argument", "missing_password", "not_managed", "duplicate_secret", "owned_by_other", "verification_failed", "write_refused", undefined] as const) {
      expect(isTransientRouterError(code)).toBe(false);
    }
  });
});
