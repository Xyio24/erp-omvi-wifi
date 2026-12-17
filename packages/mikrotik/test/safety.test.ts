import { describe, expect, it } from "vitest";
import {
  adoptedComment,
  ALLOWED_WRITE_PATHS,
  assertWriteAllowed,
  DryRunExecutor,
  GuardedExecutor,
  managedComment,
  MikrotikApi,
  parseManagedComment,
  RouterOsSafetyError,
  runMikrotik,
  writeRefusalReason,
  WriteRateLimiter,
  type RouterOsCommand,
  type RouterOsExecutor,
} from "../src";
import { settle, startSimulator } from "./helpers";

const ok = (cmd: RouterOsCommand, mode: "live" | "dry_run" = "live") => expect(writeRefusalReason(cmd, mode)).toBeNull();
const refused = (cmd: RouterOsCommand, mode: "live" | "dry_run" = "live") => {
  const reason = writeRefusalReason(cmd, mode);
  expect(reason, JSON.stringify(cmd)).toBeTypeOf("string");
  return reason!;
};

describe("daftar putih tulis", () => {
  it("perintah baca selalu boleh, di path mana pun", () => {
    for (const command of ["/ppp/secret/print", "/ip/address/print", "/ip/firewall/filter/print", "/system/resource/print", "/interface/print"]) {
      ok({ command });
    }
  });

  it("perintah tulis yang diizinkan: secret, sesi aktif, user hotspot", () => {
    ok({ command: "/ppp/secret/add", attrs: { name: "PLG-001", password: "x", profile: "P", service: "pppoe", comment: "omvi:PLG-001", disabled: "no" } });
    ok({ command: "/ppp/secret/set", attrs: { ".id": "*1A", profile: "ISOLIR", disabled: "yes", comment: "c", password: "x" } });
    ok({ command: "/ppp/secret/enable", attrs: { ".id": "*1" } });
    ok({ command: "/ppp/secret/disable", attrs: { ".id": "*1" } });
    ok({ command: "/ppp/active/remove", attrs: { ".id": "*F" } });
    ok({ command: "/ip/hotspot/user/add", attrs: { name: "ABCD2345", password: "x", profile: "default", comment: "omvi-v:HV-2612-001" } });
    ok({ command: "/ip/hotspot/user/disable", attrs: { ".id": "*2" } });
    ok({ command: "/ip/hotspot/user/remove", attrs: { ".id": "*2" } });
  });

  it("user hotspot baru wajib bertanda komentar omvi-v:; set/enable tidak pernah diizinkan", () => {
    refused({ command: "/ip/hotspot/user/add", attrs: { name: "tamu", password: "x", profile: "default" } });
    refused({ command: "/ip/hotspot/user/add", attrs: { name: "tamu", password: "x", comment: "tamu hotel" } });
    refused({ command: "/ip/hotspot/user/add", attrs: { name: "tamu", password: "x", comment: "omvi:PLG-001" } });
    refused({ command: "/ip/hotspot/user/remove", attrs: { name: "tamu" } });
    refused({ command: "/ip/hotspot/user/remove", attrs: { ".id": "*2,*3" } });
    refused({ command: "/ip/hotspot/user/set", attrs: { ".id": "*2", disabled: "yes" } });
    refused({ command: "/ip/hotspot/user/enable", attrs: { ".id": "*2" } });
    expect(ALLOWED_WRITE_PATHS).toContain("/ip/hotspot/user/remove");
    expect(ALLOWED_WRITE_PATHS).not.toContain("/ip/hotspot/user/set");
  });

  it("path di luar daftar ditolak (jaringan, firewall, interface, sistem, skrip)", () => {
    for (const command of [
      "/ip/address/add",
      "/ip/address/remove",
      "/ip/route/add",
      "/ip/firewall/filter/add",
      "/ip/firewall/nat/remove",
      "/ip/pool/set",
      "/interface/set",
      "/interface/disable",
      "/system/reboot",
      "/system/script/add",
      "/system/scheduler/add",
      "/user/add",
      "/ppp/profile/set",
      "/ppp/secret/remove",
      "/ppp/secret/reset-counters",
      "/ppp/active/set",
    ]) {
      expect(refused({ command, attrs: { ".id": "*1" } }), command).toContain("ditolak");
    }
  });

  it("secret tidak pernah dihapus dan tidak pernah diganti namanya", () => {
    expect(refused({ command: "/ppp/secret/remove", attrs: { ".id": "*1" } })).toContain("/ppp/secret/remove");
    expect(refused({ command: "/ppp/secret/set", attrs: { ".id": "*1", name: "lain" } })).toContain("'name'");
  });

  it("local-address, remote-address, caller-id tidak pernah ditulis", () => {
    for (const key of ["local-address", "remote-address", "caller-id"]) {
      expect(refused({ command: "/ppp/secret/set", attrs: { ".id": "*1", [key]: "192.0.2.1" } })).toContain(key);
      expect(refused({ command: "/ppp/secret/add", attrs: { name: "a", password: "b", profile: "c", [key]: "192.0.2.1" } })).toContain(key);
    }
  });

  it(".id harus satu id RouterOS: bukan daftar, nama, atau kosong", () => {
    for (const id of ["*1,*2", "PLG-001", "", "*", "1A", "*1 *2", "*ZZ"]) {
      refused({ command: "/ppp/secret/set", attrs: { ".id": id, profile: "P" } });
    }
    refused({ command: "/ppp/active/remove", attrs: {} });
  });

  it(".id sintetis (*DRY1) hanya diterima di dry-run", () => {
    ok({ command: "/ppp/active/remove", attrs: { ".id": "*DRY2" } }, "dry_run");
    refused({ command: "/ppp/active/remove", attrs: { ".id": "*DRY2" } }, "live");
  });

  it("filter dan proplist tidak boleh ikut perintah tulis; atribut wajib harus terisi", () => {
    refused({ command: "/ppp/secret/set", attrs: { ".id": "*1", profile: "P" }, where: { name: "a" } });
    refused({ command: "/ppp/secret/set", attrs: { ".id": "*1", profile: "P" }, proplist: ["name"] });
    refused({ command: "/ppp/secret/add", attrs: { name: "a", profile: "P" } });
  });

  it("print dengan follow/interval dianggap tulis dan ditolak di path di luar daftar", () => {
    refused({ command: "/ip/address/print", attrs: { follow: "" } });
  });

  it("assertWriteAllowed melempar RouterOsSafetyError write_refused", () => {
    expect(() => assertWriteAllowed({ command: "/ip/address/add", attrs: { address: "192.0.2.1/24" } }, "live")).toThrowError(RouterOsSafetyError);
    expect(ALLOWED_WRITE_PATHS).not.toContain("/ppp/secret/remove");
    expect(ALLOWED_WRITE_PATHS.every((p) => p.startsWith("/ppp/") || p.startsWith("/ip/hotspot/user/"))).toBe(true);
  });
});

