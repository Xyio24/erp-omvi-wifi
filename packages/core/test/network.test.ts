import { describe, expect, it } from "vitest";
import {
  networkActionForStatusChange,
  DEFAULT_MIKROTIK_SETTINGS,
  MIKROTIK_WRITE_RATE_LIMIT,
  desiredSecretState,
  NETWORK_ACTION_KINDS,
  NETWORK_JOB_ACTIONS,
  networkActionApplicability,
  pickPppoeRouter,
  resolveNetworkMode,
  planManualNetworkAction,
  reconcilePppoe,
  SUBSCRIPTION_STATUSES,
  targetProfileFor,
  type ReconcileSecret,
  type ReconcileSubscription,
  type SubscriptionStatus,
} from "../src";

describe("pengaturan & daftar aksi", () => {
  it("bawaan dry-run aktif, tanpa router bawaan", () => {
    expect(DEFAULT_MIKROTIK_SETTINGS).toEqual({ dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 60 });
    expect(MIKROTIK_WRITE_RATE_LIMIT).toEqual({ min: 10, max: 600, default: 60 });
  });

  it("aksi publik = isolate/restore/sync_secret/disable_secret; job juga mengenal kick_session & adopt_secret", () => {
    expect([...NETWORK_ACTION_KINDS]).toEqual(["isolate", "restore", "sync_secret", "disable_secret"]);
    expect([...NETWORK_JOB_ACTIONS]).toEqual([...NETWORK_ACTION_KINDS, "kick_session", "adopt_secret"]);
  });

  it("mode efektif: live hanya bila dry-run global mati DAN router diaktifkan live (dry-run menang)", () => {
    const router = (liveMode: boolean) => ({ name: "RB-UJI", liveMode });
    expect(resolveNetworkMode({ dryRun: true }, router(true))).toEqual({ mode: "dry_run", reason: "pengaturan MikroTik masih dry-run" });
    expect(resolveNetworkMode({ dryRun: false }, router(false))).toEqual({ mode: "dry_run", reason: "mode live belum diaktifkan untuk router 'RB-UJI'" });
    expect(resolveNetworkMode({ dryRun: false }, null).mode).toBe("dry_run");
    expect(resolveNetworkMode({ dryRun: false }, router(true))).toEqual({ mode: "live", reason: null });
  });
});

describe("networkActionApplicability (saat job dijalankan)", () => {
  const allowed = (action: (typeof NETWORK_JOB_ACTIONS)[number]) =>
    SUBSCRIPTION_STATUSES.filter((s) => networkActionApplicability(action, s).ok);

  it("isolir hanya untuk status isolir, buka isolir hanya untuk aktif", () => {
    expect(allowed("isolate")).toEqual(["isolated"]);
    expect(allowed("restore")).toEqual(["active"]);
  });

  it("job basi dilewati dengan alasan yang jelas", () => {
    const r = networkActionApplicability("isolate", "active");
    expect(r).toEqual({ ok: false, reason: "Isolir dilewati: status layanan saat ini aktif (bukan isolir)" });
  });

  it("sinkron untuk aktif/isolir/ditangguhkan; nonaktifkan untuk ditangguhkan/berhenti; putus sesi selalu", () => {
    expect(allowed("sync_secret")).toEqual(["active", "isolated", "suspended"]);
    expect(allowed("disable_secret")).toEqual(["suspended", "terminated"]);
    expect(allowed("kick_session")).toEqual([...SUBSCRIPTION_STATUSES]);
  });
});

describe("networkActionForStatusChange (ubah status manual di ERP)", () => {
  it("isolir & buka isolir menjalankan aksi router", () => {
    expect(networkActionForStatusChange("active", "isolated")).toBe("isolate");
    expect(networkActionForStatusChange("isolated", "active")).toBe("restore");
  });
  it("aktif kembali dari ditangguhkan / menunggu pasang menyinkronkan secret", () => {
    expect(networkActionForStatusChange("suspended", "active")).toBe("sync_secret");
    expect(networkActionForStatusChange("pending_install", "active")).toBe("sync_secret");
  });
  it("ditangguhkan / berhenti menonaktifkan secret, kecuali belum pernah dipasang", () => {
    expect(networkActionForStatusChange("active", "suspended")).toBe("disable_secret");
    expect(networkActionForStatusChange("isolated", "terminated")).toBe("disable_secret");
    expect(networkActionForStatusChange("pending_install", "terminated")).toBeNull();
  });
  it("status sama tidak memicu aksi", () => {
    expect(networkActionForStatusChange("active", "active")).toBeNull();
  });
});

