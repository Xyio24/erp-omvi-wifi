import { describe, expect, it } from "vitest";
import { networkConfirmButton, resultMessage, routerEffectiveMode, routerModeEntries, routerModeReason } from "./modes";

const live = { name: "Router Contoh", active: true, liveMode: true };
const off = { name: "Cadangan", active: true, liveMode: false };

describe("mode router", () => {
  it("LIVE hanya bila saklar global mati, router aktif, dan izin live menyala", () => {
    expect(routerEffectiveMode(live, { dryRun: false })).toBe("live");
    expect(routerEffectiveMode(live, { dryRun: true })).toBe("dry_run");
    expect(routerEffectiveMode({ ...live, active: false }, { dryRun: false })).toBe("dry_run");
    expect(routerEffectiveMode(off, { dryRun: false })).toBe("dry_run");
    expect(routerEffectiveMode(live, undefined)).toBe("unknown");
  });

  it("alasan menyebut saklar yang menahan", () => {
    expect(routerModeReason(live, { dryRun: true })).toContain("saklar global");
    expect(routerModeReason(off, { dryRun: false })).toContain("izin live");
    expect(routerModeReason(live, undefined)).toBeUndefined();
  });

  it("entri strip: tanpa router = tidak diketahui, nama tidak digandakan", () => {
    expect(routerModeEntries([], { dryRun: true })).toBeUndefined();
    expect(routerModeEntries(undefined, undefined)).toBeUndefined();
    const [a, b] = routerModeEntries([live, off], { dryRun: false })!;
    expect(a).toMatchObject({ kind: "", name: "Router Contoh", mode: "live" });
    expect(b).toMatchObject({ kind: "Router", name: "Cadangan", mode: "dry_run" });
  });
});

describe("tombol aksi jaringan", () => {
  it("LIVE: kata kerja + (LIVE), merah", () => {
    expect(networkConfirmButton("kick_session", "live", "Router Contoh")).toEqual({ label: "Putus sesi (LIVE)", variant: "danger" });
    expect(networkConfirmButton("restore", "live", "Router Contoh")).toEqual({ label: "Buka isolir (LIVE)", variant: "danger" });
  });

  it("simulasi: Simulasikan ... untuk aksi router saja, isolir tetap kata kerjanya (status ERP berubah)", () => {
    expect(networkConfirmButton("kick_session", "dry_run", "Router Contoh")).toEqual({ label: "Simulasikan putus sesi", variant: "primary" });
    expect(networkConfirmButton("isolate", "dry_run", "Router Contoh")).toEqual({ label: "Isolir", variant: "danger" });
    expect(networkConfirmButton("restore", "dry_run", null)).toEqual({ label: "Buka isolir", variant: "primary" });
  });

  it("pratinjau belum ada: label dasar", () => {
    expect(networkConfirmButton("isolate", undefined, null)).toEqual({ label: "Isolir", variant: "danger" });
  });

  it("pesan antrean: simulasi dan LIVE menyebut antrean, bukan berhasil", () => {
    const base = { queued: true, action: "kick_session", status: "active", statusChanged: false } as const;
    expect(resultMessage({ ...base, dryRun: true })).toBe("Putus sesi diantrekan (simulasi: perintah hanya dicatat).");
    expect(resultMessage({ ...base, dryRun: false })).toContain("menunggu giliran");
    expect(resultMessage({ ...base, queued: false, dryRun: true })).toContain("antrean jaringan tidak tersedia");
  });
});