describe("GuardedExecutor", () => {
  it("MikrotikApi selalu membungkus executor: perintah terlarang tidak sampai ke router", async () => {
    const sim = await startSimulator();
    sim.addSecret({ name: "PLG-001", password: "sandi-uji", profile: "default" });
    const { result } = await runMikrotik(sim.clientOptions(), { mode: "live" }, async (api) => {
      expect(api.executor).toBeInstanceOf(GuardedExecutor);
      const error = (await settle(api.executor.execute({ command: "/ip/address/add", attrs: { address: "192.0.2.1/24", interface: "ether1" } }))) as RouterOsSafetyError;
      const removeSecret = (await settle(api.executor.execute({ command: "/ppp/secret/remove", attrs: { ".id": "*1" } }))) as unknown;
      return { error, removeSecret };
    });
    expect(result.error).toBeInstanceOf(RouterOsSafetyError);
    expect(result.error.code).toBe("write_refused");
    expect(result.removeSecret).toBeInstanceOf(RouterOsSafetyError);
    expect(sim.secret("PLG-001")).toBeTruthy();
    expect(sim.commands().map((w) => w[0])).not.toContain("/ip/address/add");
    expect(sim.commands().map((w) => w[0])).not.toContain("/ppp/secret/remove");
  });

  it("dry-run juga menolak perintah di luar daftar (pratinjau = apa yang boleh live)", async () => {
    const api = new MikrotikApi(new DryRunExecutor());
    const error = await settle(api.executor.execute({ command: "/ip/route/add", attrs: { gateway: "192.0.2.1" } }));
    expect(error).toBeInstanceOf(RouterOsSafetyError);
  });

  it("batas laju hanya berlaku pada mode live", async () => {
    const calls: string[] = [];
    const inner = (mode: "live" | "dry_run"): RouterOsExecutor => ({
      mode,
      async execute(cmd) {
        calls.push(cmd.command);
        return { records: [], done: {} };
      },
    });
    const limiter = new WriteRateLimiter({ maxWrites: 1, windowMs: 60_000, maxWaitMs: 0 });
    const write: RouterOsCommand = { command: "/ppp/active/remove", attrs: { ".id": "*1" } };
    const live = new GuardedExecutor(inner("live"), { rateLimiter: limiter });
    await live.execute({ command: "/ppp/active/print" }); // baca tidak memakai jatah
    await live.execute(write);
    expect(await settle(live.execute(write))).toMatchObject({ code: "rate_limited" });
    const dry = new GuardedExecutor(inner("dry_run"), { rateLimiter: limiter });
    await dry.execute({ command: "/ppp/active/remove", attrs: { ".id": "*DRY1" } });
    expect(calls).toEqual(["/ppp/active/print", "/ppp/active/remove", "/ppp/active/remove"]);
  });
});

