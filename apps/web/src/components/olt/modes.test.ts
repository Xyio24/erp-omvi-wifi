import { describe, expect, it } from "vitest";
import { deviceLabel, modeEntry, oltModeEntry, oltModeSentence, rotationChainMode, writeActionLabel, writeActionVariant } from "./modes";

describe("mode perangkat OLT", () => {
  it("entri strip tidak menggandakan jenis perangkat", () => {
    expect(modeEntry("OLT", "OLT Contoh", "live")).toMatchObject({ kind: "", name: "OLT Contoh" });
    expect(modeEntry("OLT", "Contoh Pusat", "dry_run")).toMatchObject({ kind: "OLT", name: "Contoh Pusat" });
    expect(deviceLabel("Router", "router utama")).toBe("router utama");
    expect(deviceLabel("Router", "Utama")).toBe("Router Utama");
  });

  it("kalimat simulasi menyebut alasan dari API, LIVE menyebut write", () => {
    expect(oltModeSentence({ mode: "dry_run", reason: "pengaturan OLT ZTE masih dry-run" })).toBe(
      "Simulasi: perintah dicatat, OLT tidak diubah (pengaturan OLT ZTE masih dry-run)",
    );
    expect(oltModeSentence({ mode: "dry_run", reason: null })).toBe("Simulasi: perintah dicatat, OLT tidak diubah");
    expect(oltModeSentence({ mode: "live", reason: null })).toContain("konfigurasi disimpan");
    expect(oltModeEntry({ name: "Contoh", effective: { mode: "live", reason: null } })).toMatchObject({ kind: "OLT", mode: "live" });
  });

  it("label tombol: Reboot ONU (LIVE) bahaya, Simulasikan reboot utama", () => {
    expect(writeActionLabel("live", "Reboot ONU", "Simulasikan reboot")).toBe("Reboot ONU (LIVE)");
    expect(writeActionVariant("live")).toBe("danger");
    expect(writeActionLabel("dry_run", "Reboot ONU", "Simulasikan reboot")).toBe("Simulasikan reboot");
    expect(writeActionVariant("dry_run")).toBe("primary");
    expect(writeActionLabel("unknown", "Reboot ONU", "Simulasikan reboot")).toBe("Reboot ONU");
  });

  it("rantai rotasi: sungguhan hanya bila OLT dan router LIVE", () => {
    expect(rotationChainMode("live", "live")).toMatchObject({ text: "OLT: LIVE / Router: LIVE", mode: "live" });
    expect(rotationChainMode("live", "dry_run")).toMatchObject({ text: "OLT: LIVE / Router: Simulasi", mode: "dry_run" });
    expect(rotationChainMode("dry_run", "live").mode).toBe("dry_run");
    // Router tidak diketahui: hati-hati, anggap LIVE
    expect(rotationChainMode("live", "unknown")).toMatchObject({ text: "OLT: LIVE / Router: tidak diketahui", mode: "live" });
    expect(rotationChainMode("unknown", "live").mode).toBe("unknown");
  });
});