describe("planManualNetworkAction (tombol profil pelanggan)", () => {
  it("isolir sekarang pada layanan aktif ikut mengubah status ERP; pada isolir hanya diterapkan ulang", () => {
    expect(planManualNetworkAction("isolate", "active")).toEqual({ statusChangeTo: "isolated" });
    expect(planManualNetworkAction("isolate", "isolated")).toEqual({ statusChangeTo: null });
    expect(() => planManualNetworkAction("isolate", "suspended")).toThrow(/Isolir hanya untuk layanan aktif/);
  });

  it("buka isolir pada layanan isolir mengubah status menjadi aktif", () => {
    expect(planManualNetworkAction("restore", "isolated")).toEqual({ statusChangeTo: "active" });
    expect(planManualNetworkAction("restore", "active")).toEqual({ statusChangeTo: null });
    expect(() => planManualNetworkAction("restore", "terminated")).toThrow(/Buka isolir hanya/);
  });

  it("aksi lain mengikuti aturan worker", () => {
    expect(planManualNetworkAction("sync_secret", "active")).toEqual({ statusChangeTo: null });
    expect(() => planManualNetworkAction("sync_secret", "pending_install")).toThrow(/menunggu pasang/);
    expect(() => planManualNetworkAction("disable_secret", "active")).toThrow(/ditangguhkan\/berhenti/);
    expect(planManualNetworkAction("kick_session", "terminated")).toEqual({ statusChangeTo: null });
  });
});

describe("profil secret yang diinginkan", () => {
  it("aktif = paket, isolir = profil isolir, ditangguhkan = paket nonaktif", () => {
    expect(desiredSecretState("active", "15 Mbps", "ISOLIR")).toEqual({ profile: "15 Mbps", disabled: false });
    expect(desiredSecretState("isolated", "15 Mbps", "ISOLIR")).toEqual({ profile: "ISOLIR", disabled: false });
    expect(desiredSecretState("suspended", "15 Mbps", "ISOLIR")).toEqual({ profile: "15 Mbps", disabled: true });
    expect(desiredSecretState("terminated", "15 Mbps", "ISOLIR")).toBeNull();
    expect(desiredSecretState("pending_install", "15 Mbps", "ISOLIR")).toBeNull();
  });

  it("profil target per aksi", () => {
    expect(targetProfileFor("isolate", "isolated", "15 Mbps", "ISOLIR")).toBe("ISOLIR");
    expect(targetProfileFor("restore", "active", "15 Mbps", "ISOLIR")).toBe("15 Mbps");
    expect(targetProfileFor("sync_secret", "isolated", "15 Mbps", "ISOLIR")).toBe("ISOLIR");
    expect(targetProfileFor("sync_secret", "active", "15 Mbps", "ISOLIR")).toBe("15 Mbps");
    expect(targetProfileFor("kick_session", "active", "15 Mbps", "ISOLIR")).toBeNull();
  });
});

describe("pickPppoeRouter", () => {
  const r = (id: string, extra: Partial<{ role: string; active: boolean }> = {}) => ({ id, name: `Router ${id}`, role: "pppoe_server", active: true, ...extra });

  it("satu-satunya router PPPoE aktif dipakai otomatis", () => {
    const pick = pickPppoeRouter([r("a"), r("b", { active: false }), r("c", { role: "core" })], null);
    expect(pick).toMatchObject({ ok: true, router: { id: "a" } });
  });

  it("tanpa router / lebih dari satu -> gagal dengan pesan", () => {
    expect(pickPppoeRouter([], null)).toMatchObject({ ok: false, reason: "none" });
    expect(pickPppoeRouter([r("a"), r("b")], null)).toMatchObject({ ok: false, reason: "ambiguous" });
  });

  it("router bawaan di pengaturan menang, asalkan masih ada & aktif", () => {
    expect(pickPppoeRouter([r("a"), r("b")], "b")).toMatchObject({ ok: true, router: { id: "b" } });
    expect(pickPppoeRouter([r("a")], "x")).toMatchObject({ ok: false, reason: "default_missing" });
    expect(pickPppoeRouter([r("a", { active: false })], "a")).toMatchObject({ ok: false, reason: "default_inactive" });
  });
});