describe("WriteRateLimiter", () => {
  function clock() {
    let now = 0;
    const sleeps: number[] = [];
    return {
      sleeps,
      options: {
        now: () => now,
        sleep: async (ms: number) => {
          sleeps.push(ms);
          now += ms;
        },
      },
      advance: (ms: number) => (now += ms),
    };
  }

  it("di bawah batas tidak menunggu", async () => {
    const c = clock();
    const limiter = new WriteRateLimiter({ maxWrites: 3, windowMs: 1000, ...c.options });
    for (let i = 0; i < 3; i++) await limiter.acquire();
    expect(c.sleeps).toEqual([]);
  });

  it("jendela penuh: menunggu sampai jatah tertua keluar dari jendela", async () => {
    const c = clock();
    const limiter = new WriteRateLimiter({ maxWrites: 2, windowMs: 1000, maxWaitMs: 5000, ...c.options });
    await limiter.acquire();
    c.advance(100);
    await limiter.acquire();
    await limiter.acquire();
    expect(c.sleeps).toEqual([900]);
  });

  it("menunggu terlalu lama -> rate_limited (job dicoba ulang)", async () => {
    const c = clock();
    const limiter = new WriteRateLimiter({ maxWrites: 1, windowMs: 60_000, maxWaitMs: 1000, ...c.options });
    await limiter.acquire();
    const error = (await settle(limiter.acquire())) as RouterOsSafetyError;
    expect(error).toBeInstanceOf(RouterOsSafetyError);
    expect(error.code).toBe("rate_limited");
    expect(error.message).toContain("1 perintah tulis per 60 detik");
  });

  it("setMaxWrites mengubah batas tanpa membuat ulang pembatas (berlaku untuk acquire berikutnya)", async () => {
    const c = clock();
    const limiter = new WriteRateLimiter({ maxWrites: 1, windowMs: 1000, maxWaitMs: 0, ...c.options });
    await limiter.acquire();
    expect(((await settle(limiter.acquire())) as RouterOsSafetyError).code).toBe("rate_limited");
    limiter.setMaxWrites(3);
    expect(limiter.maxWrites).toBe(3);
    await limiter.acquire();
    await limiter.acquire();
    expect(((await settle(limiter.acquire())) as RouterOsSafetyError).message).toContain("3 perintah tulis");
    limiter.setMaxWrites(0.2); // tidak pernah di bawah 1
    expect(limiter.maxWrites).toBe(1);
  });
});

describe("penanda secret milik ERP", () => {
  it("managedComment & parseManagedComment", () => {
    expect(managedComment("PLG001")).toBe("omvi:PLG001");
    expect(parseManagedComment("omvi:PLG001")).toEqual({ code: "PLG001", note: null });
    expect(parseManagedComment("omvi:PLG001 catatan lama")).toEqual({ code: "PLG001", note: "catatan lama" });
    for (const comment of [null, undefined, "", "PLG001", "OMVI:PLG001", " pelanggan omvi:PLG001", "omvi:", "omvi: PLG001"]) {
      expect(parseManagedComment(comment), String(comment)).toBeNull();
    }
  });

  it("kode pelanggan tidak valid ditolak", () => {
    for (const code of ["", "a b", "x\ny", "k".repeat(61)]) expect(() => managedComment(code)).toThrowError(RouterOsSafetyError);
  });

  it("adoptedComment mempertahankan komentar lama", () => {
    expect(adoptedComment("PLG001", null)).toBe("omvi:PLG001");
    expect(adoptedComment("PLG001", "  ")).toBe("omvi:PLG001");
    expect(adoptedComment("PLG001", "Pelanggan Contoh")).toBe("omvi:PLG001 Pelanggan Contoh");
    expect(parseManagedComment(adoptedComment("PLG001", "Pelanggan Contoh"))).toEqual({ code: "PLG001", note: "Pelanggan Contoh" });
  });
});