describe("reconcilePppoe", () => {
  let n = 0;
  const sub = (username: string, status: SubscriptionStatus, packageProfile = "10 Mbps"): ReconcileSubscription => ({
    id: `sub-${++n}`,
    customerId: `cust-${n}`,
    customerCode: `PLG-${username}`,
    customerName: "Pelanggan Contoh",
    status,
    pppoeUsername: username,
    packageProfile,
  });
  const secret = (name: string, profile: string, extra: Partial<ReconcileSecret> = {}): ReconcileSecret => ({
    name,
    profile,
    disabled: false,
    service: "pppoe",
    comment: `omvi:PLG-${name}`,
    managedCode: `PLG-${name}`,
    ...extra,
  });

  it("semua cocok -> tanpa temuan", () => {
    const result = reconcilePppoe({
      secrets: [secret("A1", "10 Mbps"), secret("A2", "ISOLIR"), secret("A3", "10 Mbps", { disabled: true })],
      sessions: [{ name: "A1", address: "192.0.2.10", uptime: "1h" }],
      subscriptions: [sub("A1", "active"), sub("A2", "isolated"), sub("A3", "suspended")],
      isolateProfile: "ISOLIR",
    });
    expect(result.issues).toEqual([]);
    expect(result.summary).toMatchObject({ routerSecrets: 3, matched: 3, liveSubscriptions: 3, onlineSessions: 1 });
  });

  it("menemukan kelima jenis selisih beserta aksi perbaikannya", () => {
    const subs = [
      sub("B-AKTIF-ISOLIR", "active"), // profil isolir padahal aktif -> restore
      sub("B-ISOLIR", "isolated"), // isolir tapi profil paket -> isolate
      sub("B-BEDA-PAKET", "active", "20 Mbps"), // profil paket berbeda -> sync
      sub("B-NONAKTIF", "active"), // secret nonaktif -> sync
      sub("B-TANPA-SECRET", "isolated"), // tanpa secret -> sync
      sub("B-PASANG", "pending_install"), // menunggu pasang tanpa secret: bukan temuan
      sub("B-BERHENTI", "terminated"), // berhenti & online -> disable
      sub("B-SISA", "terminated"), // berhenti, secret masih aktif tapi offline -> disable
      sub("B-BERSIH", "terminated"), // berhenti, secret nonaktif, offline: bersih
    ];
    const result = reconcilePppoe({
      secrets: [
        secret("B-AKTIF-ISOLIR", "ISOLIR"),
        secret("B-ISOLIR", "10 Mbps"),
        secret("B-BEDA-PAKET", "10 Mbps"),
        secret("B-NONAKTIF", "10 Mbps", { disabled: true }),
        secret("B-BERHENTI", "10 Mbps"),
        secret("B-SISA", "10 Mbps"),
        secret("B-BERSIH", "10 Mbps", { disabled: true }),
        secret("ASING", "10 Mbps"),
        secret("VPN-KANTOR", "default", { service: "l2tp" }),
      ],
      sessions: [
        { name: "B-BERHENTI", address: "192.0.2.20", uptime: "2d" },
        { name: "B-RADIUS", address: "192.0.2.21", uptime: "5m" },
      ],
      subscriptions: [...subs, sub("B-RADIUS", "terminated")],
      isolateProfile: "ISOLIR",
    });

    const rows = result.issues.map((i) => [i.kind, i.username, i.fix]);
    expect(rows).toEqual([
      ["secret_without_customer", "ASING", null],
      ["secret_without_customer", "B-SISA", "disable_secret"],
      ["customer_without_secret", "B-TANPA-SECRET", "sync_secret"],
      ["profile_mismatch", "B-AKTIF-ISOLIR", "restore"],
      ["profile_mismatch", "B-BEDA-PAKET", "sync_secret"],
      ["profile_mismatch", "B-ISOLIR", "isolate"],
      ["disabled_secret", "B-NONAKTIF", "sync_secret"],
      ["terminated_online", "B-BERHENTI", "disable_secret"],
      ["terminated_online", "B-RADIUS", null],
    ]);
    expect(result.summary).toMatchObject({
      routerSecrets: 8,
      ignoredSecrets: 1,
      onlineSessions: 2,
      byKind: { secret_without_customer: 2, customer_without_secret: 1, profile_mismatch: 3, disabled_secret: 1, terminated_online: 2 },
    });
    const isolir = result.issues.find((i) => i.username === "B-ISOLIR")!;
    expect(isolir).toMatchObject({ expectedProfile: "ISOLIR", secret: { profile: "10 Mbps" } });
    expect(isolir.detail).toBe("Isolir di ERP tetapi profil router '10 Mbps' (seharusnya 'ISOLIR')");
    expect(result.issues.find((i) => i.username === "B-TANPA-SECRET")?.expectedProfile).toBe("ISOLIR");
  });

  it("layanan ditangguhkan dengan secret aktif -> perlu sinkron (nonaktifkan)", () => {
    const result = reconcilePppoe({
      secrets: [secret("C1", "10 Mbps")],
      sessions: [],
      subscriptions: [sub("C1", "suspended")],
      isolateProfile: "ISOLIR",
    });
    expect(result.issues).toMatchObject([{ kind: "disabled_secret", fix: "sync_secret" }]);
  });

  it("nama secret dibandingkan persis (beda huruf besar/kecil = beda secret)", () => {
    const result = reconcilePppoe({
      secrets: [secret("plg1", "10 Mbps")],
      sessions: [],
      subscriptions: [sub("PLG1", "active")],
      isolateProfile: "ISOLIR",
    });
    expect(result.issues.map((i) => i.kind)).toEqual(["secret_without_customer", "customer_without_secret"]);
  });

  it("secret tanpa penanda omvi: -> unmanaged_secret, perbaikan = adopsi (juga untuk layanan berhenti)", () => {
    const result = reconcilePppoe({
      secrets: [
        secret("D1", "10 Mbps", { comment: "Pelanggan Contoh", managedCode: null }),
        secret("D2", "10 Mbps", { managedCode: null }), // isolir di ERP + profil salah + tanpa penanda
        secret("D3", "10 Mbps", { managedCode: null }), // layanan berhenti, secret aktif tanpa penanda
      ],
      sessions: [],
      subscriptions: [sub("D1", "active"), sub("D2", "isolated"), sub("D3", "terminated")],
      isolateProfile: "ISOLIR",
    });
    expect(result.issues.map((i) => [i.kind, i.username, i.fix])).toEqual([
      ["secret_without_customer", "D3", "adopt_secret"],
      ["unmanaged_secret", "D1", "adopt_secret"],
      ["unmanaged_secret", "D2", "adopt_secret"],
    ]);
    expect(result.issues.find((i) => i.username === "D1")?.detail).not.toContain("belum sesuai ERP");
    expect(result.issues.find((i) => i.username === "D2")?.detail).toContain("profil '10 Mbps'; seharusnya profil 'ISOLIR'");
    expect(result.summary.byKind.unmanaged_secret).toBe(2);
  });

  it("penanda milik pelanggan lain -> tag_mismatch tanpa aksi otomatis", () => {
    const result = reconcilePppoe({
      secrets: [secret("E1", "10 Mbps", { managedCode: "PLG-LAIN" })],
      sessions: [],
      subscriptions: [sub("E1", "active")],
      isolateProfile: "ISOLIR",
    });
    expect(result.issues).toMatchObject([{ kind: "tag_mismatch", username: "E1", fix: null }]);
  });

  it("nama secret ganda -> satu temuan duplicate_secret tanpa aksi otomatis, pemeriksaan lain dilewati", () => {
    const result = reconcilePppoe({
      secrets: [secret("F1", "10 Mbps"), secret("F1", "ISOLIR")],
      sessions: [],
      subscriptions: [sub("F1", "active")],
      isolateProfile: "ISOLIR",
    });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ kind: "duplicate_secret", username: "F1", fix: null });
    expect(result.issues[0]!.detail).toContain("Ada 2 secret bernama 'F1'");
    expect(result.summary.matched).toBe(1);
  });
});
